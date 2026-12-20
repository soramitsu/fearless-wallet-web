import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import BaseWebStore from '@extension-base/stores/BaseWeb';
import { tonStore } from '@extension-base/stores/TonStore';
import { bulkReads, stubStringKeyRange } from '../helpers/string-key-range';

vi.mock('@/consts/global', async original => ({ ...(await original<Record<string, unknown>>()), IS_EXTENSION: false }));

beforeEach(stubStringKeyRange);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('loads only TON rows, keeps historical fields, and reports malformed rows without account keys', async () => {
  const account = {
    address: 'public-ton', name: 'Fixture', publicKeyHex: 'ab'.repeat(32),
    cipherSeed: 'public historical fixture', pendingCipherSeed: 'pending fixture', futureField: 9,
  };
  const records = {
    'fw:account:other': { unrelated: true },
    'fw:ton:public-ton': account,
    'fw:ton:wrong-address': account,
    'fw:ton:__proto__': null,
    'fw:ton;other': account,
  };
  const reads = bulkReads(records);
  const tx = { objectStore: () => reads, oncomplete: undefined as (() => void) | undefined };
  const transaction = vi.fn(() => tx);
  vi.spyOn(BaseWebStore.prototype, 'openDatabase').mockResolvedValue({ transaction } as unknown as IDBDatabase);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const loading = tonStore.readAll();
  await vi.waitFor(() => expect(reads.getAll).toHaveBeenCalledOnce());
  expect(transaction).toHaveBeenCalledExactlyOnceWith('fw-wallet', 'readonly');
  expect(reads.getAllKeys.mock.results[0].value.result).toEqual(['fw:ton:__proto__', 'fw:ton:public-ton', 'fw:ton:wrong-address']);
  tx.oncomplete!();
  await expect(loading).resolves.toEqual([account]);
  expect(tonStore.hasUnreadableRecords).toBe(true);
  expect(warn.mock.calls).toEqual([
    ['Stored TON account could not be loaded. Recovery data is retained.'],
    ['Stored TON account could not be loaded. Recovery data is retained.'],
  ]);
});

it('preserves the last recovery warning on read failure and clears it after a healthy empty read', async () => {
  tonStore.hasUnreadableRecords = true;
  const reads = bulkReads({ 'fw:keyring': { unrelated: true } });
  const tx = { objectStore: () => reads, error: new Error('Read failed'),
    oncomplete: undefined as (() => void) | undefined, onabort: undefined as (() => void) | undefined };
  vi.spyOn(BaseWebStore.prototype, 'openDatabase').mockResolvedValue({ transaction: () => tx } as unknown as IDBDatabase);
  const failed = expect(tonStore.readAll()).rejects.toThrow('Read failed');
  await vi.waitFor(() => expect(reads.getAll).toHaveBeenCalledOnce());
  tx.onabort!();
  await failed;
  expect(tonStore.hasUnreadableRecords).toBe(true);
  const retry = tonStore.readAll();
  await vi.waitFor(() => expect(reads.getAll).toHaveBeenCalledTimes(2));
  tx.oncomplete!();
  await expect(retry).resolves.toEqual([]);
  expect(tonStore.hasUnreadableRecords).toBe(false);
});
