import { createStorageBitcoinPendingSendStore } from '@extension-base/api/bitcoin/pendingSends';
import { createStorageEvmInDoubtSendStore } from '@extension-base/api/evm/inDoubtSends';
import { createStorageSolanaPendingSendStore } from '@extension-base/api/solana/pendingSends';
import { StorageWeb } from '@extension-base/stores/StorageWeb';
import { describe, expect, it, vi } from 'vitest';

function createDatabaseHarness() {
  const put = vi.fn();
  const read = { result: { authUrls: { existing: true } } as unknown, onsuccess: null as (() => void) | null };
  const transaction = {
    error: null as Error | null,
    objectStore: vi.fn(() => ({ put, get: () => read })),
    onabort: null as ((event: Event) => void) | null,
    oncomplete: null as ((event: Event) => void) | null,
    onerror: null as ((event: Event) => void) | null,
  };
  const database = {
    transaction: vi.fn(() => transaction),
  };

  return { database, put, transaction, read };
}

describe('StorageWeb', () => {
  it.each(['bitcoin', 'solana', 'evm'] as const)('distinguishes a missing %s pending journal from damaged evidence', async (chain) => {
    const { database, read, put } = createDatabaseHarness();
    const storage = new StorageWeb();
    vi.spyOn(storage, 'openDatabase').mockResolvedValue(database as unknown as IDBDatabase);
    const journal = {
      bitcoin: createStorageBitcoinPendingSendStore,
      solana: createStorageSolanaPendingSendStore,
      evm: createStorageEvmInDoubtSendStore,
    }[chain](storage);
    const key = chain === 'evm' ? 'evmInDoubtSends' : `${chain}PendingSends`;
    async function list(record: unknown) {
      read.result = record;
      const pending = journal.list();
      await Promise.resolve();
      read.onsuccess?.();
      return pending;
    }

    await expect(list(undefined)).resolves.toEqual([]);
    await expect(list({ authUrls: {} })).resolves.toEqual([]);
    await expect(list({ [key]: [] })).resolves.toEqual([]);
    for (const value of [null, undefined, {}, [null]]) {
      await expect(list({ [key]: value })).rejects.toThrow('Invalid saved pending transaction records');
    }
    expect(put).not.toHaveBeenCalled();
  });

  it('resolves set only after the IndexedDB transaction commits', async () => {
    const { database, put, transaction, read } = createDatabaseHarness();
    const storage = new StorageWeb();
    const settled = vi.fn();

    vi.spyOn(storage, 'openDatabase').mockResolvedValue(database as unknown as IDBDatabase);
    const write = storage.set({ balances: {} });

    void write.then(settled);
    await Promise.resolve();
    read.onsuccess?.();
    expect(put).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledWith({ authUrls: { existing: true }, balances: {} }, 'storageItem');
    expect(settled).not.toHaveBeenCalled();

    transaction.oncomplete?.(new Event('complete'));
    await expect(write).resolves.toBeUndefined();
    expect(settled).toHaveBeenCalledOnce();
  });

  it('rejects set when the IndexedDB transaction fails', async () => {
    const { database, transaction } = createDatabaseHarness();
    const storage = new StorageWeb();
    const error = new Error('disk failure');

    vi.spyOn(storage, 'openDatabase').mockResolvedValue(database as unknown as IDBDatabase);
    const write = storage.set({ balances: {} });

    await Promise.resolve();
    transaction.error = error;
    transaction.onerror?.(new Event('error'));

    await expect(write).rejects.toThrow('disk failure');
  });

  it('rejects get when IndexedDB cannot be opened', async () => {
    const storage = new StorageWeb();

    vi.spyOn(storage, 'openDatabase').mockRejectedValue(new Error('database unavailable'));

    await expect(storage.get(['balances'])).rejects.toThrow('database unavailable');
  });
});
