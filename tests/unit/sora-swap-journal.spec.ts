import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SoraSwapJournal, type SoraSwapRecord, SwapStorageError, swapReceiptGenesis } from '@extension-base/stores/SoraSwapJournal';

const environment = vi.hoisted(() => ({ IS_PRODUCTION: false, IS_TEST_ONLY: false }));
vi.mock('@/consts/global', () => environment);
const store = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('@extension-base/stores/Storage', () => ({ storage: store }));

const genesis = 'aa'.repeat(32);
const hash = 'bf'.repeat(32);
const block = { toHex: () => '0x' + 'ca'.repeat(32) };
const number = (value: number) => ({ toNumber: () => value });
const tx = {
  hash: { toHex: () => '0x' + hash }, nonce: number(4), isSigned: true, signedBytes: 'never persist',
  era: { isMortalEra: true, asMortalEra: { period: number(64) } },
};
const key = JSON.stringify([genesis, 'alice']);

const selected = () => undefined;
const blockAt = (height: number) => ({ toHex: () => '0x' + height.toString(16).padStart(64, '0') });
const success = 'ExtrinsicSuccess';
const failure = 'ExtrinsicFailed';
const eventAt = (index: number, method: string) => ({
  phase: { isApplyExtrinsic: true, asApplyExtrinsic: number(index) }, event: { section: 'system', method },
});

function network(height = 20, nonce = 4, included = 27) {
  const header = (n: number) => ({ hash: blockAt(n), number: number(n) });
  const events = vi.fn(async () => [eventAt(0, failure), eventAt(1, success)]);
  const decode = (hex: ReturnType<typeof blockAt>) => Number(hex.toHex());
  const chain = {
    getHeader: vi.fn(async () => header(height)),
    getFinalizedHead: vi.fn(async () => blockAt(height)),
    getBlockHash: vi.fn(async (n: number) => blockAt(n)),
    getBlock: vi.fn(async (id: ReturnType<typeof blockAt>) => ({
      block: { header: header(decode(id)), extrinsics: [{ hash: block }, { hash: tx.hash }] },
    })),
  };
  return {
    isConnected: true, genesisHash: { toHex: () => '0x' + genesis },
    rpc: { chain }, events,
    at: vi.fn(async (id: ReturnType<typeof blockAt>) => ({
      query: { system: { account: async () => ({ nonce: number(decode(id) < included ? 4 : nonce) }), events } },
    })),
    query: { system: { account: vi.fn() } },
  };
}

describe('SORA swap restart journal', () => {
  let data: Record<string, unknown>;
  beforeEach(() => {
    data = {};
    environment.IS_PRODUCTION = false;
    environment.IS_TEST_ONLY = false;
    store.get.mockReset().mockImplementation(async () => structuredClone(data));
    store.set.mockReset().mockImplementation(async value => { data = structuredClone(value); });
    vi.stubGlobal('navigator', { locks: { request: (_key: string, run: () => void) => run() } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  // Return a different, individually valid record with the same transaction
  // hash. Clone first so the journal's expected value stays independent.
  function changeNextWrite(change: Partial<SoraSwapRecord>) {
    store.set.mockImplementationOnce(async value => {
      data = structuredClone(value);
      const records = data.pendingSoraSwaps as Record<string, SoraSwapRecord>;
      records[key] = { ...records[key], ...change };
    });
  }

  const differentAttempt = [
    { field: 'nonce', change: { nonce: 5 } },
    { field: 'expiry', change: { expiresAt: 85 } },
  ];

  it.each(differentAttempt)('rejects a status readback with a different $field', async ({ change }) => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    changeNextWrite(change);
    await expect(journal.status(network(40, 5), hash, selected)).rejects.toThrow(SwapStorageError);
    expect(await journal.stored()).toEqual({ hash, nonce: 4, expiresAt: 84, status: 'succeeded', block: 27, ...change });
  });

  it.each([
    ...differentAttempt,
    { field: 'review', change: { status: 'review' as const } },
    { field: 'inclusion', change: { status: 'included' as const, block: 27 } },
  ])('refuses an initial readback with an unexpected $field', async ({ change }) => {
    const journal = new SoraSwapJournal('alice', genesis);
    changeNextWrite(change);
    await expect(journal.remember(network(), tx)).rejects.toThrow(SwapStorageError);
    expect(await journal.finalize(hash, 'succeeded')).toBe(false);
    await journal.discardRejected();
    expect(await journal.stored()).toEqual({ hash, nonce: 4, expiresAt: 84, ...change });
    expect(store.set).toHaveBeenCalledOnce();
  });

  it.each([
    ...differentAttempt,
    { field: 'block', change: { block: 27 } },
  ])('withholds direct finalization on a changed $field in readback', async ({ change }) => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    changeNextWrite(change);
    expect(await journal.finalize(hash, 'succeeded')).toBe(false);
    expect(await journal.stored()).toEqual({ hash, nonce: 4, expiresAt: 84, status: 'succeeded', ...change });
  });

  it.each(differentAttempt)('does not finalize a replacement with the same hash and different $field', async ({ change }) => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    const replacement = { hash, nonce: 4, expiresAt: 84, ...change };
    data = { pendingSoraSwaps: { [key]: replacement } };
    expect(await journal.finalize(hash, 'failed')).toBe(false);
    expect(store.set).toHaveBeenCalledOnce();
    expect(await journal.stored()).toEqual(replacement);
  });

  it.each(differentAttempt)('does not discard a replacement with the same hash and different $field', async ({ change }) => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    const replacement = { hash, nonce: 4, expiresAt: 84, ...change };
    data = { pendingSoraSwaps: { [key]: replacement } };
    await journal.discardRejected();
    expect(store.set).toHaveBeenCalledOnce();
    expect(await journal.stored()).toEqual(replacement);
  });

  it('rejects an unconfirmed deletion after a rejected submission', async () => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    store.set.mockResolvedValueOnce(undefined);
    await expect(journal.discardRejected()).rejects.toThrow(SwapStorageError);
    expect(await journal.previous()).toEqual({ hash, previousSwap: 'pending' });
  });

  it('uses the pinned mainnet only for missing production recovery configuration', () => {
    expect(swapReceiptGenesis(undefined)).toBeUndefined();
    environment.IS_PRODUCTION = true;
    expect(swapReceiptGenesis(undefined)).toBe('7e4e32d0feafd4f9c9414b0be86373f9a1efa904809b683453a9af6856d38ad5');
    expect(swapReceiptGenesis('0x' + genesis)).toBe(genesis);
    expect(swapReceiptGenesis('bad')).toBeUndefined();
    environment.IS_TEST_ONLY = true;
    expect(swapReceiptGenesis(undefined)).toBeUndefined();
  });

  it('keeps an unresolved hash across restart, isolated by account and network', async () => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    expect(data).toEqual({ pendingSoraSwaps: { [key]: { hash, nonce: 4, expiresAt: 84 } } });
    const restored = new SoraSwapJournal('alice', genesis);
    expect(await restored.previous()).toEqual({ hash, previousSwap: 'pending' });
    await expect(restored.remember(network(), tx)).rejects.toThrow(SwapStorageError);
    expect(await new SoraSwapJournal('bob', genesis).previous()).toBeUndefined();
    expect(await new SoraSwapJournal('alice', 'cc'.repeat(32)).previous()).toBeUndefined();
  });

  it.each([[40, 5], [84, 4]])('keeps an inconclusive result until explicit acknowledgment at height %i', async (height, nonce) => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    const api = network(height, nonce);
    api.rpc.chain.getBlock.mockImplementationOnce(async () => ({
      block: { header: { hash: blockAt(27), number: number(27) }, extrinsics: [{ hash: block }] },
    }));
    expect(await journal.status(api, hash, selected)).toBe('review');
    expect(api.events).not.toHaveBeenCalled();
    expect(api.query.system.account).not.toHaveBeenCalled();
    const reopened = new SoraSwapJournal('alice', genesis);
    expect(await reopened.previous()).toEqual({ hash, previousSwap: 'review' });
    await expect(reopened.remember(network(), tx)).rejects.toThrow(SwapStorageError);
    expect(await reopened.status(undefined, hash, selected, 'failed')).toBe('changed');
    expect(await reopened.status(undefined, hash, selected, 'review')).toBe('cleared');
    expect(await journal.previous()).toBeUndefined();
  });

  it.each([[success, 'succeeded'], [failure, 'failed']])('locates the exact %s after expiry and persists it offline', async (method, result) => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    const api = network(999, 19);
    api.events.mockResolvedValue([eventAt(0, success), eventAt(1, method)]);
    expect(await journal.status(api, hash, selected)).toBe(result);
    expect(api.rpc.chain.getBlock).toHaveBeenCalledOnce();
    expect(api.rpc.chain.getBlock.mock.calls[0][0].toHex()).toBe(blockAt(27).toHex());
    expect(api.at.mock.calls.at(-1)?.[0].toHex()).toBe(blockAt(27).toHex());
    const reopened = new SoraSwapJournal('alice', genesis);
    expect(await reopened.stored()).toEqual({ hash, block: 27, nonce: 4, expiresAt: 84, status: result });
    expect(await reopened.status(undefined, hash, selected, result as 'succeeded' | 'failed')).toBe('cleared');
    expect(await reopened.storedHash()).toBeUndefined();
  });

  it.each([
    { events: [eventAt(0, success)] },
    { events: [eventAt(1, success), eventAt(1, success)] },
    { events: [eventAt(1, success), eventAt(1, failure)] },
    { events: [] },
  ])('keeps inclusion without an unambiguous event, then rechecks the saved block', async ({ events }) => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    const api = network(40, 5);
    api.events.mockResolvedValueOnce(events);
    expect(await journal.status(api, hash, selected)).toBe('included');
    const refreshed = network(100, 0);
    refreshed.events.mockRejectedValueOnce(new Error('pruned'));
    expect(await journal.status(refreshed, hash, selected)).toBe('included');
    expect(await journal.status(refreshed, hash, selected)).toBe('succeeded');
    expect(await journal.status(undefined, hash, selected, 'included')).toBe('changed');
    expect((await journal.stored())?.status).toBe('succeeded');
  });

  it('keeps the guard on wrong genesis, wrong header, unavailable node, invalid nonce, or lost storage', async () => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    const api = network(120, 7);
    api.rpc.chain.getHeader.mockResolvedValueOnce({ number: number(120), hash: { toHex: () => '0x' + genesis } });
    for (const invalid of [api, { ...api, genesisHash: block }, network(121, NaN), undefined]) {
      await expect(journal.status(invalid, hash, selected)).rejects.toThrow();
    }
    store.set.mockRejectedValueOnce(new Error('full'));
    await expect(journal.status(api, hash, selected)).rejects.toThrow('full');
    expect(await journal.previous()).toEqual({ hash, previousSwap: 'pending' });
  });

  it('rejects a changed canonical block, a duplicate match or a substituted body', async () => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    const api = network(40, 5);
    const chain = api.rpc.chain;
    for (const [height, body] of [[26, [tx]], [27, [tx, tx]]] as const) {
      chain.getBlock.mockResolvedValueOnce({ block: {
        header: { number: number(height), hash: blockAt(height) }, extrinsics: [...body],
      } });
      await expect(journal.status(api, hash, selected)).rejects.toThrow();
    }
    api.events.mockImplementationOnce(async () => {
      chain.getBlockHash.mockResolvedValueOnce(blockAt(26));
      return [eventAt(1, success)];
    });
    await expect(journal.status(api, hash, selected)).rejects.toThrow();
    expect(await journal.previous()).toMatchObject({ previousSwap: 'pending' });
  });

  it('never overwrites a newer attempt when a check or settlement arrives late', async () => {
    const first = new SoraSwapJournal('alice', genesis);
    await first.remember(network(), tx);
    const next = new SoraSwapJournal('alice', genesis);
    const api = network(40, 5);
    api.events.mockImplementationOnce(async () => {
      await first.discardRejected();
      await next.remember(network(), { ...tx, hash: block });
      return [eventAt(1, success)];
    });
    expect(await first.status(api, hash, selected)).toBe('changed');
    await first.discardRejected();
    expect(await next.previous()).toMatchObject({ hash: 'ca'.repeat(32), previousSwap: 'pending' });
    await next.discardRejected();
    expect(await next.previous()).toBeUndefined();
  });

  it('never persists evidence after the account, provider or reset context changes', async () => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    const api = network(40, 5);
    let current = true;
    api.events.mockImplementationOnce(async () => {
      current = false;
      return [eventAt(1, success)];
    });
    await expect(journal.status(api, hash, () => { if (!current) throw new Error('changed'); })).rejects.toThrow('changed');
    expect(await journal.stored()).not.toHaveProperty('status');
    expect(await journal.status(api, hash, selected, 'review')).toBe('changed');
  });

  it('verifies that the review notice and its acknowledgment were actually saved', async () => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    const api = network(40, 5);
    store.set.mockResolvedValueOnce(undefined);
    await expect(journal.status(api, hash, selected)).rejects.toThrow(SwapStorageError);
    expect(await journal.status(api, hash, selected)).toBe('succeeded');
    store.set.mockResolvedValueOnce(undefined);
    await expect(journal.status(undefined, hash, selected, 'succeeded')).rejects.toThrow(SwapStorageError);
    expect(await journal.storedHash()).toBe(hash);
  });

  it('refuses unreadable records and unacknowledged writes', async () => {
    const journal = new SoraSwapJournal('alice', genesis);
    store.get.mockResolvedValueOnce({ pendingSoraSwaps: { [key]: { hash } } });
    await expect(journal.previous()).rejects.toThrow(SwapStorageError);
    store.set.mockResolvedValueOnce(undefined);
    await expect(journal.remember(network(), tx)).rejects.toThrow(SwapStorageError);
    await expect(journal.remember(network(), { ...tx, isSigned: false })).rejects.toThrow(SwapStorageError);
  });

  it.each(['succeeded', 'failed'] as const)('keeps a direct finalized %s until visible acknowledgment', async status => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    expect(await journal.finalize('dd'.repeat(32), status)).toBe(false);
    expect(await journal.finalize(hash, status)).toBe(true);
    expect(await journal.finalize(hash, 'failed')).toBe(false);
    await journal.discardRejected();
    const restored = new SoraSwapJournal('alice', genesis);
    expect(await restored.stored()).toEqual({ hash, nonce: 4, expiresAt: 84, status });
    expect(await restored.status(undefined, hash, selected)).toBe(status);
    expect(await restored.status(undefined, hash, selected, status)).toBe('cleared');
    expect(await journal.finalize(hash, status)).toBe(false);
  });

  it('does not issue an acknowledgment for a failed write of a finalized result', async () => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    store.set.mockResolvedValueOnce(undefined);
    expect(await journal.finalize(hash, 'failed')).toBe(false);
    expect(await journal.previous()).toEqual({ hash, previousSwap: 'pending' });
  });

  it.each([false, true])('falls back to history review for slow block reads, previously included %s', async included => {
    vi.useFakeTimers();
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    const api = network(40, 5);
    if (included) {
      api.events.mockResolvedValueOnce([]);
      expect(await journal.status(api, hash, selected)).toBe('included');
    }
    const body = await api.rpc.chain.getBlock(blockAt(27));
    let release!: (value: typeof body) => void;
    api.rpc.chain.getBlock.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const pending = journal.status(api, hash, selected);
    await vi.advanceTimersByTimeAsync(10_001);
    const expected = included ? 'included' : 'review';
    expect(await pending).toBe(expected);
    expect(api.rpc.chain.getBlockHash).toHaveBeenLastCalledWith(40);
    expect(await journal.status(undefined, hash, selected, expected)).toBe('cleared');
    release(body);
    await vi.advanceTimersByTimeAsync(1);
    expect(await journal.stored()).toBeUndefined();
    expect(api.events).toHaveBeenCalledTimes(included ? 1 : 0);
  });

  it('keeps the guard if a slow historical read is followed by a changed finalized head', async () => {
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    const api = network(40, 5);
    api.rpc.chain.getBlock.mockImplementationOnce(async () => {
      api.rpc.chain.getBlockHash.mockResolvedValueOnce(blockAt(39));
      throw new Error('pruned');
    });
    await expect(journal.status(api, hash, selected)).rejects.toThrow(SwapStorageError);
    expect(await journal.previous()).toEqual({ hash, previousSwap: 'pending' });
  });

  it('fails closed if the finalized head does not arrive', async () => {
    vi.useFakeTimers();
    const journal = new SoraSwapJournal('alice', genesis);
    await journal.remember(network(), tx);
    const api = network(40, 5);
    let release!: (id: ReturnType<typeof blockAt>) => void;
    api.rpc.chain.getFinalizedHead.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const check = expect(journal.status(api, hash, selected)).rejects.toThrow(SwapStorageError);
    await vi.advanceTimersByTimeAsync(15_001);
    await check;
    release(blockAt(40));
    await vi.advanceTimersByTimeAsync(1);
    expect(store.set).toHaveBeenCalledOnce();
    expect(await journal.previous()).toEqual({ hash, previousSwap: 'pending' });
  });
});
