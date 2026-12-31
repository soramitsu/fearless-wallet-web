import BaseWebStore from '@extension-base/stores/BaseWeb';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { bulkReads, stubStringKeyRange } from '../helpers/string-key-range';

class TestWebStore extends BaseWebStore<Record<string, unknown>> {}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });

  return { promise, resolve };
}

function readHarness(records: Record<string, unknown> = {}) {
  const reads = bulkReads(records);
  const transaction = {
    objectStore: () => reads,
    error: null as Error | null,
    oncomplete: undefined as (() => void) | undefined,
    onabort: undefined as (() => void) | undefined,
    onerror: undefined as ((event: { target: { error: Error } }) => void) | undefined,
  };
  const database = { transaction: vi.fn(() => transaction) };
  return { reads, transaction, database, db: database as unknown as IDBDatabase };
}

describe('BaseWebStore', () => {
  it('loads persisted account entries by their keys, not cursor array indices', async () => {
    const store = new TestWebStore('fw');
    const account = { address: 'public-account', meta: { name: 'Wallet' } };
    vi.spyOn(store, 'getAllItemsWithKeys').mockResolvedValue([
      { key: 'fw:account:public-account', value: account },
      { key: 'unrelated:key', value: { ignored: true } },
    ]);
    const update = vi.fn();
    await store.allMap(update);
    expect(update).toHaveBeenCalledWith({ 'account:public-account': account });
  });
  it('uses the schema initializer when enumerating a fresh database', async () => {
    const store = new TestWebStore('fw');
    const h = readHarness();
    const open = vi.spyOn(store, 'openDatabase').mockResolvedValue(h.db);
    const pending = store.getAllItemsWithKeys();
    await vi.waitFor(() => expect(h.reads.getAll).toHaveBeenCalledOnce());
    h.transaction.oncomplete!();
    await expect(pending).resolves.toEqual([]);
    expect(open).toHaveBeenCalledOnce();
  });
  it('selects just the namespace in IndexedDB, including empty and high Unicode suffixes', async () => {
    stubStringKeyRange();
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const h = readHarness();
    const store = new TestWebStore('fw:metadata');
    vi.spyOn(store, 'openDatabase').mockResolvedValue(h.db);
    const update = vi.fn();
    const pending = store.allMap(update);
    await Promise.resolve();
    const range = h.reads.getAllKeys.mock.calls[0][0]!;
    expect(h.reads.getAll.mock.calls[0][0]).toBe(range);
    for (const key of ['fw:metadata:', 'fw:metadata::', 'fw:metadata:\u0000', 'fw:metadata:\ufffftail'])
      expect(range.includes(key)).toBe(true);
    for (const key of [42, 'fw:metadata', 'fw:metadata9', 'fw:metadata;', 'fw:metadata;later', 'fw:metadatab:'])
      expect(range.includes(key)).toBe(false);
    const error = new Error('Read aborted');
    h.transaction.error = error;
    h.transaction.onabort!();
    await expect(pending).rejects.toBe(error);
    expect(update).not.toHaveBeenCalled();
  });
  it('reads the full range for raw database reads and stores without a prefix', async () => {
    for (const raw of [true, false]) {
      const h = readHarness({ 'outside:key': 7 });
      const store = new TestWebStore(raw ? 'fw:metadata' : null);
      vi.spyOn(store, 'openDatabase').mockResolvedValue(h.db);
      const update = vi.fn();
      const read = raw ? store.readFromDB('ALL') : store.allMap(update);
      await vi.waitFor(() => expect(h.reads.getAll).toHaveBeenCalledOnce());
      expect(h.reads.getAllKeys.mock.calls[0][0]).toBeUndefined();
      expect(h.reads.getAll.mock.calls[0][0]).toBeUndefined();
      h.transaction.oncomplete!();
      if (raw) await expect(read).resolves.toEqual([{ key: 'outside:key', value: 7 }]);
      else {
        await read;
        expect(update).toHaveBeenCalledWith({ 'outside:key': 7 });
      }
    }
  });

  it.each([512, 513])('reads %i matching records in bounded pages from one transaction', async (count) => {
    stubStringKeyRange();
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const keys = Array.from({ length: count }, (_, i) => String(i).padStart(3, '0'));
    const records = Object.fromEntries(keys.map(key => ['fw:' + key, { id: key }]));
    const h = readHarness({ 'fw9': 0, ...records, 'fw;': 1 });
    const store = new TestWebStore('fw');
    vi.spyOn(store, 'openDatabase').mockResolvedValue(h.db);
    const update = vi.fn();
    const pending = store.allMap(update);
    await vi.waitFor(() => expect(h.reads.getAll).toHaveBeenCalledTimes(3));
    expect(h.reads.getAllKeys.mock.calls).toEqual(h.reads.getAll.mock.calls);
    expect(h.reads.getAll.mock.results.map(page => page.value.result.length)).toEqual([256, 256, count - 512]);
    expect(h.database.transaction).toHaveBeenCalledExactlyOnceWith('fw-wallet', 'readonly');
    expect(update).not.toHaveBeenCalled();
    h.transaction.oncomplete!();
    await pending;
    expect(update).toHaveBeenCalledExactlyOnceWith(Object.fromEntries(keys.map(key => [key, { id: key }])));
  });

  it('rejects a later page failure without publishing the earlier page', async () => {
    stubStringKeyRange();
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const h = readHarness(Object.fromEntries(Array.from({ length: 257 }, (_, i) => [String(i), i])));
    const store = new TestWebStore(null);
    vi.spyOn(store, 'openDatabase').mockResolvedValue(h.db);
    const update = vi.fn();
    const pending = store.allMap(update);
    await vi.waitFor(() => expect(h.reads.getAll).toHaveBeenCalledTimes(2));
    const error = new Error('IndexedDB read failed');
    h.transaction.onerror!({ target: { error } });
    h.transaction.onabort!();
    await expect(pending).rejects.toBe(error);
    expect(update).not.toHaveBeenCalled();
  });

  it('waits for IndexedDB reads before invoking the store callback', async () => {
    const store = new TestWebStore('test');
    const read = deferred<unknown>();
    const update = vi.fn();

    vi.spyOn(store, 'readFromDB').mockReturnValue(read.promise);
    store.get('authUrls', update);

    expect(store.readFromDB).toHaveBeenCalledWith('test:authUrls');
    expect(update).not.toHaveBeenCalled();

    const value = { dapp: { isAllowed: true } };

    read.resolve(value);
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith(value));
  });
});

function writeHarness() {
  const request = { onsuccess: null as (() => void) | null };
  const transaction = {
    error: null as Error | null,
    oncomplete: null as (() => void) | null,
    onerror: null as (() => void) | null,
    onabort: null as (() => void) | null,
    objectStore: vi.fn(() => ({ put: vi.fn(() => request), delete: vi.fn(() => request) })),
  };
  const database = { transaction: vi.fn(() => transaction) } as unknown as IDBDatabase;
  return { transaction, request, database };
}

describe('BaseWebStore durable mutations', () => {
  it.each(['set', 'remove'] as const)('acknowledges %s only after transaction commit', async (method) => {
    const store = new TestWebStore('fw');
    const open = deferred<IDBDatabase>();
    const { database, transaction, request } = writeHarness();
    vi.spyOn(store, 'openDatabase').mockReturnValue(open.promise);
    const update = vi.fn();
    if (method === 'set') store.set('account:fixture', { name: 'Wallet' }, update);
    else store.remove('account:fixture', update);
    const settled = vi.fn();
    const flush = BaseWebStore.flush().then(settled);
    expect(update).not.toHaveBeenCalled();
    open.resolve(database);
    await vi.waitFor(() => expect(database.transaction).toHaveBeenCalled());
    request.onsuccess?.();
    expect(update).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();
    transaction.oncomplete?.();
    await flush;
    expect(update).toHaveBeenCalledOnce();
    expect(settled).toHaveBeenCalledOnce();
  });

  it('serializes mutations across store instances and waits for every commit', async () => {
    const first = new TestWebStore('fw');
    const second = new TestWebStore('other');
    const a = writeHarness();
    const b = writeHarness();
    const openA = vi.spyOn(first, 'openDatabase').mockResolvedValue(a.database);
    const openB = vi.spyOn(second, 'openDatabase').mockResolvedValue(b.database);
    first.set('account:a', { a: 1 });
    second.remove('account:b');
    const settled = vi.fn();
    const flush = BaseWebStore.flush().then(settled);
    await vi.waitFor(() => expect(openA).toHaveBeenCalledOnce());
    expect(openB).not.toHaveBeenCalled();
    a.transaction.oncomplete?.();
    await vi.waitFor(() => expect(b.database.transaction).toHaveBeenCalled());
    expect(settled).not.toHaveBeenCalled();
    b.transaction.oncomplete?.();
    await flush;
    expect(settled).toHaveBeenCalledOnce();
  });

  it('retains an earlier failure until flush and waits for later writes to settle', async () => {
    const store = new TestWebStore('fw');
    const next = writeHarness();
    vi.spyOn(store, 'openDatabase').mockRejectedValueOnce(new Error('database unavailable')).mockResolvedValue(next.database);
    const failedCallback = vi.fn();
    store.set('account:failed', {}, failedCallback);
    store.set('account:next', {});
    const failure = vi.fn();
    const flush = BaseWebStore.flush().catch(failure);
    await vi.waitFor(() => expect(next.database.transaction).toHaveBeenCalled());
    expect(failure).not.toHaveBeenCalled();
    next.transaction.oncomplete?.();
    await flush;
    expect(failure).toHaveBeenCalledWith(expect.objectContaining({ message: 'database unavailable' }));
    expect(failedCallback).not.toHaveBeenCalled();
    await expect(BaseWebStore.flush()).resolves.toBeUndefined();
  });

  it('rejects transaction aborts instead of acknowledging the account change', async () => {
    const store = new TestWebStore('fw');
    const { database, transaction } = writeHarness();
    vi.spyOn(store, 'openDatabase').mockResolvedValue(database);
    const update = vi.fn();
    store.set('account:fixture', {}, update);
    const flush = BaseWebStore.flush();
    const rejected = expect(flush).rejects.toThrow('disk failure');
    await vi.waitFor(() => expect(database.transaction).toHaveBeenCalled());
    transaction.error = new Error('disk failure');
    transaction.onabort?.();
    await rejected;
    expect(update).not.toHaveBeenCalled();
  });

  it('rejects reads when opening IndexedDB fails instead of leaving them pending', async () => {
    const store = new TestWebStore('fw');
    vi.spyOn(store, 'openDatabase').mockRejectedValue(new Error('open failed'));
    await expect(store.getByKey('account:fixture')).rejects.toThrow('open failed');
  });
});

describe('BaseWebStore atomic metadata updates', () => {
  function harness(value: Record<string, unknown> | undefined) {
    const read = { result: value, onsuccess: null as (() => void) | null };
    const put = vi.fn();
    const transaction = {
      error: null as Error | null, oncomplete: null as (() => void) | null,
      onabort: null as (() => void) | null, onerror: null as (() => void) | null,
      objectStore: () => ({ get: () => read, put }), abort: vi.fn(),
    };
    const database = { transaction: vi.fn(() => transaction) } as unknown as IDBDatabase;
    return { database, transaction, read, put };
  }

  it('reads the latest encrypted record after an earlier password write and publishes after commit', async () => {
    const password = new TestWebStore('fw');
    const metadata = new TestWebStore('fw');
    const first = writeHarness();
    const second = harness({ encoded: 'new-password-ciphertext', meta: { name: 'Latest name' }, future: 7 });
    vi.spyOn(password, 'openDatabase').mockResolvedValue(first.database);
    const open = vi.spyOn(metadata, 'openDatabase').mockResolvedValue(second.database);
    password.set('account:a', { encoded: 'new-password-ciphertext' });
    const publish = vi.fn();
    const pending = metadata.updateAndWait('account:a', (current) => current ? {
      ...current, meta: { ...current.meta as object, bitcoinAddress: 'new-public-address' },
    } : undefined, publish);
    await vi.waitFor(() => expect(first.database.transaction).toHaveBeenCalledOnce());
    expect(open).not.toHaveBeenCalled();
    first.transaction.oncomplete?.();
    await vi.waitFor(() => expect(second.database.transaction).toHaveBeenCalledOnce());
    expect(second.database.transaction).toHaveBeenCalledWith('fw-wallet', 'readwrite');
    second.read.onsuccess?.();
    expect(second.put).toHaveBeenCalledWith({ encoded: 'new-password-ciphertext', future: 7,
      meta: { name: 'Latest name', bitcoinAddress: 'new-public-address' } }, 'fw:account:a');
    expect(publish).not.toHaveBeenCalled();
    second.transaction.oncomplete?.();
    await pending;
    await BaseWebStore.flush();
    expect(publish).toHaveBeenCalledOnce();
  });

  it('does not poison the unlock flush or publish optional account fields when a write aborts', async () => {
    const store = new TestWebStore('fw');
    const h = harness({ encoded: 'old-key' });
    vi.spyOn(store, 'openDatabase').mockResolvedValue(h.database);
    const publish = vi.fn();
    const pending = store.updateAndWait('account:a', (current) => current, publish, false);
    const rejected = expect(pending).rejects.toThrow('read-only database');
    await vi.waitFor(() => expect(h.database.transaction).toHaveBeenCalled());
    h.read.onsuccess?.();
    h.transaction.error = new Error('read-only database');
    h.transaction.onabort?.();
    await rejected;
    await expect(BaseWebStore.flush()).resolves.toBeUndefined();
    expect(publish).not.toHaveBeenCalled();
  });

  it('keeps deleted accounts absent and does not publish a skipped mutation', async () => {
    const store = new TestWebStore('fw');
    const h = harness(undefined);
    vi.spyOn(store, 'openDatabase').mockResolvedValue(h.database);
    const publish = vi.fn();
    const pending = store.updateAndWait('account:deleted', (current) => current, publish);
    await vi.waitFor(() => expect(h.database.transaction).toHaveBeenCalled());
    h.read.onsuccess?.();
    h.transaction.oncomplete?.();
    await expect(pending).resolves.toBeUndefined();
    await BaseWebStore.flush();
    expect(h.put).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
});

// The ECDSA record a 2.x or 3.0.x build left under its old key is removed only together with the writes that keep
// it (EcdsaAccountRecords.ts): one transaction, so an abort leaves the old key in place.
describe('BaseWebStore replaceAndWait', () => {
  function harness() {
    const put = vi.fn();
    const remove = vi.fn();
    const transaction = {
      error: null as Error | null, oncomplete: null as (() => void) | null,
      onabort: null as (() => void) | null, onerror: null as (() => void) | null,
      objectStore: vi.fn(() => ({ put, delete: remove })),
    };
    const database = { transaction: vi.fn(() => transaction) } as unknown as IDBDatabase;
    return { database, transaction, put, remove };
  }

  it('stores the entries and removes the keys in one transaction', async () => {
    const store = new TestWebStore('fw');
    const { database, transaction, put, remove } = harness();
    vi.spyOn(store, 'openDatabase').mockResolvedValue(database);
    const settled = vi.fn();
    const pending = store.replaceAndWait(
      { 'account:0xnew': { encoded: 'kept' }, 'archivedAccount:0xold': { records: [] } },
      ['account:0xold'],
      false
    ).then(settled);
    await vi.waitFor(() => expect(database.transaction).toHaveBeenCalledExactlyOnceWith('fw-wallet', 'readwrite'));
    expect(put.mock.calls).toEqual([
      [{ encoded: 'kept' }, 'fw:account:0xnew'],
      [{ records: [] }, 'fw:archivedAccount:0xold'],
    ]);
    expect(remove).toHaveBeenCalledExactlyOnceWith('fw:account:0xold');
    expect(settled).not.toHaveBeenCalled();
    transaction.oncomplete?.();
    await pending;
    expect(settled).toHaveBeenCalledOnce();
  });

  it('rejects when the transaction aborts, without poisoning the next flush', async () => {
    const store = new TestWebStore('fw');
    const { database, transaction } = harness();
    vi.spyOn(store, 'openDatabase').mockResolvedValue(database);
    const pending = store.replaceAndWait({ 'account:0xnew': {} }, ['account:0xold'], false);
    await vi.waitFor(() => expect(database.transaction).toHaveBeenCalled());
    transaction.error = new Error('QuotaExceededError');
    transaction.onabort?.();
    await expect(pending).rejects.toThrow('QuotaExceededError');
    await expect(BaseWebStore.flush()).resolves.toBeUndefined();
  });
});

describe('BaseWebStore recovery snapshot and removal', () => {
  function harness() {
    const reads = new Map<string, { result: unknown; onsuccess?: () => void }>();
    const put = vi.fn();
    const remove = vi.fn();
    const transaction = {
      error: null as Error | null, oncomplete: null as (() => void) | null,
      onabort: null as (() => void) | null, onerror: null as (() => void) | null,
      abort: vi.fn(),
      objectStore: () => ({ put, delete: remove, get: (key: string) => {
        const request = { result: { encrypted: key } };
        reads.set(key, request);
        return request;
      } }),
    };
    const database = { transaction: vi.fn(() => transaction) } as unknown as IDBDatabase;
    return { database, transaction, reads, put, remove };
  }

  it('reads all latest records, archives and removes in one transaction, then publishes after commit', async () => {
    const store = new TestWebStore('fw');
    const h = harness();
    vi.spyOn(store, 'openDatabase').mockResolvedValue(h.database);
    const publish = vi.fn();
    const transform = vi.fn((current) => ({ entries: { recovery: current }, remove: ['primary', 'linked'] }));
    let settled = false;
    const pending = store.mutateRecordsAndWait(['primary', 'linked', 'primary'], transform, publish).then(() => { settled = true; });
    await vi.waitFor(() => expect(h.database.transaction).toHaveBeenCalledExactlyOnceWith('fw-wallet', 'readwrite'));
    h.reads.get('fw:linked')!.onsuccess?.();
    expect(transform).not.toHaveBeenCalled();
    h.reads.get('fw:primary')!.result = { encrypted: 'latest ciphertext', future: true };
    h.reads.get('fw:primary')!.onsuccess?.();
    expect(h.put).toHaveBeenCalledExactlyOnceWith({ primary: { encrypted: 'latest ciphertext', future: true },
      linked: { encrypted: 'fw:linked' } }, 'fw:recovery');
    expect(h.remove.mock.calls).toEqual([['fw:primary'], ['fw:linked']]);
    expect(settled).toBe(false);
    expect(publish).not.toHaveBeenCalled();
    h.transaction.oncomplete?.();
    await pending;
    expect(publish).toHaveBeenCalledOnce();
  });

  it('rejects transaction abort without publication or poisoning later writes', async () => {
    const store = new TestWebStore('fw');
    const h = harness();
    vi.spyOn(store, 'openDatabase').mockResolvedValue(h.database);
    const publish = vi.fn();
    const pending = store.mutateRecordsAndWait(['primary'], (current) => ({ entries: { recovery: current }, remove: ['primary'] }), publish);
    const rejection = expect(pending).rejects.toThrow('QuotaExceededError');
    await vi.waitFor(() => expect(h.reads.size).toBe(1));
    h.reads.get('fw:primary')!.onsuccess?.();
    h.transaction.error = new Error('QuotaExceededError');
    h.transaction.onabort?.();
    await rejection;
    expect(publish).not.toHaveBeenCalled();
    await expect(BaseWebStore.flush()).resolves.toBeUndefined();
  });

  it('aborts before writing when recovery validation rejects', async () => {
    const store = new TestWebStore('fw');
    const h = harness();
    vi.spyOn(store, 'openDatabase').mockResolvedValue(h.database);
    const publish = vi.fn();
    const pending = store.mutateRecordsAndWait(['primary'], () => { throw new Error('Invalid wallet'); }, publish);
    const rejection = expect(pending).rejects.toThrow('Invalid wallet');
    await vi.waitFor(() => expect(h.reads.size).toBe(1));
    h.reads.get('fw:primary')!.onsuccess?.();
    await rejection;
    expect(h.transaction.abort).toHaveBeenCalledOnce();
    expect(h.put).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
});
