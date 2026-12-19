import axios from 'axios';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkJson } from '@extension-base/types';
import type { SelectedWallet } from '@/stores/accounts/types';
import type { SubqueryHistory } from '@/interfaces';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';
import { fetchHistory, fetchSubqueryHistory } from '@/history/fetchingHistory';
import HistoryItem from '@/screens/wallet&asset/asset/HistoryItem.vue';
import HistoryDetailsForm from '@/screens/wallet&asset/asset/HistoryDetailsForm.vue';

vi.mock('@/extension/messaging', () => ({}));
vi.mock('@/extension/messaging/price', () => ({}));

const url = 'https://history.example/graphql';
const network = 'Astar';
const address = '5GrwvaEF5zXb26Fz9rcQpDWSfNNbLDcb1RpsN4Hbh6q7G1j';
const base = { id: 'event', address, timestamp: '1700000000' };
const pageInfo = { startCursor: null, endCursor: null };
const transfer = { from: address, to: 'recipient', amount: '4', fee: '1', success: false };
const reward = { validator: 'validator', era: 7, amount: '3', isReward: true, stash: address };
const extrinsic = { hash: '0x1234', module: 'staking', call: 'bond', success: true };
const read = () => fetchHistory(url, address, 'subquery', network, 'ASTR', true);
const nova = 'https://subquery-history-astar-prod.novasama-tech.org';
const result = (...ids: string[]) => ({ data: { data: { historyElements: {
  pageInfo, nodes: ids.map((id) => ({ ...base, id, transfer })),
} } } });
const mocks = { $t: (key: string) => key, $n: String, $route: { params: { selectedNetwork: network } } };

beforeEach(() => {
  setActivePinia(createPinia());
  useNetworksStore().allNetworks = [{
    name: network, chainId: 'astar', ecosystem: 'substrate', addressPrefix: 42,
    externalApi: { history: { type: 'subquery', url }, explorers: [
      { type: 'subscan', url: 'https://astar.subscan.io/{type}/{value}', types: ['extrinsic'] },
    ] },
  }] as unknown as NetworkJson[];
  useAccountsStore().selectedWallet = { address } as SelectedWallet;
});

afterEach(() => { vi.restoreAllMocks(); });

describe('SubQuery activity', () => {
  it.each(['astar', 'hydra', 'kusama-ah', 'bifrost-polkadot'])('bounds only the first full %s page to one day', async (slug) => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_086_400_000);
    const endpoint = 'https://subquery-history-' + slug + '-prod.novasama-tech.org';
    const post = vi.spyOn(axios, 'post').mockResolvedValue(result('a', 'b'));
    expect((await fetchSubqueryHistory(endpoint, address, 2))?.nodes).toHaveLength(2);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]).toMatchObject({ query: expect.stringContaining('timestamp: { greaterThan: "1700000000" }') });
    await fetchSubqueryHistory(endpoint, address, 2, 'cursor');
    expect(post.mock.calls[1][1]).toMatchObject({ query: expect.stringContaining('after: "cursor"') });
    expect(post.mock.calls[1][1]).toMatchObject({ query: expect.not.stringContaining('greaterThan') });
  });

  it('keeps valid events on a full first page that also contains unsupported events', async () => {
    const other = { ...base, id: 'unsupported', extrinsic: null, transfer: null, reward: null };
    const nodes = [{ ...base, transfer }, other, { ...base, id: 'reward', reward }];
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { data: { historyElements: { nodes, pageInfo } } } });
    const page = await fetchSubqueryHistory(nova, address, 3);
    expect(page?.nodes.map((row) => row.id)).toEqual(['event', 'reward']);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does not replace cached activity with an unsupported-only page', async () => {
    const nodes = [{ ...base, extrinsic: null, transfer: null, reward: null }];
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { data: { historyElements: { nodes, pageInfo } } } });
    expect(await fetchSubqueryHistory(nova, address, 1)).toBeUndefined();
  });

  it('loads earlier history after both short and empty recent pages', async () => {
    const post = vi.spyOn(axios, 'post');
    for (const recent of [result('recent'), result()]) {
      post.mockClear().mockResolvedValueOnce(recent).mockResolvedValueOnce(result('recent', 'old'));
      const history = await fetchSubqueryHistory(nova, address);
      expect(history?.nodes.map((node) => node.id)).toEqual(['recent', 'old']);
      expect(post).toHaveBeenCalledTimes(2);
      expect(post.mock.calls[1][1]).toMatchObject({ query: expect.not.stringContaining('greaterThan') });
    }
  });

  it('keeps cached history if the complete query fails after a short page', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValueOnce(result('recent')).mockRejectedValueOnce(new Error('timeout'));
    const store = useNetworksStore();
    const key = { walletAddress: address, assetId: 'ASTR', networkName: network, serviceType: 'subquery' as const };
    const partial = await fetchSubqueryHistory(nova, address);
    expect(partial?.partial).toBe(true);
    store.setHistory({ ...key, history: { ...partial!, partial: false, nodes: [
      { ...base, id: 'recent' }, { ...base, id: 'older' },
    ] } });
    const unrelated = { ...partial!, partial: false, nodes: [{ ...base, id: 'unrelated' }] };
    store.setHistory({ ...key, walletAddress: 'other-account', history: unrelated });
    store.setHistory({ ...key, networkName: 'other-network', history: unrelated });
    store.setHistory({ ...key, assetId: 'other-asset', history: unrelated });
    store.setHistory({ ...key, history: partial! });
    expect(store.history.ASTR[address][network].nodes.map((row) => row.id)).toEqual(['recent', 'older']);
    expect(store.history.ASTR['other-account'][network].nodes).toEqual(unrelated.nodes);
    expect(store.history.ASTR[address]['other-network'].nodes).toEqual(unrelated.nodes);
    expect(store.history['other-asset'][address][network].nodes).toEqual(unrelated.nodes);
    post.mockResolvedValueOnce(result()).mockRejectedValueOnce(new Error('timeout'));
    expect(await fetchSubqueryHistory(nova, address)).toBeUndefined();
  });

  it('leaves other SubQuery endpoints on their original unbounded query', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue(result('older'));
    await fetchSubqueryHistory(url, address);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]).toMatchObject({ query: expect.not.stringContaining('greaterThan') });
  });

  it('reads GraphQL pages and distinguishes transfers, rewards and standalone extrinsics', async () => {
    const nodes = [{ ...base, transfer }, { ...base, reward }, { ...base, extrinsic }];
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { data: { historyElements: { pageInfo, nodes } } } });
    const history = await read() as SubqueryHistory;
    expect(history.nodes[0].success).toBe(false);
    expect(history.nodes[1].success).toBeUndefined();
    expect(history.nodes[2]).toMatchObject({ success: true, extrinsicHash: '0x1234', module: 'staking', method: 'bond' });
    const item = mount(HistoryItem, {
      global: { mocks, stubs: { ExternalLogo: true } },
      props: { historyElement: history.nodes[2], network, token: { groupId: 'ASTR', symbol: 'astr' } },
    });
    expect(item.get('[data-testid="tModule"]').text()).toBe('assets.extrinsic');
    expect(item.get('[data-testid="hash"]').text()).toBe('0x1234');
    expect(item.find('[data-testid="valueHistory"]').exists()).toBe(false);
    item.unmount();

    const details = mount(HistoryDetailsForm, {
      global: { mocks, stubs: {
        AboveForm: { template: '<div><slot /></div>' }, Scroll: { template: '<div><slot /></div>' },
        Identicon: true, Icon: true, FButton: true, Tooltip: true,
      } },
      props: { historyElement: history.nodes[1], assetId: 'ASTR' },
    });
    expect(details.find('[data-testid="statusLabel"]').exists()).toBe(false);
    expect(details.find('f-button-stub').exists()).toBe(false);
    details.unmount();
  });

  it('preserves cached rows on a failed, partial, malformed or wrong-account response', async () => {
    const post = vi.spyOn(axios, 'post').mockRejectedValueOnce(new Error('offline'));
    expect(await read()).toBeUndefined();
    for (const data of [
      { errors: [{ message: 'partial' }], data: { historyElements: { nodes: [], pageInfo } } },
      { data: { historyElements: { pageInfo, nodes: [{ ...base, transfer, address: 'other' }] } } },
      { data: { historyElements: { pageInfo, nodes: [{ ...base, transfer: {} }] } } },
      { data: { historyElements: { nodes: [] } } },
    ]) {
      post.mockResolvedValueOnce({ data });
      expect(await read()).toBeUndefined();
    }
  });

  it('never sends a wallet address to a retired indexer from a cached registry', async () => {
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('unexpected request'));
    for (const host of ['tachi.soramitsu.co.jp', 'squid-astar-api.squid.TACHI.soramitsu.co.jp.']) {
      expect(await fetchHistory('https://' + host + '/graphql', address, 'giantsquid', network, 'ASTR', true)).toBeUndefined();
    }
    expect(post).not.toHaveBeenCalled();
  });
});
