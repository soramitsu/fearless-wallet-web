import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import { SORA_NETWORK_NAME } from '@/consts/sora';
import { TON_ID } from '@/consts/currencies';
import { getHistory } from '@/extension/messaging';
import { fetchHistory } from '@/history/fetchingHistory';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';

vi.mock('@/history/fetchingHistory', () => ({ fetchHistory: vi.fn() }));
vi.mock('@/extension/messaging', () => ({ getHistory: vi.fn(), toggleFavoriteNetwork: vi.fn() }));
vi.mock('@/extension/messaging/price', () => ({ getFiats: vi.fn() }));

const name = 'Ethereum';
const eth = '0x' + '1'.repeat(40);
const token = '0x' + '2'.repeat(40);
const wallet = 'original';
const request = { assetId: token, networkName: name };
const transfer = (id: string) => ({ id, address: eth, timestamp: '1712345000', success: true });
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};

describe('history refresh ownership', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    setActivePinia(createPinia());
    const accounts = useAccountsStore();
    accounts.selectedWallet = { ...accounts.selectedWallet, address: wallet, ethereumAddress: eth };
    accounts.balances = [
      { groupId: 'native', balances: [{ name, id: 'native', isUtility: true }] },
      { groupId: 'token', balances: [{ name, id: token }] },
      { groupId: 'xor', balances: [{ name: SORA_NETWORK_NAME, id: 'xor', isUtility: true }] },
    ] as TokenGroup[];
    useNetworksStore().allNetworks = [
      { name, ecosystem: 'ethereum', chainId: '1', externalApi: { history: { type: 'blockscout', url: 'example' } } },
      { name: SORA_NETWORK_NAME, ecosystem: 'substrate', chainId: 'sora', externalApi: { history: { type: 'soraSubquery', url: 'example' } },
        assets: [{ id: 'xor', isUtility: true }, { id: 'val', symbol: 'val' }] },
    ] as unknown as NetworkJson[];
  });

  it('keeps concurrent assets and wallets independent', async () => {
    const store = useNetworksStore();
    const accounts = useAccountsStore();
    const first = deferred<ReturnType<typeof transfer>[]>();
    vi.mocked(fetchHistory).mockReturnValueOnce(first.promise).mockResolvedValueOnce([transfer('native')])
      .mockResolvedValueOnce([transfer('other-wallet')]);
    const original = store.fetchHistory(request);
    await store.fetchHistory({ ...request, assetId: 'native' });
    accounts.selectedWallet = { ...accounts.selectedWallet, address: 'another', ethereumAddress: '0x' + '3'.repeat(40) };
    await store.fetchHistory(request);
    first.resolve([transfer('first')]);
    await original;
    expect(store.getHistory(token, name).nodes[0].id).toBe('other-wallet');
    expect(store.history[token][wallet].ethereum.nodes[0].id).toBe('first');
    expect(store.history.native[wallet].ethereum.nodes[0].id).toBe('native');
  });

  it('prioritizes a registry id over an earlier on-chain alias and does not send another token to the explorer', async () => {
    useAccountsStore().balances.unshift({
      groupId: 'other', balances: [{ name, id: '0x' + '4'.repeat(40), currencyId: token }],
    } as TokenGroup);
    await useNetworksStore().fetchHistory(request);
    expect(vi.mocked(fetchHistory).mock.calls[0][4]).toBe(token);
  });

  it('handles a network removed before a deferred load', async () => {
    await expect(useNetworksStore().fetchHistory({ ...request, networkName: 'retired' })).resolves.toBeUndefined();
    expect(fetchHistory).not.toHaveBeenCalled();
  });

  it('publishes a successful empty SORA page and keeps the cache on lookup failure', async () => {
    const store = useNetworksStore();
    const networkName = SORA_NETWORK_NAME;
    const read = () => store.fetchHistory({ networkName, assetId: 'val' });
    vi.mocked(fetchHistory).mockResolvedValueOnce([
      { ...transfer('reward'), method: 'rewarded', execution: { success: true } },
    ] as never).mockResolvedValueOnce(undefined).mockResolvedValueOnce([]);
    await read();
    await read();
    expect(store.getHistory('val', networkName).nodes[0].id).toBe('reward');
    await read();
    expect(store.getHistory('val', networkName).nodes).toEqual([]);
  });

  it('replaces both subquery cursors when the entire page is refreshed', () => {
    const store = useNetworksStore();
    for (const page of ['old', 'new']) {
      store.setHistory({
        assetId: token, walletAddress: wallet, networkName: 'ethereum', serviceType: 'subquery',
        history: { nodes: [transfer(page)], timestamp: 1, pageInfo: { startCursor: page + '-first', endCursor: page + '-last' } },
      });
    }
    expect(store.getHistory(token, name).pageInfo).toEqual({ startCursor: 'new-first', endCursor: 'new-last' });
  });

  it('does not reuse a page under a different chain with the same network name', async () => {
    const store = useNetworksStore();
    vi.mocked(fetchHistory).mockResolvedValueOnce([transfer('old-chain')]);
    await store.fetchHistory(request);
    expect(store.getHistory(token, name).nodes).toHaveLength(1);
    store.allNetworks[0].chainId = 'another-chain';
    expect(store.getHistory(token, name)).toBeUndefined();
  });

  it('replaces the previous SORA page for assets missing from the next successful response', async () => {
    const store = useNetworksStore();
    const networkName = SORA_NETWORK_NAME;
    const read = (assetId: string) => store.fetchHistory({ networkName, assetId });
    vi.mocked(fetchHistory)
      .mockResolvedValueOnce([{ ...transfer('reward'), method: 'rewarded', execution: { success: true } }] as never)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([{ ...transfer('new'), method: 'transfer', execution: { success: true } }] as never);
    await read('val');
    await read('xor');
    expect(store.getHistory('val', networkName).nodes[0].id).toBe('reward');
    await read('xor');
    expect(store.getHistory('xor', networkName).nodes[0].id).toBe('new');
    expect(store.getHistory('val', networkName).nodes).toEqual([]);
  });

  it('distinguishes empty TON jetton pages and provider outages, scoped to one wallet', async () => {
    const store = useNetworksStore();
    const accounts = useAccountsStore();
    const networkName = 'TON Mainnet';
    const read = (assetId: string) => store.fetchHistory({ networkName, assetId });
    const events = { [TON_ID]: [], jetton: [{ eventId: 'paid', timestamp: 1710000000 }] };
    vi.mocked(getHistory).mockResolvedValueOnce(events as never).mockResolvedValueOnce(events as never)
      .mockResolvedValueOnce({}).mockResolvedValueOnce({ [TON_ID]: [] }).mockResolvedValueOnce({ [TON_ID]: [] });
    await read('jetton');
    accounts.selectedWallet.address = 'bob';
    await read('jetton');
    await read('jetton');
    expect(store.getHistory('jetton', networkName).nodes).toHaveLength(1);
    await read(TON_ID);
    expect(store.getHistory('jetton', networkName).nodes).toEqual([]);
    await read('new-jetton');
    expect(store.getHistory('new-jetton', networkName)?.nodes).toEqual([]);
    accounts.selectedWallet.address = wallet;
    expect(store.getHistory('jetton', networkName).nodes).toHaveLength(1);
  });

  it('keeps the previous TON account page if one token bucket is malformed', async () => {
    const store = useNetworksStore();
    const networkName = 'TON Mainnet';
    const read = () => store.fetchHistory({ networkName, assetId: TON_ID });
    vi.mocked(getHistory)
      .mockResolvedValueOnce({ [TON_ID]: [{ eventId: 'first', timestamp: 1710000000 }] } as never)
      .mockResolvedValueOnce({ [TON_ID]: [], jetton: null } as never)
      .mockResolvedValueOnce({ [TON_ID]: [], jetton: [{ timestamp: 'bad' }] } as never);
    await read();
    const page = store.getHistory(TON_ID, networkName);
    expect(await read()).toBe(false);
    expect(store.getHistory(TON_ID, networkName)).toBe(page);
    expect(await read()).toBe(false);
    expect(store.getHistory(TON_ID, networkName)).toBe(page);
  });

  it('restores cached TON events into a reopened popup without marking the page fresh', async () => {
    const store = useNetworksStore();
    const networkName = 'TON Mainnet';
    const read = () => store.fetchHistory({ networkName, assetId: 'jetton' });
    const events = { [TON_ID]: [], jetton: [{ eventId: 'paid', timestamp: 1710000000 }] };
    vi.mocked(getHistory)
      .mockResolvedValueOnce({ events, stale: true, fetchedAt: 1710000000123 } as never)
      .mockResolvedValueOnce({ events: { [TON_ID]: [] }, stale: false, fetchedAt: 1710000090123 } as never);
    expect(await read()).toBe(false);
    expect(getHistory).toHaveBeenCalledWith(wallet, networkName, true);
    expect(store.getHistory('jetton', networkName)).toMatchObject({
      stale: true, timestamp: 1710000000123, nodes: [{ eventId: 'paid' }],
    });
    await read();
    expect(store.getHistory('jetton', networkName)).toMatchObject({ timestamp: 1710000090123, nodes: [] });
    expect(store.getHistory('jetton', networkName).stale).not.toBe(true);
  });

  it('does not erase newer local rows when an older worker cache omits a token', async () => {
    const store = useNetworksStore();
    const networkName = 'TON Mainnet';
    const read = () => store.fetchHistory({ networkName, assetId: 'jetton' });
    const events = { [TON_ID]: [], jetton: [{ eventId: 'recent', timestamp: 1710000000 }] };
    vi.mocked(getHistory)
      .mockResolvedValueOnce({ events, stale: false, fetchedAt: 1710000100000 } as never)
      .mockResolvedValueOnce({ events: { [TON_ID]: [] }, stale: true, fetchedAt: 1710000000000 } as never);
    await read();
    expect(await read()).toBe(false);
    expect(store.getHistory('jetton', networkName)).toMatchObject({
      timestamp: 1710000100000, nodes: [{ eventId: 'recent' }],
    });
  });

  it.each(['offline', { events: { [TON_ID]: [] }, fetchedAt: 1e30, stale: false }])(
    'rejects a malformed worker reply without suppressing the next refresh (%s)', async (reply) => {
      const store = useNetworksStore();
      const networkName = 'TON Mainnet';
      vi.mocked(getHistory).mockResolvedValueOnce(reply as never);
      expect(await store.fetchHistory({ networkName, assetId: TON_ID })).toBe(false);
      expect(store.getHistory(TON_ID, networkName)).toBeUndefined();
    }
  );

  it('reports a failed refresh while preserving a previously empty cache', async () => {
    const store = useNetworksStore();
    vi.mocked(fetchHistory).mockResolvedValueOnce([]).mockResolvedValueOnce(undefined);
    await store.fetchHistory(request);
    const cached = store.getHistory(token, name);
    expect(await store.fetchHistory(request)).toBe(false);
    expect(store.getHistory(token, name)).toBe(cached);
  });

  it('orders TON replies across assets because each reply covers the whole account', async () => {
    const store = useNetworksStore();
    const networkName = 'TON Mainnet';
    const older = deferred<Record<string, never[]>>();
    vi.mocked(getHistory).mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce({ [TON_ID]: [{ eventId: 'latest', timestamp: 1710000000 }] } as never);
    const first = store.fetchHistory({ assetId: 'jetton', networkName });
    await store.fetchHistory({ assetId: TON_ID, networkName });
    older.resolve({ [TON_ID]: [] });
    await first;
    expect(store.getHistory(TON_ID, networkName).nodes).toMatchObject([{ eventId: 'latest' }]);
  });
});
