import { createPinia, setActivePinia } from 'pinia';
import { reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetAllPoolsItems } from '@/stores/pools/types';
import { usePoolsStore } from '@/stores/pools';

const accounts = reactive({
  selectedNetwork: 'all',
  selectedWallet: { address: 'alice' },
  balances: [] as { groupId: string; balances: { name: string; transferable: string }[] }[],
});
const networks = [
  { name: 'sora', rank: 0, favorite: ['bob'] },
  { name: 'other', favorite: ['alice'] },
];
const fetchPools = vi.fn();
vi.mock('@/controllers', () => ({ accountController: { getHidingPoolsBanner: () => false } }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => accounts }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => ({ networks }) }));
vi.mock('@/extension/messaging', () => ({ getPoolsParams: () => fetchPools() }));

function pool(network = 'sora', isMyPool = false): SetAllPoolsItems[number] {
  const asset = (id: string) => ({ id, name: id, icon: id, assetKey: id, reserve: '10', tokenBalance: '1' });
  return { network, tvl: '1', rewardAsset: 'xor', asset1: asset('xor'), asset2: asset('val'), isMyPool };
}

function pendingFetch() {
  let resolve!: (rows: SetAllPoolsItems) => void;
  const result = new Promise<SetAllPoolsItems>(done => { resolve = done; });
  fetchPools.mockReturnValueOnce(result);
  return resolve;
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
  accounts.selectedNetwork = 'all';
  accounts.selectedWallet = { address: 'alice' };
  accounts.balances = [];
  fetchPools.mockReset();
});

afterEach(() => { vi.useRealTimers(); });

describe('pool catalog', () => {
  it('replaces shrinking and empty snapshots without carrying over shares by index', () => {
    const store = usePoolsStore();
    store.updatePoolsParams([{ ...pool('sora', true), yourShare: '50' }, pool('other')]);
    store.updatePoolsParams([pool('other')]);
    expect(store.allPoolsItems).toEqual([{ ...pool('other'), loading: false }]);
    store.updatePoolsParams([]);
    expect(store.allPoolsItems).toEqual([]);
  });

  it.each([
    ['popular', 'sora'], ['favorites', 'other'], ['SORA', 'sora'],
  ])('filters by selected group or network (%s)', (selection, network) => {
    accounts.selectedNetwork = selection;
    const store = usePoolsStore();
    store.updatePoolsParams([pool('sora', true), pool('other')]);
    expect(store.allPoolsItemsMap.map(item => item.network)).toEqual([network]);
  });

  it('uses only the network balance for each side and defaults missing balances to zero', () => {
    const store = usePoolsStore();
    store.updatePoolsParams([pool()]);
    accounts.balances = [
      { groupId: 'xor', balances: [{ name: 'other', transferable: '99' }] },
      { groupId: 'val', balances: [{ name: 'SORA', transferable: '4' }] },
    ];
    expect(store.poolsItems[0].asset1.transferableAmount).toBe('0');
    expect(store.poolsItems[0].asset2.transferableAmount).toBe('4');
    accounts.balances = [];
    expect(store.poolsItems[0].asset2.transferableAmount).toBe('0');
  });

  it('hides the previous wallet’s positions immediately and drops its late response', async () => {
    const store = usePoolsStore();
    store.updatePoolsParams([pool('sora', true)]);
    const finish = pendingFetch();
    const task = store.getPoolsParams();
    await vi.advanceTimersByTimeAsync(0);
    accounts.selectedWallet = { address: 'bob' };
    const visible = store.myPoolsItems.length;
    finish([pool('other', true)]);
    await task;
    expect(visible).toBe(0);
    expect(store.myPoolsItems).toEqual([]);
  });

  it('never lets superseded results replace a newer response', async () => {
    const store = usePoolsStore();
    const finish = pendingFetch();
    const old = store.getPoolsParams();
    await vi.advanceTimersByTimeAsync(0);
    fetchPools.mockResolvedValueOnce([pool('other')]);
    const latest = store.getPoolsParams();
    await vi.advanceTimersByTimeAsync(0);
    await latest;
    finish([pool('sora', true)]);
    await old;
    expect(store.allPoolsItems.map(item => item.network)).toEqual(['other']);
  });

  it('honors a clear even while a request is in flight', async () => {
    const store = usePoolsStore();
    store.updatePoolsParams([pool()]);
    const finish = pendingFetch();
    const task = store.getPoolsParams();
    await vi.advanceTimersByTimeAsync(0);
    store.clearPoolsParams();
    finish([pool('other')]);
    await task;
    expect(store.allPoolsItems).toEqual([]);
  });

  it('skips delayed requests superseded by an explicit snapshot', async () => {
    const store = usePoolsStore();
    fetchPools.mockResolvedValueOnce([]);
    const task = store.getPoolsParams({ delay: 5000 });
    store.updatePoolsParams([pool()]);
    await vi.advanceTimersByTimeAsync(5000);
    await task;
    expect(fetchPools).not.toHaveBeenCalled();
    expect(store.poolsItems).toHaveLength(1);
  });

  it('completes failed refreshes without leaving stale positions or a stuck loader', async () => {
    const store = usePoolsStore();
    store.updatePoolsParams([pool('sora', true)]);
    fetchPools.mockRejectedValueOnce(new Error('offline'));
    await store.getPoolsParams();
    expect(store.allPoolsItems).toEqual([]);
    fetchPools.mockResolvedValueOnce([pool()]);
    await store.getPoolsParams();
    expect(store.poolsItems[0].loading).toBe(false);
  });

  it('drops a catalog response arriving after the deadline', async () => {
    const store = usePoolsStore();
    const finish = pendingFetch();
    const task = store.getPoolsParams();
    await vi.advanceTimersByTimeAsync(30_001);
    finish([pool()]);
    await task;
    expect(store.allPoolsItems).toEqual([]);
  });
});
