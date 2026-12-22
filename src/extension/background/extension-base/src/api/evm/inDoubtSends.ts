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
 *
 * A refusal does not prove that a transaction can't be included: it can answer a second copy that the browser sent
 * (see isRequestRefusal), and another node can have taken the first. So a refused transaction stays recorded
 * (`refusedHashes`). The user was told that it failed, so once the record holds nothing else, the next send takes its
 * nonce without a stop, whatever it pays, and at most one of them is included.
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
  /** The hashes in `hashes` that a node refused. They can pay another call than `call`. Absent when there is none. */
  refusedHashes?: string[];
  /** When the call was last signed with this nonce, or first in a record of an older version. A cancel does not count. */
  createdAt: number;
};

export type EvmInDoubtCall = Pick<EvmInDoubtSend, 'owner' | 'chainId' | 'call'>;

export type EvmInDoubtSendStore = {
  list: () => Promise<EvmInDoubtSend[]>;
  /**
   * Adds a signed transaction: to the account's record when it has this nonce and either this call or only refused
   * transactions, otherwise as its record.
   */
  add: (call: EvmInDoubtCall, nonce: number, hash: string, createdAt: number) => Promise<void>;
  /** Adds a signed cancel to the account's record with this nonce. Throws, and changes nothing, when there is none. */
  addCancel: (owner: string, chainId: string, nonce: number, hash: string) => Promise<void>;
  /** Notes that a node refused this transaction of the account's record. */
  refuse: (owner: string, chainId: string, hash: string) => Promise<void>;
  /** Forgets these transactions of the account, and its record once it holds none of the call's own. */
  remove: (owner: string, chainId: string, hashes: string[]) => Promise<void>;
};

/** A send was stopped before anything was signed, because of an earlier send of the account on the chain. */
export const EVM_PREVIOUS_SEND_PENDING = 'evm_previous_send_pending';
export const EVM_PREVIOUS_SEND_CONFIRMED = 'evm_previous_send_confirmed';
/** The earlier send was cancelled: the cancel was included, so the call never will be. Reported once. */
export const EVM_PREVIOUS_SEND_CANCELLED = 'evm_previous_send_cancelled';
/**
 * The earlier send may have gone through: its nonce is used, but the network shows none of its receipts, or an earlier
 * nonce was unused for a day. Reported once.
 */
export const EVM_PREVIOUS_SEND_UNVERIFIED = 'evm_previous_send_unverified';
/** A cancel was asked for an account and chain with no earlier send left to cancel. Nothing was signed. */
export const EVM_NO_PREVIOUS_SEND = 'evm_no_previous_send';

const previousSendErrors = new WeakSet<object>();

/**
 * Nothing was signed. `pending`: the earlier send can still be included, or the network could not be asked.
 * `confirmed`: the earlier send was included and succeeded, and this send is another call. `cancelled`: its cancel
 * was included instead. `unverified`: its nonce is used, and nothing says by which transaction, or an earlier nonce was
 * unused for a day. `sameCall` says whether the earlier send is this very transfer, whose outcome is then the earlier one's.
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
    // An older version keeps the hashes of transactions that it removed.
    (record.refusedHashes === undefined || isHashList(record.refusedHashes)) &&
    Number.isSafeInteger(record.createdAt) && (record.createdAt as number) >= 0
  );
};

const cancelsOf = (record: EvmInDoubtSend): string[] => record.cancelHashes ?? [];
const isRefused = (record: EvmInDoubtSend, hash: string): boolean => record.refusedHashes?.includes(hash) ?? false;
const isRefusedOnly = (record: EvmInDoubtSend): boolean => record.hashes.every((hash) => isRefused(record, hash));

function withRefused(record: EvmInDoubtSend, refused: string[]): EvmInDoubtSend {
  const { refusedHashes: _, ...rest } = record;

  return refused.length ? { ...rest, refusedHashes: refused } : rest;
}

/** The record once the transaction of this hash is sent again, refused before or not. */
const sentAgain = (record: EvmInDoubtSend, hash: string): EvmInDoubtSend =>
  withRefused(record, (record.refusedHashes ?? []).filter((refused) => refused !== hash));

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

      if (existing && existing.nonce === nonce && (sameEvmCall(existing, call) || isRefusedOnly(existing))) {
        const hashes = existing.hashes.includes(hash) ? existing.hashes : [...existing.hashes, hash];

        // A node can keep this copy as long as it could have kept the first one: the hold starts anew.
        return [...others, { ...sentAgain(existing, hash), call: { ...call.call }, hashes, createdAt }];
      }
      return [...others, { ...call, call: { ...call.call }, nonce, hashes: [hash], createdAt }];
    }),
    addCancel: (owner, chainId, nonce, hash) => update((records) => {
      const existing = records.find((record) => sameAccount(record, owner, chainId));

      if (!existing || existing.nonce !== nonce || !HASH.test(hash)) throw new Error(EVM_NO_PREVIOUS_SEND);
      if (cancelsOf(existing).includes(hash)) return records.map((record) => record !== existing ? record : sentAgain(existing, hash));
      // A cancel is never the call's own transaction: a hash recorded as one cannot become the other.
      if (existing.hashes.includes(hash)) throw new Error(EVM_NO_PREVIOUS_SEND);
      return records.map((record) => record !== existing ? record
        : { ...existing, hashes: [...existing.hashes, hash], cancelHashes: [...cancelsOf(existing), hash] });
    }),
    refuse: (owner, chainId, hash) => update((records) => records.map((record) =>
      !sameAccount(record, owner, chainId) || !record.hashes.includes(hash) || isRefused(record, hash) ? record
        : withRefused(record, [...(record.refusedHashes ?? []), hash]))),
    remove: (owner, chainId, hashes) => update((records) => records.flatMap((record) => {
      if (!sameAccount(record, owner, chainId)) return [record];
      const left = record.hashes.filter((hash) => !hashes.includes(hash));
      const cancels = cancelsOf(record).filter((hash) => !hashes.includes(hash));
      // A record left with only cancels guards nothing: a cancel moves no funds.
      if (left.length === cancels.length) return [];
      const { cancelHashes: _, ...rest } = withRefused(record, left.filter((hash) => isRefused(record, hash)));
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
  /** The nonce after those of the node's waiting transactions. Read last, and only while the send is still held. */
  pendingNonce: () => Promise<number>;
  /** 1 or 0 for an included transaction, null when there is no receipt. Throws when the node cannot tell. */
  receiptStatus: (hash: string) => Promise<0 | 1 | null>;
};

export type EvmInDoubtResolution =
  /** No earlier send of the account on the chain is in doubt: send normally. */
  | { kind: 'none' }
  /** The earlier send was this very call, and one of its transactions was included and succeeded: report it. */
  | { kind: 'landed'; hash: string }
  /**
   * The earlier send can still be included: sign with its nonce, so that at most one of them is. It was this call, or
   * `refused`: a node refused every transaction of the record, and none waits at its nonce.
   */
  | { kind: 'pinned'; nonce: number; hash: string; hashes: string[]; refused: boolean };

/** What the network said about a record: it can still be included, or it is settled. */
type Settlement =
  /** `next` is the first nonce that no transaction of the account has, as far as the node knows. */
  | { settled: false; next: number }
  /**
   * `landed`: a transaction of the call was included and succeeded. `cancelled`: a cancel was included. `unverified`:
   * no recorded transaction has a receipt, but the nonce is used, or an earlier one was unused for as long as the send
   * is held. None of them: one was included and failed.
   */
  | { settled: true; landed?: string; cancelled?: string; unverified?: string };

/** A server one block behind has a receipt a few seconds later: how often, and how far apart, a missing one is read. */
export const EVM_RECEIPT_LOOKUPS = 4;
export const EVM_RECEIPT_LOOKUP_INTERVAL_MS = 2_000;
/**
 * How long a send is held whose nonce comes after an unused one, from when it was last signed. A node keeps such a
 * transaction for hours (geth 3, Besu 13), and the next payment takes the missing nonce, so both would be included. The
 * clock can be set back meanwhile, so the hold is the distance from that time in both directions.
 */
export const EVM_NONCE_GAP_HOLD_MS = 24 * 60 * 60_000;

type Told = Omit<Extract<Settlement, { settled: true }>, 'settled'>;

function requireNonce(nonce: number): number {
  if (!Number.isSafeInteger(nonce) || nonce < 0) throw new Error('evm_nonce_unavailable');

  return nonce;
}

/**
 * Reads the latest nonce, then each recorded transaction's receipt. A transaction with a receipt was included, and
 * settles the nonce for every transaction signed with it. Without one, a latest nonce above the recorded one does not
 * say which transaction used it: another one, or the recorded one, when the receipt is asked of a server that has not
 * seen that block yet, as public endpoints have several, or of a node that no longer keeps it. The receipts are then
 * read again for a few seconds. A nonce that comes after an unused one cannot be used, by the call or a cancel, until
 * something is included with every nonce before it, which may be never, also while a transaction waits there with too
 * low a fee: after `EVM_NONCE_GAP_HOLD_MS` it is reported as unverified too, and at once when the clock was set back by
 * as much. A smaller correction of the clock leaves the hold as it was, which then ends within twice that time. A
 * settled record is removed, one with an outcome to tell only once a page that `report` told has shown it. Any lookup
 * failure throws `pending` with the earlier hash and keeps the record.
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
  let next: number | undefined;

  try {
    // The nonce first: a transaction included between the two reads still has its receipt.
    const latest = requireNonce(await client.latestNonce());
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
    const distance = Math.abs(Date.now() - record.createdAt);

    // Behind an unused nonce only time ends the hold: a transaction with too low a fee can wait there for good.
    if (!included && (latest === record.nonce || (latest < record.nonce && distance < EVM_NONCE_GAP_HOLD_MS)))
      next = Math.max(latest, requireNonce(await client.pendingNonce()));
  } catch {
    throw new EvmPreviousSendError(EVM_PREVIOUS_SEND_PENDING, record.hashes[0], sameCall);
  }

  if (next !== undefined) return { settled: false, next };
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
 * cancel that may be included; any other send is refused. After a send that the node only refused, every call goes on
 * with its nonce, unless the node has a transaction waiting there. A success is reported once: as this send's outcome
 * for the same call, unless a website asked for it, otherwise by refusing this send. An included cancel, a used nonce
 * that no receipt explains, and an earlier nonce that stays unused are reported once, by refusing this send, even for the
 * same call. `report` tells the page: the hash of a success of the same call, or the refusal. Until the page has shown it
 * the record stays, and the next send says it again. Any lookup failure signs nothing and keeps the record.
 */
export async function resolveEvmInDoubtSend(
  store: EvmInDoubtSendStore,
  call: EvmInDoubtCall,
  client: EvmInDoubtClient,
  report?: (answer: string | EvmPreviousSendError) => Shown,
  /** Whether this send may be the earlier one asked for again. A website's request is always one of its own. */
  isRetry = true
): Promise<EvmInDoubtResolution> {
  const record = (await store.list()).find((entry) => sameAccount(entry, call.owner, call.chainId));

  if (!record) return { kind: 'none' };

  // After a cancel the user no longer wants the call: it is not signed again, even unchanged.
  const sameCall = cancelsOf(record).every((hash) => isRefused(record, hash)) && sameEvmCall(record, call);
  let answer: string | EvmPreviousSendError | undefined;
  const outcome = await settleEvmInDoubtSend(store, record, client, sameCall, (settled) => {
    // A refused transaction can have paid another call, and the user was told that it failed.
    answer = isRetry && sameCall && settled.landed !== undefined && !isRefused(record, settled.landed)
      ? settled.landed : previousSendSettled(settled);

    return answer === undefined ? NOTHING_TO_TELL : report?.(answer);
  });

  if (outcome.settled === true) {
    if (answer instanceof EvmPreviousSendError) throw answer;
    return answer === undefined ? { kind: 'none' } : { kind: 'landed', hash: answer };
  }
  const refused = isRefusedOnly(record) && outcome.next === record.nonce;
  // While an earlier nonce is missing, nothing at the recorded one would be included.
  if (outcome.next < record.nonce || (!sameCall && !refused))
    throw new EvmPreviousSendError(EVM_PREVIOUS_SEND_PENDING, record.hashes[0], sameCall);
  return { kind: 'pinned', nonce: record.nonce, hash: record.hashes[0], hashes: record.hashes, refused };
}

/**
 * The account's record on the chain, before a cancel is signed for it: only while its send can still be included.
 * Throws `evm_no_previous_send` without a record, or when the network settled it without a success to report (the
 * record is removed); `confirmed` or `cancelled` once, when the call or a cancel was included; `unverified` once, when
 * the send is `unverified`; `pending` when a lookup failed. Nothing is signed in any of these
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
