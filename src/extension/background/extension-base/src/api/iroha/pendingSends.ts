import { stopForPreviousSend, type ReportTransfer } from '@extension-base/api/previousSend';
import { storage } from '@extension-base/stores/Storage';
import { withJournalLock } from '@extension-base/stores/JournalLock';
import type { IrohaToriiWalletClient } from '@extension-base/services/iroha-torii-service';

/**
 * A signed Iroha transfer whose outcome no page has shown, kept until the ledger settles it.
 *
 * Nothing in a second transfer excludes the first one: signed again, both are applied. So before a new send from the
 * same account on the same network Torii is asked what became of the recorded transaction. Only an answer from the
 * ledger's state settles it; a queue and a cache report failures before the transaction reaches the ledger.
 *
 * - applied: this is reported once, with its hash, and the send stops;
 * - rejected or expired in the ledger's state: it can never apply, and the send goes on;
 * - anything else, a missing status and a failed lookup included, proves nothing. The ledger applies the transaction
 *   only within its time to live, so the send is refused until that is over, by a margin for the clocks. After it this
 *   too is reported once, with the hash, and the send stops.
 *
 * A report removes the record once a page has shown it, and then the next send goes. The record holds only public data
 * and is written before the transaction leaves the wallet.
 */
export type IrohaPendingSend = {
  /** The I105 address of the sending account: the same for every wallet entry with its key. */
  address: string;
  network: IrohaToriiWalletClient['network'];
  /** 64 lowercase hex characters. */
  hash: string;
  /** Milliseconds: the creation time signed in the transaction, which its time to live starts from. */
  createdAt: number;
};

export type IrohaPendingSends = Record<string, IrohaPendingSend>;

export type IrohaPendingSendStore = {
  /** The record of this account on this network. Throws when the stored records cannot be read. */
  get: (network: IrohaPendingSend['network'], address: string) => Promise<IrohaPendingSend | undefined>;
  save: (record: IrohaPendingSend) => Promise<void>;
  /** Removes the record of this exact transaction. A newer record for the account is kept. */
  remove: (record: IrohaPendingSend) => Promise<void>;
};

export const IROHA_TRANSFER_TTL_MS = 60_000;
/** The clocks of the wallet and of the ledger are taken to differ by less than this. */
export const IROHA_SEND_CLOCK_MARGIN_MS = 60_000;

const HASH = /^[0-9a-f]{64}$/u;
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const recordKey = (network: IrohaPendingSend['network'], address: string): string => JSON.stringify([network, address]);

function parseRecord(key: string, value: unknown): IrohaPendingSend {
  if (!isPlainObject(value)) throw new Error('iroha_send_record_invalid');

  const { address, network, hash, createdAt } = value;

  if (
    typeof address !== 'string' || !address ||
    (network !== 'taira' && network !== 'nexus') ||
    typeof hash !== 'string' || !HASH.test(hash) ||
    !Number.isSafeInteger(createdAt) || (createdAt as number) < 0 ||
    recordKey(network, address) !== key
  ) throw new Error('iroha_send_record_invalid');

  return { address, network, hash, createdAt: createdAt as number };
}

export function createStorageIrohaPendingSendStore(
  backend: Pick<typeof storage, 'get' | 'set'> = storage
): IrohaPendingSendStore {
  const read = async (): Promise<Record<string, unknown>> => {
    const { irohaSendsInDoubt } = await backend.get(['irohaSendsInDoubt']);

    if (irohaSendsInDoubt === undefined) return {};
    // A damaged journal is never overwritten, and it refuses every send until it can be read.
    if (!isPlainObject(irohaSendsInDoubt)) throw new Error('iroha_send_records_invalid');

    return irohaSendsInDoubt;
  };
  // Serialise read-modify-write across every store over this storage, so two sends never drop each other's record.
  // Records of other accounts are written back as they were read.
  const update = (change: (records: Record<string, unknown>) => Record<string, unknown>): Promise<void> =>
    withJournalLock(backend, 'irohaSendsInDoubt', async () =>
      backend.set({ irohaSendsInDoubt: change(await read()) as IrohaPendingSends }));

  return {
    get: async (network, address) => {
      const key = recordKey(network, address);
      const records = await read();

      return Object.hasOwn(records, key) ? parseRecord(key, records[key]) : undefined;
    },
    save: (record) => {
      const key = recordKey(record.network, record.address);
      const copy = parseRecord(key, { ...record });

      return update((records) => ({ ...records, [key]: copy }));
    },
    remove: ({ network, address, hash }) => update((records) => {
      const { [recordKey(network, address)]: stored, ...rest } = records;

      return isPlainObject(stored) && stored.hash === hash ? rest : records;
    }),
  };
}

let defaultStore: IrohaPendingSendStore | undefined;

export const getDefaultIrohaPendingSendStore = (): IrohaPendingSendStore =>
  (defaultStore ??= createStorageIrohaPendingSendStore());

export const forgetIrohaSend = (store: IrohaPendingSendStore, record: IrohaPendingSend): Promise<void> =>
  // A fixed message: storage errors can carry the address or the hash. A record left behind is settled by the next send.
  store.remove(record).catch(() => console.warn('Failed to clear a settled Iroha send'));

/**
 * Settles the account's earlier send before a new one is signed. Throws `iroha_previous_send_pending` while the earlier
 * one may still be applied, and once each `iroha_previous_send_confirmed` when it was applied and
 * `iroha_previous_send_unverified` when its time is over and the ledger does not say what became of it.
 */
export async function requireNoIrohaSendInDoubt({ address, retiredAddress, ...options }: IrohaSendCheck & {
  /** The same account's address from before its network changed format. A send recorded then is still its send. */
  retiredAddress?: string;
}): Promise<void> {
  if (retiredAddress && retiredAddress !== address) await settleIrohaSend({ ...options, address: retiredAddress });
  await settleIrohaSend({ ...options, address });
}

type IrohaSendCheck = {
  client: Pick<IrohaToriiWalletClient, 'getTransactionStatus'>;
  store: IrohaPendingSendStore;
  network: IrohaPendingSend['network'];
  address: string;
  report: ReportTransfer | undefined;
  now?: () => number;
};

async function settleIrohaSend({ client, store, network, address, report, now = Date.now }: IrohaSendCheck): Promise<void> {
  // A fixed code: storage errors can carry the address or the hash. An unreadable journal may hold a record.
  const record = await store.get(network, address).catch(() => { throw new Error('iroha_previous_send_pending'); });

  if (!record) return;

  // The clock before the lookup: an answer read after it covers the ledger at least up to this time, less the margin.
  const askedAt = now();
  const status = await client.getTransactionStatus(record.hash).catch(() => null);
  const kind = status?.resolved_from === 'state' ? status.status.kind : undefined;
  const forget = () => forgetIrohaSend(store, record);

  if (kind === 'Rejected' || kind === 'Expired') return forget();
  if (kind === 'Applied') return stopForPreviousSend('iroha_previous_send_confirmed', report, forget, record.hash);
  // A clock that was set back would never reach the end, so then the wait is over at once.
  if (askedAt >= record.createdAt && askedAt < record.createdAt + IROHA_TRANSFER_TTL_MS + IROHA_SEND_CLOCK_MARGIN_MS) {
    throw new Error('iroha_previous_send_pending');
  }

  await stopForPreviousSend('iroha_previous_send_unverified', report, forget, record.hash);
}
