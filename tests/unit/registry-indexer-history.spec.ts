import axios, { AxiosError } from 'axios';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NetworkJson } from '@extension-base/types';
import type { TokenGroup } from '@extension-base/background/types/types';
import BaseApi from '@/util/BaseApi';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import { fetchHistory } from '@/history/fetchingHistory';

vi.mock('@/extension/messaging', () => ({}));
vi.mock('@/extension/messaging/price', () => ({}));

afterEach(() => vi.restoreAllMocks());

describe('registry history providers', () => {
  const url = 'https://indexer.example/graphql';
  const chainId = 'ab'.repeat(32);

  it('reads the SubQuery page inside the GraphQL data envelope', async () => {
    const page = { nodes: [{ id: 'transfer' }], pageInfo: { endCursor: null, startCursor: null } };
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { data: { historyElements: page } } });
    expect(await fetchHistory(url, 'account', 'subquery', 'Astar', 'ASTR', true)).toEqual(page);
  });

  it('retries a timed-out SubQuery request once', async () => {
    vi.useFakeTimers();
    try {
      const page = { nodes: [], pageInfo: { startCursor: null, endCursor: null } };
      const post = vi.spyOn(axios, 'post')
        .mockRejectedValueOnce(new AxiosError('timed out', 'ETIMEDOUT'))
        .mockResolvedValueOnce({ data: { data: { historyElements: page } } });
      const pending = fetchHistory(url, 'account', 'subquery', 'Astar', 'ASTR', true);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await pending).toEqual(page);
      expect(post).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves cached history on a GraphQL error', async () => {
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { errors: [{ message: 'Unavailable' }], data: null } });
    expect(await fetchHistory(url, 'account', 'subquery', 'Astar', 'ASTR', true)).toBeUndefined();
  });

  it('accepts SORA activity only for this account from a recent index of the expected genesis', async () => {
    const health = { genesisHash: '0x' + chainId, workerReady: true, latestIndexedAt: Date.now() / 1000 };
    const rows = [{ id: 'tx', timestamp: 1700000000, address: 'account', execution: { success: false } }];
    const response = { data: { data: { _health: health, historyElements: { nodes: rows } } } };
    vi.spyOn(axios, 'post').mockResolvedValue(response);
    const read = () => fetchHistory(url, 'account', 'soraSubquery', 'SORA Mainnet', 'XOR', true, undefined, chainId);
    expect(await read()).toEqual(rows);
    rows[0].address = 'other';
    expect(await read()).toBeUndefined();
    rows[0].address = 'account';
    health.latestIndexedAt -= 7200;
    expect(await read()).toBeUndefined();
    health.latestIndexedAt = Date.now() / 1000;
    health.workerReady = false;
    expect(await read()).toBeUndefined();
    health.workerReady = true;
    health.genesisHash = '0x00';
    expect(await read()).toBeUndefined();
  });

  it.each([
    ['Atleta Olympia', '2340', 'blockscout'],
    ['Viction', '88', 'vicscan'],
  ] as const)('queries the EVM address and selected asset on %s', async (name, chainId, type) => {
    setActivePinia(createPinia());
    const store = useNetworksStore();
    const accounts = useAccountsStore();
    const api = 'https://explorer.example/api/v2/';
    const token = '0x' + '1'.repeat(40);
    const owner = '0x' + '2'.repeat(40);
    const other = '0x' + '3'.repeat(40);
    const substrate = '5GrwvaEF5zXb26Fz9rcQpDWSfNNbLDcb1RpsN4Hbh6q7G1j';
    store.allNetworks = [{
      name, chainId, ecosystem: 'ethereum', assets: [],
      externalApi: { history: { type, url: api } },
    }] as unknown as NetworkJson[];
    accounts.selectedWallet = { ...accounts.selectedWallet, address: substrate, ethereumAddress: owner };
    accounts.balances = [
      { groupId: 'native', balances: [{ name, id: 'native', isUtility: true }] },
      { groupId: 'tokens', balances: [{ name, id: other }, { name, id: token }] },
    ] as TokenGroup[];
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: { items: [], data: [] } });

    await store.fetchHistory({ networkName: name, assetId: token, address: substrate });
    expect(get).not.toHaveBeenCalled();
    await store.fetchHistory({ networkName: name, assetId: token });
    if (type === 'blockscout') {
      expect(get).toHaveBeenCalledWith(api + 'addresses/' + owner + '/token-transfers',
        expect.objectContaining({ params: { type: 'ERC-20', token } }));
    } else {
      expect(get).not.toHaveBeenCalled();
      await store.fetchHistory({ networkName: name, assetId: 'native' });
      expect(get).toHaveBeenCalledWith(api + 'transaction/list',
        expect.objectContaining({ params: expect.objectContaining({ account: owner }) }));
    }
  });

  it('does not treat GraphQL errors or another account as a successful SORA page', async () => {
    const post = vi.spyOn(axios, 'post');
    const read = () => fetchHistory(url, 'account', 'sora', 'SORA Mainnet', 'XOR', true);
    post.mockResolvedValueOnce({ data: { errors: [{ message: 'offline' }], data: { historyElements: [] } } });
    expect(await read()).toBeUndefined();
    const row = { id: 'tx', timestamp: 1700000000, address: 'other', execution: { success: true } };
    post.mockResolvedValueOnce({ data: { data: { historyElements: [row] } } });
    expect(await read()).toBeUndefined();
    post.mockResolvedValueOnce({ data: { data: { historyElements: [] } } });
    expect(await read()).toEqual([]);
  });

  it.each(['bad', '', '1e80'])('rejects a SORA timestamp that cannot be displayed (%s)', async (timestamp) => {
    const row = { address: 'account', id: 'tx', execution: { success: true }, timestamp };
    vi.spyOn(axios, 'post').mockResolvedValueOnce({ data: { data: { historyElements: [row] } } });
    expect(await fetchHistory(url, 'account', 'sora', 'SORA Mainnet', 'XOR', true)).toBeUndefined();
  });

  it('loads SORA history from its catalog URL and stores activity by asset on the selected chain', async () => {
    setActivePinia(createPinia());
    const store = useNetworksStore();
    const name = 'SORA Mainnet';
    const assets = [
      { id: 'native', symbol: 'xor', isUtility: true },
      { id: 'validator', symbol: 'val' },
      { id: 'token', symbol: 'pswap', currencyId: 'pswap-on-chain' },
    ];
    store.allNetworks = [{
      name, chainId, ecosystem: 'substrate', assets,
      externalApi: { history: { type: 'soraSubquery', url }, staking: { type: 'sora', url: 'https://staking.example' } },
    }] as unknown as NetworkJson[];
    useAccountsStore().balances = [{ groupId: 'native', balances: [{ name, id: 'native', isUtility: true }] }] as TokenGroup[];
    vi.spyOn(BaseApi, 'formatAddress').mockReturnValue('account');
    const row = { id: 'reward', timestamp: 1710000000, address: 'account', execution: { success: true } };
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { data: {
      _health: { genesisHash: '0x' + chainId, workerReady: true, latestIndexedAt: Date.now() / 1000 },
      historyElements: { nodes: [
        { ...row, method: 'rewarded' },
        { ...row, id: 'unlisted', method: 'transfer', data: { assetId: 'unlisted-on-chain' } },
        { ...row, id: 'transfer', method: 'transfer', data: { assetId: 'pswap-on-chain' }, execution: { success: false } },
      ] },
    } } });
    await store.fetchHistory({ networkName: name, address: 'account', assetId: 'native' });
    expect(post).toHaveBeenCalledWith(url, expect.objectContaining({ variables: { address: 'account' } }), expect.anything());
    await store.fetchHistory({ networkName: name, address: 'account', assetId: 'pswap-on-chain' });
    expect(store.getHistory('pswap-on-chain', name, 'account').nodes[0]?.id).toBe('transfer');
    expect(store.getHistory('native', name, 'account').nodes).toEqual([]);
    expect(store.getHistory('unlisted-on-chain', name, 'account').nodes[0]?.id).toBe('unlisted');
    expect(store.history.validator.account['sora mainnet'].nodes[0]).toMatchObject({ id: 'reward', success: true });
    expect(store.history.token.account['sora mainnet'].nodes[0]).toMatchObject({
      id: 'transfer', timestamp: '1710000000', success: false,
    });
  });
});
