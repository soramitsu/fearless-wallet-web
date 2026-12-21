import { getAddress } from 'ethers';
import { storage } from '@extension-base/stores/Storage';
import { withJournalLock } from '@extension-base/stores/JournalLock';
import { forgetOnceShown, NOTHING_TO_TELL, type Shown } from '@extension-base/utils/onceShown';

/**
 * An EVM send whose outcome is not known: signed, recorded before it is broadcast, and kept until the network proves
 * its outcome. There is at most one record per account and chain.
 *
 * While the record is unresolved, the account sends nothing else on that chain: an edited amount or a recalculated
 * maximum is the same payment to the user, but another call, and with a fresh nonce both would be included. Only the
 * same reviewed call (recipient, value and data) is signed again, with the recorded nonce, so that the network
 * includes at most one of them. `hashes` holds every transaction signed with that nonce, the first send and each
 * replacement, because any one of them can be the one included. The record holds only public data.
 *
 * A send that never reached a pool would hold the account forever, so the user can cancel it: a self-send of nothing,
 * signed with the recorded nonce, joins the record (`cancelHashes`), and at most one of the call and the cancel is
 * included. Once a record holds a cancel, the call is not signed again: every send waits for the network to settle it.
 */
export type EvmInDoubtSend = {
  /** Checksummed sender address. */
  owner: string;
  /** Decimal chain ID. */
  chainId: string;
  /** The reviewed call: checksummed `to`, decimal `value`, lowercase hex `data`. */
  call: { to: string; value: string; data: string };
  nonce: number;
  /** Transaction hashes, each 0x and 64 lowercase hex characters, in the order they were signed. */
  hashes: string[];
  /**
   * The hashes in `hashes` that cancel the call: 0-value self-sends with empty data at the same nonce. Absent when
   * there is none; never every hash of the record.
   */
  cancelHashes?: string[];
  createdAt: number;
};

export type EvmInDoubtCall = Pick<EvmInDoubtSend, 'owner' | 'chainId' | 'call'>;

export type EvmInDoubtSendStore = {
  list: () => Promise<EvmInDoubtSend[]>;
  /** Adds a signed transaction: to the account's record when it has this call and nonce, otherwise as its record. */
  add: (call: EvmInDoubtCall, nonce: number, hash: string, createdAt: number) => Promise<void>;
  /** Adds a signed cancel to the account's record with this nonce. Throws, and changes nothing, when there is none. */
  addCancel: (owner: string, chainId: string, nonce: number, hash: string) => Promise<void>;
  /** Forgets these transactions of the account, and its record once it holds none of the call's own. */
  remove: (owner: string, chainId: string, hashes: string[]) => Promise<void>;
};

/** A send was stopped before anything was signed, because of an earlier send of the account on the chain. */
export const EVM_PREVIOUS_SEND_PENDING = 'evm_previous_send_pending';
export const EVM_PREVIOUS_SEND_CONFIRMED = 'evm_previous_send_confirmed';
/** The earlier send was cancelled: the cancel was included, so the call never will be. Reported once. */
export const EVM_PREVIOUS_SEND_CANCELLED = 'evm_previous_send_cancelled';
/** The earlier send's nonce is used, but the network shows none of its receipts: it may have gone through. Reported once. */
export const EVM_PREVIOUS_SEND_UNVERIFIED = 'evm_previous_send_unverified';
/** A cancel was asked for an account and chain with no earlier send left to cancel. Nothing was signed. */
export const EVM_NO_PREVIOUS_SEND = 'evm_no_previous_send';

const previousSendErrors = new WeakSet<object>();

/**
 * Nothing was signed. `pending`: the earlier send can still be included, or the network could not be asked.
 * `confirmed`: the earlier send was included and succeeded, and this send is another call. `cancelled`: its cancel
 * was included instead. `unverified`: its nonce is used, and nothing says by which transaction. `sameCall` says
 * whether the earlier send is this very transfer, whose outcome is then the earlier one's.
 */
export class EvmPreviousSendError extends Error {
  constructor(
    readonly code: typeof EVM_PREVIOUS_SEND_PENDING | typeof EVM_PREVIOUS_SEND_CONFIRMED | typeof EVM_PREVIOUS_SEND_CANCELLED
      | typeof EVM_PREVIOUS_SEND_UNVERIFIED,
    readonly transactionHash: string,
    readonly sameCall: boolean
  ) {
    super(code);
    previousSendErrors.add(this);
  }

  // Identity only: a revoked proxy or an accessor must not be inspected.
  static is(error: unknown): error is EvmPreviousSendError {
    return typeof error === 'object' && error !== null && previousSendErrors.has(error);
  }
}

const HASH = /^0x[0-9a-f]{64}$/u;
const DECIMAL = /^(?:0|[1-9][0-9]*)$/u;
const DATA = /^0x(?:[0-9a-f]{2})*$/u;

const isHashList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((hash) => typeof hash === 'string' && HASH.test(hash)) &&
  new Set(value).size === value.length;

const isChecksummed = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/u.test(value)) return false;
  try {
    return getAddress(value) === value;
  } catch {
    return false;
  }
};

const isInDoubtSend = (value: unknown): value is EvmInDoubtSend => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;

  const record = value as Record<string, unknown>;
  const call = record.call as Record<string, unknown> | null | undefined;

  return (
    isChecksummed(record.owner) &&
    typeof record.chainId === 'string' && DECIMAL.test(record.chainId) && record.chainId !== '0' &&
    typeof call === 'object' && call !== null && !Array.isArray(call) &&
    isChecksummed(call.to) &&
    typeof call.value === 'string' && DECIMAL.test(call.value) &&
    typeof call.data === 'string' && DATA.test(call.data) &&
    Number.isSafeInteger(record.nonce) && (record.nonce as number) >= 0 &&
    isHashList(record.hashes) &&
    // Each cancel is one of the record's transactions, and at least one of them is the call's own.
    (record.cancelHashes === undefined || (isHashList(record.cancelHashes) &&
      record.cancelHashes.every((hash) => (record.hashes as string[]).includes(hash)) &&
      record.cancelHashes.length < record.hashes.length)) &&
    Number.isSafeInteger(record.createdAt) && (record.createdAt as number) >= 0
  );
};

const cancelsOf = (record: EvmInDoubtSend): string[] => record.cancelHashes ?? [];

const sameAccount = (record: Pick<EvmInDoubtSend, 'owner' | 'chainId'>, owner: string, chainId: string) =>
  record.owner === owner && record.chainId === chainId;

export const sameEvmCall = (record: EvmInDoubtCall, call: EvmInDoubtCall): boolean =>
  record.owner === call.owner && record.chainId === call.chainId && record.call.to === call.call.to &&
  record.call.value === call.call.value && record.call.data === call.call.data;

export function createStorageEvmInDoubtSendStore(
  backend: Pick<typeof storage, 'get' | 'set'> = storage
): EvmInDoubtSendStore {
  const read = async (): Promise<EvmInDoubtSend[]> => {
    const { evmInDoubtSends } = await backend.get(['evmInDoubtSends']);

    if (evmInDoubtSends === undefined) return [];
    if (!Array.isArray(evmInDoubtSends) || !evmInDoubtSends.every(isInDoubtSend) ||
      new Set(evmInDoubtSends.map(({ owner, chainId }) => `${owner}:${chainId}`)).size !== evmInDoubtSends.length)
      throw new Error('Invalid saved pending transaction records.');
    return evmInDoubtSends;
  };
  // Serialise read-modify-write across every store over this storage, so two sends never drop each other's record.
  const update = (change: (records: EvmInDoubtSend[]) => EvmInDoubtSend[]): Promise<void> =>
    withJournalLock(backend, 'evmInDoubtSends', async () => backend.set({ evmInDoubtSends: change(await read()) }));

  return {
    list: read,
    add: (call, nonce, hash, createdAt) => update((records) => {
      const others = records.filter((record) => !sameAccount(record, call.owner, call.chainId));
      const existing = records.find((record) => sameAccount(record, call.owner, call.chainId));

      if (existing && existing.nonce === nonce && sameEvmCall(existing, call)) {
        return existing.hashes.includes(hash)
          ? records
          : [...others, { ...existing, hashes: [...existing.hashes, hash] }];
      }
      return [...others, { ...call, call: { ...call.call }, nonce, hashes: [hash], createdAt }];
    }),
    addCancel: (owner, chainId, nonce, hash) => update((records) => {
      const existing = records.find((record) => sameAccount(record, owner, chainId));

      if (!existing || existing.nonce !== nonce || !HASH.test(hash)) throw new Error(EVM_NO_PREVIOUS_SEND);
      if (cancelsOf(existing).includes(hash)) return records;
      // A cancel is never the call's own transaction: a hash recorded as one cannot become the other.
      if (existing.hashes.includes(hash)) throw new Error(EVM_NO_PREVIOUS_SEND);
      return records.map((record) => record !== existing ? record
        : { ...existing, hashes: [...existing.hashes, hash], cancelHashes: [...cancelsOf(existing), hash] });
    }),
    remove: (owner, chainId, hashes) => update((records) => records.flatMap((record) => {
      if (!sameAccount(record, owner, chainId)) return [record];
      const left = record.hashes.filter((hash) => !hashes.includes(hash));
      const cancels = cancelsOf(record).filter((hash) => !hashes.includes(hash));
      // A record left with only cancels guards nothing: a cancel moves no funds.
      if (left.length === cancels.length) return [];
      const { cancelHashes: _, ...rest } = record;
      return [cancels.length ? { ...rest, hashes: left, cancelHashes: cancels } : { ...rest, hashes: left }];
    })),
  };
}

let defaultStore: EvmInDoubtSendStore | undefined;

export const getDefaultEvmInDoubtSendStore = (): EvmInDoubtSendStore =>
  (defaultStore ??= createStorageEvmInDoubtSendStore());

/** What the network says about the earlier send, read in this order: the latest nonce first, then each receipt. */
export type EvmInDoubtClient = {
  latestNonce: () => Promise<number>;
  /** 1 or 0 for an included transaction, null when there is no receipt. Throws when the node cannot tell. */
  receiptStatus: (hash: string) => Promise<0 | 1 | null>;
};

export type EvmInDoubtResolution =
  /** No earlier send of the account on the chain is in doubt: send normally. */
  | { kind: 'none' }
  /** The earlier send was this very call, and one of its transactions was included and succeeded: report it. */
  | { kind: 'landed'; hash: string }
  /** The earlier send of this call can still be included: sign with its nonce, so that at most one of them is. */
  | { kind: 'pinned'; nonce: number; hash: string; hashes: string[] };

/** What the network said about a record: it can still be included, or it is settled. */
type Settlement =
  | { settled: false }
  /**
   * `landed`: a transaction of the call was included and succeeded. `cancelled`: a cancel was included. `unverified`:
   * the nonce is used, but no recorded transaction has a receipt. None of them: one was included and failed.
   */
  | { settled: true; landed?: string; cancelled?: string; unverified?: string };

/** A server one block behind has a receipt a few seconds later: how often, and how far apart, a missing one is read. */
export const EVM_RECEIPT_LOOKUPS = 4;
export const EVM_RECEIPT_LOOKUP_INTERVAL_MS = 2_000;

type Told = Omit<Extract<Settlement, { settled: true }>, 'settled'>;

/**
 * Reads the latest nonce, then each recorded transaction's receipt. A transaction with a receipt was included, and
 * settles the nonce for every transaction signed with it. Without one, a latest nonce above the recorded one does not
 * say which transaction used it: another one, or the recorded one, when the receipt is asked of a server that has not
 * seen that block yet, as public endpoints have several, or of a node that no longer keeps it. The receipts are then
 * read again for a few seconds. A settled record is removed, one with an outcome to tell only once a page that `report` told has shown it. Any lookup failure throws
 * `pending` with the earlier hash and keeps the record.
 */
async function settleEvmInDoubtSend(
  store: EvmInDoubtSendStore,
  record: EvmInDoubtSend,
  client: EvmInDoubtClient,
  sameCall: boolean,
  report?: (settled: Told) => Shown
): Promise<Settlement> {
  const cancels = cancelsOf(record);
  let landed: string | undefined;
  let cancelled: string | undefined;
  let included = false;
  let latest: number;

  try {
    // The nonce first: a transaction included between the two reads still has its receipt.
    latest = await client.latestNonce();
    if (!Number.isSafeInteger(latest) || latest < 0) throw new Error('evm_nonce_unavailable');
    for (let lookup = 1; ; lookup++) {
      for (const hash of record.hashes) {
        const status = await client.receiptStatus(hash);

        if (status !== null) included = true;
        if (status === 1 && cancels.includes(hash)) cancelled ??= hash;
        else if (status === 1) landed ??= hash;
      }
      if (included || latest <= record.nonce || lookup === EVM_RECEIPT_LOOKUPS) break;
      await new Promise((resolve) => setTimeout(resolve, EVM_RECEIPT_LOOKUP_INTERVAL_MS));
    }
  } catch {
    throw new EvmPreviousSendError(EVM_PREVIOUS_SEND_PENDING, record.hashes[0], sameCall);
  }

  if (!included && latest <= record.nonce) return { settled: false };
  const told: Told = included ? { landed, cancelled } : { unverified: record.hashes[0] };
  const silent = included && landed === undefined && cancelled === undefined;
  // A record that stays only makes the next send ask the network again.
  await forgetOnceShown(silent ? NOTHING_TO_TELL : report?.(told), () =>
    store.remove(record.owner, record.chainId, record.hashes).catch(() => undefined));

  return { settled: true, ...told };
}

/** What a send or a cancel is refused with once the account's earlier send is settled, or undefined when there is nothing to tell. */
function previousSendSettled({ landed, cancelled, unverified }: Told): EvmPreviousSendError | undefined {
  if (landed !== undefined) return new EvmPreviousSendError(EVM_PREVIOUS_SEND_CONFIRMED, landed, false);
  if (cancelled !== undefined) return new EvmPreviousSendError(EVM_PREVIOUS_SEND_CANCELLED, cancelled, false);
  return unverified === undefined ? undefined : new EvmPreviousSendError(EVM_PREVIOUS_SEND_UNVERIFIED, unverified, false);
}

/**
 * Resolves the account's earlier send on the chain before a new one is signed (`settleEvmInDoubtSend`). While the
 * earlier send can still be included, only the same call goes on, with its nonce, and only while the record holds no
 * cancel; any other send is refused. A success is reported once: as this send's outcome for the same call, otherwise
 * by refusing this send. An included cancel, and a used nonce that no receipt explains, are reported once, by refusing
 * this send, even for the same call. `report` tells the page: the hash of a success of the same call, or the refusal.
 * Until the page has shown it the record stays, and the next send says it again. Any lookup failure signs nothing and
 * keeps the record.
 */
export async function resolveEvmInDoubtSend(
  store: EvmInDoubtSendStore,
  call: EvmInDoubtCall,
  client: EvmInDoubtClient,
  report?: (answer: string | EvmPreviousSendError) => Shown
): Promise<EvmInDoubtResolution> {
  const record = (await store.list()).find((entry) => sameAccount(entry, call.owner, call.chainId));

  if (!record) return { kind: 'none' };

  // After a cancel the user no longer wants the call: it is not signed again, even unchanged.
  const sameCall = cancelsOf(record).length === 0 && sameEvmCall(record, call);
  let answer: string | EvmPreviousSendError | undefined;
  const outcome = await settleEvmInDoubtSend(store, record, client, sameCall, (settled) => {
    answer = sameCall && settled.landed !== undefined ? settled.landed : previousSendSettled(settled);

    return answer === undefined ? NOTHING_TO_TELL : report?.(answer);
  });

  if (outcome.settled) {
    if (answer instanceof EvmPreviousSendError) throw answer;
    return answer === undefined ? { kind: 'none' } : { kind: 'landed', hash: answer };
  }
  if (!sameCall) throw new EvmPreviousSendError(EVM_PREVIOUS_SEND_PENDING, record.hashes[0], false);
  return { kind: 'pinned', nonce: record.nonce, hash: record.hashes[0], hashes: record.hashes };
}

/**
 * The account's record on the chain, before a cancel is signed for it: only while its send can still be included.
 * Throws `evm_no_previous_send` without a record, or when the network settled it without a success to report (the
 * record is removed); `confirmed` or `cancelled` once, when the call or a cancel was included; `unverified` once, when
 * the nonce is used and no receipt explains it; `pending` when a lookup failed. Nothing is signed in any of these
 * cases. The record of an outcome that `report` told stays until the page has shown it.
 */
export async function openEvmInDoubtSend(
  store: EvmInDoubtSendStore,
  owner: string,
  chainId: string,
  client: EvmInDoubtClient,
  report?: () => Shown
): Promise<EvmInDoubtSend> {
  const record = (await store.list()).find((entry) => sameAccount(entry, owner, chainId));

  if (!record) throw new Error(EVM_NO_PREVIOUS_SEND);

  const outcome = await settleEvmInDoubtSend(store, record, client, false, report);

  if (!outcome.settled) return record;
  throw previousSendSettled(outcome) ?? new Error(EVM_NO_PREVIOUS_SEND);
}
