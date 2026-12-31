import { beginCell, storeMessage, type Address, type Cell } from '@ton/core';
import { PreviousSendError } from '@extension-base/api/previousSend';
import { storage } from '@extension-base/stores/Storage';
import { withJournalLock } from '@extension-base/stores/JournalLock';
import { forgetOnceShown, type Shown } from '@extension-base/utils/onceShown';
import { TonProviderError, type TonNetworkKind } from '@extension-base/services/ton-provider';
import type { TonWalletState } from '@extension-base/services/ton-provider/types';
import { isRequestRefusal } from '@/util/endpointFailover';

/**
 * A signed TON wallet message whose broadcast may have reached the network, kept until the wallet's seqno settles it.
 *
 * The wallet contract (V4R2) accepts an external message only while the message's seqno equals the wallet's and the
 * chain time is before the message's `valid_until`; accepting one increments the seqno. A retry after an ambiguous
 * broadcast reads the seqno again. Once the first message has been processed that seqno has moved on, so the retry
 * would sign a new transfer that is also accepted: both pay. While the seqno has not moved, two messages with the same
 * seqno exclude each other. So before a new send from the same wallet on the same network:
 *
 * - the seqno moved past the recorded one: the recorded message, or another with its seqno, was processed. This is
 *   reported once, with the recorded hash, and the send stops;
 * - the seqno equals the recorded one and the clock read before the lookup is past `valid_until` by the margin: the
 *   message has expired, unless the node lags or the clock is wrong, and the node does not say how old its answer is.
 *   So this too is reported once, with the recorded hash, and the send stops. No message is signed for longer than
 *   `TON_SEND_HOLD_SECONDS`, but up to 4.2.11 a website could ask for a day, and such a record can still be there. So the
 *   wait ends after a few minutes in any case, and when the clock was set back;
 * - the seqno is below the recorded one and that wait is over: the node lags, or another wallet app with the same phrase
 *   sent everything and deleted the account, whose seqno then starts at 0. This is reported once in the same way. The
 *   next message is signed with that very seqno, so a node that lags costs a message that the contract refuses, and never
 *   a second payment;
 * - otherwise the message may still be processed, and the send is refused.
 *
 * A report removes the record once a page has shown it, and then the next send goes. A failed lookup, or a record that
 * cannot be read, refuses the send and keeps the record. The record holds only public data, never key material, and is
 * written before the message leaves the wallet.
 */
export type TonPendingSend = {
  /** The wallet contract's raw address, `workchain:hex`. */
  address: string;
  network: TonNetworkKind;
  /** The seqno the message was signed with. */
  seqno: number;
  /** Unix seconds. The contract refuses the message at or after this chain time. */
  validUntil: number;
  /** The normalized external message hash (TEP-467), 64 lowercase hex characters: what explorers look the message up by. */
  hash: string;
  /** Milliseconds. */
  recordedAt: number;
};

export type TonPendingSends = Record<string, TonPendingSend>;

export type TonPendingSendStore = {
  /** The record of this wallet on this network. Throws when the stored records cannot be read. */
  get: (network: TonNetworkKind, address: string) => Promise<TonPendingSend | undefined>;
  save: (record: TonPendingSend) => Promise<void>;
  /** Removes the record of this exact message. A newer record for the wallet is kept. */
  remove: (record: Pick<TonPendingSend, 'network' | 'address' | 'hash'>) => Promise<void>;
};

/** Clock skew between the wallet and the chain, and the lag of the provider's seqno, are taken to stay below this. */
export const TON_SEND_CLOCK_MARGIN_SECONDS = 60;
/**
 * How long a message is valid at most from its signing, whatever a website asks for. So also how long a message in doubt
 * holds back the next send at most, before the margin.
 */
export const TON_SEND_HOLD_SECONDS = 300;

/**
 * The broadcast may have reached the network, or an earlier one was processed. `transactionHash` is the message hash
 * the user checks in the history or an explorer before sending again.
 */
export class TonTransactionStatusUnknownError extends Error {
  constructor(
    readonly transactionHash: string,
    code: 'ton_broadcast_ambiguous' | 'ton_previous_send_processed' | 'ton_previous_send_unverified' = 'ton_broadcast_ambiguous'
  ) {
    super(code);
    this.name = 'TonTransactionStatusUnknownError';
  }
}

/** Whether a send stopped, with nothing signed, to report an earlier one. The next send goes once a page showed that. */
export const reportsPreviousTonSend = (error: unknown): error is TonTransactionStatusUnknownError =>
  error instanceof TonTransactionStatusUnknownError && error.message !== 'ton_broadcast_ambiguous';

const HASH = /^[0-9a-f]{64}$/u;
const RAW_ADDRESS = /^-?[0-9]{1,3}:[0-9a-f]{64}$/u;
const isSeconds = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function tonPendingSendKey(network: TonNetworkKind, address: string): string {
  return JSON.stringify([network, address]);
}

function parseRecord(key: string, value: unknown): TonPendingSend {
  if (!isPlainObject(value)) throw new Error('ton_send_record_invalid');

  const { address, network, seqno, validUntil, hash, recordedAt } = value;

  if (
    typeof address !== 'string' || !RAW_ADDRESS.test(address) ||
    (network !== 'mainnet' && network !== 'testnet') ||
    !isSeconds(seqno) || seqno > 0xffffffff ||
    !isSeconds(validUntil) || validUntil > 0xffffffff ||
    typeof hash !== 'string' || !HASH.test(hash) ||
    !isSeconds(recordedAt) ||
    tonPendingSendKey(network, address) !== key
  ) throw new Error('ton_send_record_invalid');

  return { address, network, seqno, validUntil, hash, recordedAt };
}

export function createStorageTonPendingSendStore(
  backend: Pick<typeof storage, 'get' | 'set'> = storage
): TonPendingSendStore {
  const read = async (): Promise<Record<string, unknown>> => {
    const { tonSendsInDoubt } = await backend.get(['tonSendsInDoubt']);

    if (tonSendsInDoubt === undefined) return {};
    // A damaged journal is never overwritten, and it refuses every send until it can be read.
    if (!isPlainObject(tonSendsInDoubt)) throw new Error('ton_send_records_invalid');

    return tonSendsInDoubt;
  };
  // Serialise read-modify-write across every store over this storage, so two sends never drop each other's record.
  // Records of other wallets are written back as they were read.
  const update = (change: (records: Record<string, unknown>) => Record<string, unknown>): Promise<void> =>
    withJournalLock(backend, 'tonSendsInDoubt', async () =>
      backend.set({ tonSendsInDoubt: change(await read()) as TonPendingSends }));

  return {
    get: async (network, address) => {
      const key = tonPendingSendKey(network, address);
      const records = await read();

      return Object.hasOwn(records, key) ? parseRecord(key, records[key]) : undefined;
    },
    save: (record) => {
      const key = tonPendingSendKey(record.network, record.address);
      const copy = parseRecord(key, { ...record });

      return update((records) => ({ ...records, [key]: copy }));
    },
    remove: ({ network, address, hash }) => {
      const key = tonPendingSendKey(network, address);

      return update((records) => {
        const stored = records[key];
        if (!isPlainObject(stored) || stored.hash !== hash) return records;

        const { [key]: _removed, ...rest } = records;

        return rest;
      });
    },
  };
}

let defaultStore: TonPendingSendStore | undefined;

export const getDefaultTonPendingSendStore = (): TonPendingSendStore =>
  (defaultStore ??= createStorageTonPendingSendStore());

/**
 * The hash explorers and TON indexers find an external message by (TEP-467): the message with no source, no import
 * fee and no state init, its body in a reference.
 */
export function tonExternalMessageHash(to: Address, body: Cell): string {
  return beginCell()
    .store(storeMessage({ info: { type: 'external-in', dest: to, importFee: 0n }, init: null, body }, { forceRef: true }))
    .endCell()
    .hash()
    .toString('hex');
}

// HTTP statuses, or TI JSON-RPC answer codes, with which the API refused the request itself: the message was not
// passed on. A timeout, a dropped connection, a 5xx, an unreadable answer or any other code may come after the message
// reached a node.
/** Whether a failed `sendMessage` proves the message never left the provider. Anything else may have reached the network. */
export function isDefiniteTonBroadcastRefusal(error: unknown): boolean {
  if (!(error instanceof TonProviderError)) return false;
  // Thrown by sendMessage before it makes any request.
  if (error.code === 'ton_provider_unverified' || error.code === 'ton_broadcast_unavailable') return true;

  return error.code === 'ton_provider_request_failed' && isRequestRefusal(error.status);
}

export type TonSendGateDecision =
  /** No record: sign with the seqno that was read. */
  | 'sign'
  /** The network took no message with the recorded seqno in time, as far as it tells: report the recorded hash, and stop. */
  | 'unverified'
  /** The recorded message may still be processed, or the chain could not be read: refuse. */
  | 'pending'
  /** The wallet processed a message with the recorded seqno: report it with the recorded hash, and stop. */
  | 'processed';

/**
 * The gate before a new send. `seqno` is the wallet's seqno as read for this send, or undefined when the lookup failed;
 * `nowSeconds` is the clock read before that lookup.
 */
export function decideTonSendGate(record: TonPendingSend | undefined, seqno: number | undefined, nowSeconds: number): TonSendGateDecision {
  if (!record) return 'sign';
  if (seqno === undefined) return 'pending';
  if (seqno > record.seqno) return 'processed';

  const recordedAt = Math.floor(record.recordedAt / 1000);
  const holdUntil = Math.min(record.validUntil, recordedAt + TON_SEND_HOLD_SECONDS) + TON_SEND_CLOCK_MARGIN_SECONDS;

  return nowSeconds >= recordedAt && nowSeconds < holdUntil ? 'pending' : 'unverified';
}

const forget = (store: TonPendingSendStore, record: TonPendingSend): Promise<void> =>
  // A fixed message: storage errors can carry the address or the hash. A record left behind is settled by the next send.
  store.remove(record).catch(() => {
    console.warn('[TON] Failed to clear a settled pending send');
  });

/**
 * Reads the wallet's state for a new send and applies the gate. Returns the state to sign with, or throws:
 * `ton_previous_send_pending` while an earlier message may still be processed or cannot be checked, and
 * once each, `TonTransactionStatusUnknownError('ton_previous_send_processed')` when it was processed and
 * `TonTransactionStatusUnknownError('ton_previous_send_unverified')` when it has expired, as far as the network tells.
 */
export async function admitTonSend({ store, network, address, lookup, afterLookup, nowSeconds, report }: {
  store: TonPendingSendStore;
  network: TonNetworkKind;
  address: string;
  lookup: () => Promise<TonWalletState>;
  /** Runs once the lookup has settled, before anything is decided; what it throws stops the send as it is. */
  afterLookup: () => void;
  /** Unix seconds. */
  nowSeconds: () => number;
  /** Tells the page of the earlier send. Its record stays until the page has shown that. */
  report: ((error: TonTransactionStatusUnknownError) => Shown) | undefined;
}): Promise<TonWalletState> {
  let record: TonPendingSend | undefined;

  try {
    record = await store.get(network, address);
  } catch {
    // A fixed code: storage errors can carry the address or the hash. An unreadable journal may hold a record.
    throw new Error('ton_previous_send_pending');
  }

  // The clock before the lookup: the seqno read after it covers the chain at least up to this time, less the margin.
  const now = nowSeconds();
  let state: TonWalletState | undefined;
  let failure: { error: unknown } | undefined;

  try {
    state = await lookup();
  } catch (error) {
    failure = { error };
  }

  afterLookup();
  // Without a record the send stops with the lookup's own failure, as before.
  if (failure && !record) throw failure.error;

  const stop = async (code: 'ton_previous_send_processed' | 'ton_previous_send_unverified'): Promise<never> => {
    const error = new TonTransactionStatusUnknownError(record!.hash, code);

    await forgetOnceShown(report?.(error), () => forget(store, record!));
    throw error;
  };

  switch (decideTonSendGate(record, state?.seqno, now)) {
    case 'sign':
      return state!;
    case 'processed':
      return stop('ton_previous_send_processed');
    case 'unverified':
      return stop('ton_previous_send_unverified');
    default:
      throw new PreviousSendError('ton_previous_send_pending', record!.hash);
  }
}

/**
 * Records the signed message, then sends it. `beforeSend` runs after the record is written and before the message
 * leaves; if it throws, nothing was sent and the record is removed, as after a definite refusal by the provider, which
 * is thrown as it came. A broadcast that succeeds removes the record once the page that `report` tells has shown it;
 * until then the next send says what became of this one. Any other failure keeps the record and throws
 * `TonTransactionStatusUnknownError` with the message hash.
 */
export async function broadcastTonSend({ store, record, beforeSend, send, report }: {
  store: TonPendingSendStore;
  record: TonPendingSend;
  beforeSend: () => void;
  send: () => Promise<void>;
  report: (() => Shown) | undefined;
}): Promise<void> {
  try {
    await store.save(record);
  } catch {
    // A fixed code: storage errors can carry the address or the hash. Nothing has been sent.
    throw new Error('ton_send_record_unavailable');
  }

  try {
    beforeSend();
  } catch (error) {
    await forget(store, record);
    throw error;
  }

  try {
    await send();
  } catch (error) {
    // Provider text is not passed on; the hash identifies the message.
    if (!isDefiniteTonBroadcastRefusal(error)) throw new TonTransactionStatusUnknownError(record.hash);

    await forget(store, record);
    throw error;
  }

  await forgetOnceShown(report?.(), () => forget(store, record));
}
