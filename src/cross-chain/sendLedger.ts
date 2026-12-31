import { u8aToHex } from '@polkadot/util';
import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { forgetOnceShown, type Shown } from '@extension-base/utils/onceShown';
import {
  CROSS_CHAIN_EXTRINSIC_INVALID,
  normalizeExtrinsicHash,
  type TrackedSendOutcome,
} from '@/cross-chain/trackedSend';

/**
 * Remembers Substrate sends whose outcome is not known yet, so that an account does not send again on a chain while its
 * earlier extrinsic there can still be included. Every send takes the account's next nonce on its origin chain, so one
 * gate covers every route from that account on that chain: a direct transfer, a SORA operation and a cross-chain send
 * hold each other back (see `SendOrigin`). A cross-chain send is recorded under its reviewed route; a direct send or a
 * SORA operation under `substrate:<genesis>`, see `substrateSendRoute`.
 *
 * A record is written after signing and before the extrinsic leaves the wallet, and removed once the outcome is known.
 * It survives a restart of the background worker. A record is resolved from the origin chain:
 *
 * - the account nonce moved past the recorded nonce: the extrinsic was included, or another one took its place, so it
 *   can never be included any more. The user is told once, with the hash, and the record is removed;
 * - the chain has finalized a block past the extrinsic's mortality, and in that block's state the nonce did not move:
 *   it can never be included, nothing was sent. The head and the nonce of two requests can come from two servers, or
 *   from a fork, and do not say that;
 * - the chain is past its mortality and the nonce is below the recorded one, or 0: an account that spends its whole
 *   balance is removed and starts again at nonce 0, so the chain cannot say whether it was included. The user is told
 *   once, as for a used nonce;
 * - otherwise it may still be included, and the account stays blocked on that chain.
 *
 * Failing to read the chain keeps the account blocked.
 */

export type CrossChainSendRecord = {
  address: string;
  routeId: string;
  originNet: string;
  /** Nonce the extrinsic was signed with. */
  nonce: number;
  /** Extrinsic hash, 64 lowercase hex characters without 0x. */
  hash: string;
  /** First block number at which the extrinsic can no longer be included, or null when it is immortal. */
  expiresAtBlock: number | null;
  recordedAt: number;
};

export type CrossChainSendRecords = Record<string, CrossChainSendRecord>;

export type CrossChainSendRecordStore = {
  load: () => Promise<unknown>;
  save: (records: CrossChainSendRecords) => Promise<void>;
};

type AccountNonce = Promise<{ nonce: { toNumber: () => number } }>;

export type CrossChainSendResolutionApi = {
  query: { system: { account: ((address: string) => AccountNonce) & { at: (blockHash: unknown, address: string) => AccountNonce } } };
  rpc: {
    chain: {
      getFinalizedHead: () => Promise<unknown>;
      getHeader: (blockHash?: unknown) => Promise<{ number: { toNumber: () => number } }>;
    };
  };
};

export type PreviousCrossChainSend =
  | { state: 'none' }
  /** The extrinsic may still be included. */
  | { state: 'pending'; record: CrossChainSendRecord }
  /** It is final, and the user must check it: its nonce was used, or the account may have been removed since. */
  | { state: 'consumed'; record: CrossChainSendRecord };

export class CrossChainPreviousSendUnresolvedError extends Error {
  constructor(
    readonly transactionHash: string,
    message: 'cross_chain_previous_send_unresolved' | 'substrate_previous_send_unresolved' = 'cross_chain_previous_send_unresolved'
  ) {
    super(message);
    this.name = 'CrossChainPreviousSendUnresolvedError';
  }
}

/** The account and route a record is kept under, and the network it was sent on. */
export type SendRoute = { address: string; routeId: string; originNet: string };

/**
 * An account sending on one chain. Every send from it there takes its next nonce, whatever the route, so one gate holds
 * them all back while an earlier one may still be included.
 */
export type SendOrigin = {
  /** The account, in any encoding of its public key. */
  address: string;
  /** The chain's registry chainId: its genesis hash without 0x. */
  genesis: string;
  /** The network's name. A cross-chain send records its origin under it rather than under the genesis. */
  network?: string;
};

/** The part of a signed extrinsic its record is made from. */
export type SignedSendExtrinsic = {
  /** `death`: the first block at which it can no longer be included, seen from a block of its life. */
  era: { isMortalEra: boolean; asMortalEra: { period: { toNumber: () => number }; death: (current: number) => number } };
  nonce: { toNumber: () => number };
  hash: { toHex: () => string };
};

const HASH = /^[0-9a-f]{64}$/;

const isRecordObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isBlockNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** The account's public key in hex, whatever encoding it was written in; text that is no account stays as it is. */
export function sendAccountId(address: string): string {
  try {
    return u8aToHex(decodeAddress(address));
  } catch {
    return address;
  }
}

/** One send at a time runs per account and chain: the key of that claim. */
export function sendOriginKey({ address, genesis }: SendOrigin): string {
  return JSON.stringify([sendAccountId(address), String(genesis).toLowerCase()]);
}

/**
 * Where a direct send or a SORA operation from an account on a chain is recorded: the account in one encoding, whatever
 * prefix the caller wrote it with, and the chain's genesis.
 */
export function substrateSendRoute(address: string, genesis: string): SendRoute {
  let account = address;

  try {
    account = encodeAddress(decodeAddress(address), 42);
  } catch {
    // Not an SS58 or hex account: signing refuses it, and its record stays under the text it came with.
  }

  const chain = String(genesis).toLowerCase();

  return { address: account, routeId: `substrate:${chain}`, originNet: chain };
}

/** Whether a record is of a send from this account on this chain, whichever route it took. */
function isFromOrigin(record: CrossChainSendRecord, origin: SendOrigin): boolean {
  const recorded = record.originNet.toLowerCase();
  const sameChain =
    recorded === String(origin.genesis).toLowerCase() ||
    (origin.network !== undefined && recorded === origin.network.toLowerCase());

  return sameChain && sendAccountId(record.address) === sendAccountId(origin.address);
}

export function crossChainSendRecordKey(address: string, routeId: string): string {
  return JSON.stringify([address, routeId]);
}

function parseRecord(key: string, value: unknown): CrossChainSendRecord | null {
  if (!isRecordObject(value)) return null;

  const { address, routeId, originNet, nonce, hash, recordedAt, expiresAtBlock: expiry } = value;
  let expiresAtBlock: number | null;
  if (expiry === null) expiresAtBlock = null;
  else if (isBlockNumber(expiry)) expiresAtBlock = expiry;
  else return null;

  if (
    typeof address !== 'string' ||
    !address ||
    typeof routeId !== 'string' ||
    !routeId ||
    typeof originNet !== 'string' ||
    !originNet ||
    !isBlockNumber(nonce) ||
    typeof hash !== 'string' ||
    !HASH.test(hash) ||
    !isBlockNumber(recordedAt) ||
    crossChainSendRecordKey(address, routeId) !== key
  ) {
    return null;
  }

  return { address, routeId, originNet, nonce, hash, expiresAtBlock, recordedAt };
}

/** The finalized block and the account's nonce in that block's own state, so that both are of one state of the chain. */
async function finalizedAccount(address: string, api: CrossChainSendResolutionApi): Promise<{ head: number; nonce: number }> {
  const hash = await api.rpc.chain.getFinalizedHead();
  const head = (await api.rpc.chain.getHeader(hash)).number.toNumber();
  const nonce = (await api.query.system.account.at(hash, address)).nonce.toNumber();
  if (!isBlockNumber(head) || !isBlockNumber(nonce)) throw new Error('cross_chain_finalized_state_unavailable');

  return { head, nonce };
}

export class CrossChainSendLedger {
  private readonly sending = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly store: CrossChainSendRecordStore) {}

  /**
   * Claims the account on a chain (`sendOriginKey`) for one send at a time. The returned function releases it and may
   * be called more than once.
   */
  beginSend(
    address: string,
    inProgress: 'cross_chain_send_in_progress' | 'substrate_send_in_progress' = 'cross_chain_send_in_progress'
  ): () => void {
    if (this.sending.has(address)) throw new Error(inProgress);
    this.sending.add(address);

    let released = false;

    return () => {
      if (released) return;
      released = true;
      this.sending.delete(address);
    };
  }

  isSending(address: string): boolean {
    return this.sending.has(address);
  }

  /**
   * The earlier sends from this account on this chain, by any route, resolved from the chain: pending while one may
   * still be included; otherwise consumed when one used its nonce or may have removed the account; otherwise none.
   * Other expired ones are forgotten.
   */
  async inspect(origin: SendOrigin, api: CrossChainSendResolutionApi): Promise<PreviousCrossChainSend> {
    const records = Object.values(await this.serialized(() => this.read())).filter((record) =>
      isFromOrigin(record, origin)
    );
    if (!records.length) return { state: 'none' };

    try {
      // Read the head before the nonce: a nonce read at that head or later covers every block up to it.
      const head = (await api.rpc.chain.getHeader()).number.toNumber();
      const nonce = (await api.query.system.account(origin.address)).nonce.toNumber();
      if (!isBlockNumber(head) || !isBlockNumber(nonce)) return { state: 'pending', record: records[0] };

      let consumed: CrossChainSendRecord | undefined;
      let pending: CrossChainSendRecord | undefined;
      let final: { head: number; nonce: number } | undefined;
      for (const record of records) {
        const expired = record.expiresAtBlock !== null && head >= record.expiresAtBlock;
        const restarted = nonce < record.nonce || nonce === 0;

        if (nonce > record.nonce || (expired && restarted)) consumed ??= record;
        else if (expired) {
          // This record would go without a word, so one finalized state has to say that the extrinsic never landed.
          final ??= await finalizedAccount(origin.address, api);
          if (final.nonce > record.nonce) consumed ??= record;
          else if (final.nonce === record.nonce && final.head >= record.expiresAtBlock!)
            await this.clear(record.address, record.routeId, record.hash);
          else pending ??= record;
        } else pending ??= record;
      }

      if (pending) return { state: 'pending', record: pending };
      if (consumed) return { state: 'consumed', record: consumed };

      return { state: 'none' };
    } catch {
      // Keep the account blocked until the chain can be read.
    }

    return { state: 'pending', record: records[0] };
  }

  /** Writes the record before the extrinsic is sent. A failure here must stop the send. */
  record(record: CrossChainSendRecord): Promise<void> {
    const key = crossChainSendRecordKey(record.address, record.routeId);
    if (parseRecord(key, record) === null) return Promise.reject(new Error('cross_chain_send_record_invalid'));

    return this.serialized(async () => {
      const records = await this.read();
      await this.store.save({ ...records, [key]: { ...record } });
    });
  }

  /** Removes the record of this exact extrinsic. A newer record for the same route is kept. */
  clear(address: string, routeId: string, hash: string): Promise<void> {
    const key = crossChainSendRecordKey(address, routeId);

    return this.serialized(async () => {
      const records = await this.read();
      if (records[key]?.hash !== hash) return;

      const { [key]: _removed, ...rest } = records;
      await this.store.save(rest);
    });
  }

  /** Every record, however old: it can be of a send that went through and nobody was told of. The chain settles it. */
  private async read(): Promise<CrossChainSendRecords> {
    const stored = await this.store.load();
    const records: CrossChainSendRecords = {};
    if (!isRecordObject(stored)) return records;

    for (const [key, value] of Object.entries(stored)) {
      const record = parseRecord(key, value);
      if (!record) {
        console.warn('Ignoring a malformed cross-chain send record');
        continue;
      }
      records[key] = record;
    }

    return records;
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => undefined);

    return result;
  }
}

/**
 * Refuses a send while an earlier send from the same account on the same chain, by any route, may still be included. A
 * previous send that is final is reported once, with its hash, and then forgotten: the user must check it before
 * sending again. `report` tells the page first; until that page has shown it, the record stays and the next send says
 * it again. A failed lookup keeps the record and refuses.
 */
export async function assertNoUnresolvedSend(
  ledger: CrossChainSendLedger,
  origin: SendOrigin,
  api: CrossChainSendResolutionApi,
  unresolved: 'cross_chain_previous_send_unresolved' | 'substrate_previous_send_unresolved',
  report: ((error: CrossChainPreviousSendUnresolvedError) => Shown) | undefined
): Promise<void> {
  const previous = await ledger.inspect(origin, api);
  if (previous.state === 'none') return;

  const { address, routeId, hash } = previous.record;
  const error = new CrossChainPreviousSendUnresolvedError(hash, unresolved);

  if (previous.state === 'consumed') await forgetOnceShown(report?.(error), () => ledger.clear(address, routeId, hash));

  throw error;
}

/**
 * What a send form checks before it offers to send: no send of this account on this chain is running and no earlier
 * send from it there, by any route, may still be included. A previous send that is already final is reported by the
 * send itself.
 */
export async function assertSendAvailable(
  ledger: CrossChainSendLedger,
  origin: SendOrigin,
  api: CrossChainSendResolutionApi,
  inProgress: 'cross_chain_send_in_progress' | 'substrate_send_in_progress',
  unresolved: 'cross_chain_previous_send_unresolved' | 'substrate_previous_send_unresolved'
): Promise<void> {
  if (ledger.isSending(sendOriginKey(origin))) throw new Error(inProgress);

  const previous = await ledger.inspect(origin, api);
  if (previous.state === 'pending') throw new Error(unresolved);
}

/** The current head of the chain, read twice at most. */
async function chainHead(api: CrossChainSendResolutionApi, unavailable: string): Promise<number> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const head = (await api.rpc.chain.getHeader()).number.toNumber();
      if (isBlockNumber(head)) return head;
    } catch {
      // Read it once more below.
    }
  }

  // Recorded without its expiry, a mortal extrinsic that never lands would keep the route blocked until the account
  // sends something else on this chain. Nothing has been sent yet, so the send stops here instead.
  throw new Error(unavailable);
}

/**
 * The record of a signed extrinsic, read after signing: its nonce, its hash and the first block at which it can no
 * longer be included. The era holds only the phase of that block within a period, so the head read here says which
 * period it is. That head can come from a node behind the one that gave the signing header: read half a period later,
 * the era gives the right block for any head less than half a period from the signing header. A node further behind than
 * that (about three minutes) dates it a period early.
 */
export async function signedSendRecord(
  { address, routeId, originNet }: SendRoute,
  extrinsic: SignedSendExtrinsic,
  api: CrossChainSendResolutionApi,
  unavailable: 'cross_chain_send_record_unavailable' | 'substrate_send_record_unavailable',
  now: number = Date.now()
): Promise<CrossChainSendRecord> {
  let expiresAtBlock: number | null = null;

  if (extrinsic.era.isMortalEra) {
    const era = extrinsic.era.asMortalEra;

    expiresAtBlock = era.death((await chainHead(api, unavailable)) + Math.floor(era.period.toNumber() / 2));
  }

  return {
    address,
    routeId,
    originNet,
    nonce: extrinsic.nonce.toNumber(),
    hash: normalizeExtrinsicHash(extrinsic.hash.toHex()),
    expiresAtBlock,
    recordedAt: now,
  };
}

/**
 * Whether an outcome settles the record: the extrinsic reached a block, or the node refused it outright. An unknown
 * outcome does not, and neither does a pool `Invalid` (CROSS_CHAIN_EXTRINSIC_INVALID): the record stays until the nonce
 * moves or the mortality passes, at most one mortal period.
 */
export function settlesSendRecord(outcome: TrackedSendOutcome): boolean {
  return outcome.kind === 'included' || (outcome.kind === 'failed' && outcome.reason !== CROSS_CHAIN_EXTRINSIC_INVALID);
}
