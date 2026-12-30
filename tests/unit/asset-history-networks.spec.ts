import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils';
import { reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APIItemState } from '@extension-base/api/types/networks';
import History from '@/screens/wallet&asset/asset/History.vue';
import AssetNetworks from '@/screens/wallet&asset/asset/AssetNetworks.vue';
import { ALL_NETWORKS, FAVORITE_NETWORKS, POPULAR_NETWORKS } from '@/consts/networks';
import { SORA_NETWORK_NAME } from '@/consts/sora';
import { Components } from '@/router/routes';
const boundary = vi.hoisted(() => ({ accounts: null as any, networks: null as any, route: null as any, fetch: vi.fn(), fetchEvm: vi.fn(), push: vi.fn() }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => boundary.accounts }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => boundary.networks }));
vi.mock('@/extension/messaging', () => ({ fetchEvmBalance: boundary.fetchEvm }));
vi.mock('@/router/routes', () => ({ Components: { AssetHistory: 'AssetHistory' } }));
vi.mock('@/util/BaseApi', () => ({ default: { isEthereumNetwork: (name: string) => name === 'ethereum', isEthereumNativeNetwork: (name: string) => name === 'ethereum', isBitcoinNetwork: (name: string) => name === 'bitcoin', isSolanaNetwork: (name: string) => name.startsWith('solana'), formatAddress: () => 'bitcoin-address', encodeAddress: (address: string, prefix: number) => `${prefix}:${address}` } }));
vi.mock('@/screens/wallet&asset/asset/HistoryItem.vue', () => ({ default: { name: 'HistoryItem', props: ['historyElement'], template: '<div>{{ historyElement.id }}</div>' } }));
vi.mock('@/screens/wallet&asset/asset/AssetRow.vue', () => ({ default: { name: 'AssetRow', props: ['text', 'value', 'price'], template: '<div>{{ text }} {{ value }} {{ price }}</div>' } }));
const wrappers: VueWrapper[] = [];
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
let registry: Record<string, any>;
beforeEach(() => {
  vi.useFakeTimers(); boundary.fetch.mockReset().mockResolvedValue(undefined); boundary.fetchEvm.mockReset(); boundary.push.mockReset();
  registry = { polkadot: { name: 'polkadot', chainId: 'polkadot', ecosystem: 'substrate', active: true, addressPrefix: 0, rank: 2, favorite: ['alice'], assets: [{ id: 'dot-native', symbol: 'dot', priceId: 'dot' }] }, ethereum: { name: 'ethereum', chainId: '1', ecosystem: 'ethereum', active: true, rank: 1, favorite: [], assets: [] }, kusama: { name: 'kusama', active: false, favorite: [], assets: [] }, 'solana-devnet': { name: 'solana-devnet', chainId: 'devnet', active: true, assets: [] } };
  boundary.accounts = reactive({ selectedWallet: { address: 'alice', ethereumAddress: 'evm-address', solanaAddress: 'solana-address', isTon: false }, balances: [{ groupId: 'dot', balances: [{ name: 'polkadot', isUtility: true }] }], selectedNetwork: ALL_NETWORKS, fiatSymbol: '$' });
  boundary.networks = reactive({ history: { timestamp: 0, nodes: [{ id: 'sent', transfer: {} }, { id: 'reward', reward: {} }, { id: 'call', extrinsic: {} }] }, getHistory: () => boundary.networks.history, getNetwork: (name: string) => registry[name], assetsPrice: { tokenPriceMap: { dot: 2 }, tokenPriceChange: {} }, fetchHistory: boundary.fetch });
  boundary.route = reactive({ params: { assetId: 'dot', selectedNetwork: 'polkadot' } });
});
afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()); vi.clearAllTimers(); vi.useRealTimers(); });
function form(kind: 'history' | 'networks' = 'history', currencyOverrides = {}) {
  const currency = { groupId: 'dot', symbol: 'dot', priceId: 'dot', mainNetwork: 'polkadot', balances: [{ name: 'polkadot', id: 'dot-native', transferable: '2', state: APIItemState.READY }, { name: 'ethereum', transferable: '4', state: APIItemState.READY }, { name: 'kusama', transferable: '100', state: APIItemState.READY }, { name: 'pending', transferable: '200', state: APIItemState.PENDING }], ...currencyOverrides };
  const wrapper = shallowMount(kind === 'history' ? History : AssetNetworks, { props: { currency }, global: { renderStubDefaultSlot: true, mocks: { $t: (key: string) => key, $n: (value: number) => String(value), $route: boundary.route, $router: { push: boundary.push } }, stubs: { ContentForm: { template: '<div><slot /></div>' }, Scroll: { template: '<div><slot /></div>' }, Fragment: { template: '<div><slot /></div>' }, Dropdown: true, Loader: true, TabButton: true, Icon: true, SelectPopup: true } } });
  wrappers.push(wrapper); return { wrapper, vm: wrapper.vm as any, currency };
}

describe('asset history lifecycle and filtering', () => {
  it('loads stale history, filters transfer/reward/extrinsic rows, and opens row details', async () => {
    const { wrapper, vm } = form(); await vi.advanceTimersByTimeAsync(300);
    expect(boundary.fetch).toHaveBeenCalledWith({ networkName: 'polkadot', assetId: 'dot' }); expect(vm.showLoader).toBe(false);
    expect(wrapper.findAllComponents({ name: 'HistoryItem' })).toHaveLength(3); vm.filterHistoryValueUpdate('reward'); await flushPromises();
    expect(wrapper.findAllComponents({ name: 'HistoryItem' })).toHaveLength(1); expect(wrapper.getComponent({ name: 'HistoryItem' }).props('historyElement').id).toBe('reward');
    vm.filterHistoryValueUpdate('extrinsic'); await flushPromises(); expect(wrapper.getComponent({ name: 'HistoryItem' }).props('historyElement').id).toBe('call');
    const history = boundary.networks.history.nodes[2]; vm.openHistoryDetails(history); expect(wrapper.emitted('openHistoryDetailsForm')).toEqual([[history]]);
  });
  it.each([
    ['transfer', ['sent']],
    ['reward', ['paid']],
    ['extrinsic', ['bond', 'vote']],
  ])('classifies SubQuery records with nested call outcomes only once under %s', async (filter, expected) => {
    boundary.networks.history.nodes = [
      { id: 'sent', transfer: { amount: '20' }, extrinsic: { success: false } },
      { id: 'paid', reward: { amount: '5' }, extrinsic: { success: true } },
      { id: 'bond', extrinsic: { method: 'bond', success: true } },
      { id: 'vote', entityType: 'CALL', method: 'vote' },
    ];
    const { wrapper, vm } = form();
    vm.filterHistoryValueUpdate(filter);
    await flushPromises();
    const rows = wrapper.findAllComponents({ name: 'HistoryItem' });
    expect(rows.map((row) => row.props('historyElement').id)).toEqual(expected);
  });

  it('includes Subsquid calls without transfer or reward data in the extrinsic filter', async () => {
    boundary.networks.history.nodes = [
      { id: 'bond', entityType: 'CALL', method: 'bond' },
      { id: 'sent', entityType: 'CALL', transfer: {} },
      { id: 'event', entityType: 'EVENT' },
    ];
    const { wrapper, vm } = form();
    vm.filterHistoryValueUpdate('extrinsic');
    await flushPromises();
    expect(wrapper.findAllComponents({ name: 'HistoryItem' })).toHaveLength(1);
    expect(wrapper.getComponent({ name: 'HistoryItem' }).props('historyElement').id).toBe('bond');
  });

  it('reloads even fresh Bitcoin history when the discovered paths arrive after a balance request', async () => {
    boundary.route.params = { assetId: 'BTC', selectedNetwork: 'bitcoin' };
    boundary.accounts.balances = [{ groupId: 'BTC', balances: [{ name: 'bitcoin', id: 'BTC', isUtility: true }] }];
    boundary.networks.history.timestamp = Date.now();
    form();
    await vi.advanceTimersByTimeAsync(300);
    expect(boundary.fetch).not.toHaveBeenCalled();
    boundary.accounts.balances[0].balances[0].bitcoinAddresses = [{ address: 'native' }, { address: 'wrapped' }];
    await flushPromises();
    expect(boundary.fetch).toHaveBeenCalledExactlyOnceWith({ networkName: 'bitcoin', assetId: 'BTC' });
    boundary.accounts.balances[0].balances[0].total = '1';
    await flushPromises();
    expect(boundary.fetch).toHaveBeenCalledOnce();
  });
  it('avoids fetching fresh history and unsupported non-utility token history', async () => {
    boundary.networks.history.timestamp = Date.now(); const { vm } = form(); expect(await vm.loadHistory()).toBe(false); expect(boundary.fetch).not.toHaveBeenCalled();
    boundary.networks.history.timestamp = 0; boundary.route.params.assetId = 'non-utility'; await flushPromises(); await vm.loadHistory(); expect(boundary.fetch).not.toHaveBeenCalled();
  });
  it('recognizes the utility asset by its registry id when its group has a different id', async () => {
    boundary.accounts.balances[0].balances[0].id = 'dot-native';
    boundary.route.params.assetId = 'dot-native';
    form();
    await vi.advanceTimersByTimeAsync(300);
    expect(boundary.fetch).toHaveBeenCalledExactlyOnceWith({ networkName: 'polkadot', assetId: 'dot-native' });
  });
  it('retries a token lookup after its balance arrives, without reloading on amount changes', async () => {
    boundary.route.params = { selectedNetwork: 'ethereum', assetId: 'selected-token' };
    boundary.accounts.balances = [];
    boundary.networks.history = undefined;
    form();
    await vi.advanceTimersByTimeAsync(300);
    boundary.fetch.mockClear();
    boundary.accounts.balances = [{ groupId: 'tokens', balances: [{ id: 'selected-token', name: 'ethereum' }] }];
    await flushPromises();
    expect(boundary.fetch).toHaveBeenCalledExactlyOnceWith({ networkName: 'ethereum', assetId: 'selected-token' });
    boundary.accounts.balances[0].balances[0].total = '10';
    await flushPromises();
    expect(boundary.fetch).toHaveBeenCalledOnce();
  });
  it('cancels the initial timer when a wallet switch starts a lookup before it fires', async () => {
    const pending = deferred<void>();
    boundary.fetch.mockReturnValue(pending.promise);
    form();
    boundary.accounts.selectedWallet.address = 'bob';
    await flushPromises();
    await vi.advanceTimersByTimeAsync(300);
    pending.resolve();
    await flushPromises();
    expect(boundary.fetch).toHaveBeenCalledOnce();
  });
  it('can retry a stalled history lookup and ignores the earlier completion', async () => {
    boundary.networks.history = undefined;
    const pending = deferred<void>();
    boundary.fetch.mockReturnValueOnce(pending.promise);
    const { wrapper } = form();
    await vi.advanceTimersByTimeAsync(30_301);
    expect(wrapper.find('loader-stub').exists()).toBe(false);
    expect(wrapper.find('[data-testid="historyUnavailable"]').exists()).toBe(true);
    boundary.fetch.mockImplementationOnce(async () => {
      boundary.networks.history = { timestamp: Date.now(), nodes: [{ id: 'retried' }] };
    });
    await wrapper.get('[data-testid="retryHistory"]').trigger('click');
    await flushPromises();
    pending.resolve();
    await flushPromises();
    expect(wrapper.getComponent({ name: 'HistoryItem' }).props('historyElement').id).toBe('retried');
    expect(wrapper.find('[data-testid="historyUnavailable"]').exists()).toBe(false);
    expect(boundary.fetch).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])('shows failed refreshes, keeping any prior rows (empty = %s)', async (empty) => {
    if (empty) boundary.networks.history.nodes = [];
    boundary.fetch.mockResolvedValueOnce(false);
    const { wrapper } = form();
    await vi.advanceTimersByTimeAsync(300);
    expect(wrapper.find('[data-testid="historyUnavailable"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="noHistory"]').exists()).toBe(false);
    expect(wrapper.findAllComponents({ name: 'HistoryItem' })).toHaveLength(empty ? 0 : 3);
  });

  it('shows cached TON rows with a retry even when the worker populated the page during the request', async () => {
    boundary.route.params = { selectedNetwork: 'TON Mainnet', assetId: 'ton' };
    boundary.networks.history = undefined;
    boundary.fetch.mockImplementationOnce(async () => {
      boundary.networks.history = { timestamp: Date.now(), stale: true, nodes: [{ id: 'cached' }] };
      return false;
    });
    const { wrapper } = form();
    await vi.advanceTimersByTimeAsync(300);
    expect(wrapper.getComponent({ name: 'HistoryItem' }).props('historyElement').id).toBe('cached');
    expect(wrapper.find('[data-testid="historyUnavailable"]').exists()).toBe(true);
    boundary.fetch.mockImplementationOnce(async () => {
      boundary.networks.history = { timestamp: Date.now(), nodes: [] };
    });
    await wrapper.get('[data-testid="retryHistory"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="historyUnavailable"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="noHistory"]').exists()).toBe(true);
  });

  it('refreshes a recently cached but stale empty TON page instead of showing no transactions', async () => {
    boundary.route.params = { selectedNetwork: 'TON Mainnet', assetId: 'ton' };
    boundary.networks.history = { timestamp: Date.now(), nodes: [], stale: true };
    boundary.fetch.mockResolvedValueOnce(false);
    const { wrapper } = form();
    expect(wrapper.find('[data-testid="noHistory"]').exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    expect(boundary.fetch).toHaveBeenCalledOnce();
    expect(wrapper.find('[data-testid="retryHistory"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="noHistory"]').exists()).toBe(false);
  });

  it('allows only one retry at a time while showing stale TON rows', async () => {
    boundary.route.params = { selectedNetwork: 'TON Mainnet', assetId: 'ton' };
    const pending = deferred<void>();
    boundary.networks.history = { timestamp: 0, stale: true, nodes: [{ id: 'cached' }] };
    boundary.fetch.mockResolvedValueOnce(false).mockReturnValueOnce(pending.promise);
    const { wrapper } = form();
    await vi.advanceTimersByTimeAsync(300);
    await wrapper.get('[data-testid="retryHistory"]').trigger('click');
    await wrapper.find('[data-testid="retryHistory"]').trigger('click');
    pending.resolve();
    await flushPromises();
    expect(boundary.fetch).toHaveBeenCalledTimes(2);
    expect(wrapper.get('[data-testid="retryHistory"]').attributes('disabled')).toBeUndefined();
  });

  it('resets the hidden filter on a change to a TON asset', async () => {
    const { vm, wrapper } = form();
    vm.filterHistoryValueUpdate('extrinsic');
    boundary.networks.history.nodes = [{ id: 'ton-event', method: 'transfer' }];
    boundary.route.params = { selectedNetwork: 'TON Mainnet', assetId: 'ton' };
    await flushPromises();
    expect(wrapper.find('[data-testid="historyFilter"]').exists()).toBe(false);
    expect(wrapper.getComponent({ name: 'HistoryItem' }).props('historyElement').id).toBe('ton-event');
  });

  it('reloads when the registry changes a chain without changing the route', async () => {
    registry.polkadot = reactive(registry.polkadot);
    form();
    await vi.advanceTimersByTimeAsync(300);
    boundary.fetch.mockClear();
    registry.polkadot.chainId = 'replacement';
    await flushPromises();
    expect(boundary.fetch).toHaveBeenCalledExactlyOnceWith({ networkName: 'polkadot', assetId: 'dot' });
  });

  it('loads non-utility Iroha history supported by the indexer', async () => {
    registry.taira = { name: 'taira', ecosystem: 'iroha', assets: [] };
    boundary.route.params = { selectedNetwork: 'taira', assetId: 'other#sora' };
    const { vm } = form();
    await vi.advanceTimersByTimeAsync(300);
    expect(vm.isMainNetwork).toBe(false);
    expect(boundary.fetch).toHaveBeenCalledExactlyOnceWith({ networkName: 'taira', assetId: 'other#sora' });
  });

  it('shows a loader for an empty pending history and clears it on completion', async () => {
    boundary.networks.history.nodes = []; const pending = deferred<void>(); boundary.fetch.mockReturnValueOnce(pending.promise);
    const { wrapper, vm } = form(); await vi.advanceTimersByTimeAsync(300); expect(wrapper.find('loader-stub').exists()).toBe(true);
    pending.resolve(); await flushPromises(); expect(vm.showLoader).toBe(false); expect(wrapper.get('[data-testid="noHistory"]').text()).toBe('assets.noHistory');
  });
  it('contains network failures and clears the loading state', async () => {
    boundary.networks.history.nodes = []; boundary.fetch.mockRejectedValueOnce(new Error('offline'));
    const { vm } = form(); await vi.advanceTimersByTimeAsync(300); await flushPromises(); expect(vm.showLoader).toBe(false);
  });
  it('cancels deferred initial history loading when the view closes', async () => {
    const { wrapper } = form(); wrapper.unmount(); await vi.advanceTimersByTimeAsync(300); expect(boundary.fetch).not.toHaveBeenCalled();
  });
  it('reloads history after switching the selected wallet', async () => {
    const { vm } = form(); await vi.advanceTimersByTimeAsync(300); boundary.fetch.mockClear();
    boundary.accounts.selectedWallet = { ...boundary.accounts.selectedWallet, address: 'bob' }; await flushPromises(); expect(boundary.fetch).toHaveBeenCalledOnce(); expect(vm.address).toBe('0:bob');
  });
  it('does not clear a newer loading state when a previous network lookup finishes', async () => {
    boundary.networks.history.nodes = []; const first = deferred<void>(), second = deferred<void>(); boundary.fetch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { vm } = form(); await vi.advanceTimersByTimeAsync(300); boundary.route.params.selectedNetwork = 'ethereum'; await flushPromises();
    first.resolve(); await flushPromises(); expect(vm.showLoader).toBe(true); second.resolve(); await flushPromises(); expect(vm.showLoader).toBe(false);
  });
  it('handles an unavailable network or missing utility asset without crashing', async () => {
    boundary.route.params.selectedNetwork = 'removed'; const { vm } = form(); expect(vm.isMainNetwork).toBe(false); expect(vm.address).toBe(''); await vi.advanceTimersByTimeAsync(300); expect(boundary.fetch).not.toHaveBeenCalled();
  });
  it('uses SORA method filters and TON history layout', async () => {
    boundary.route.params.selectedNetwork = SORA_NETWORK_NAME; boundary.accounts.selectedWallet.isTon = true;
    boundary.networks.history.nodes = [{ id: 'reward', method: 'rewarded' }, { id: 'send', method: 'transfer' }];
    const { vm, wrapper } = form(); vm.filterHistoryValueUpdate('reward'); await flushPromises(); expect(vm.filteredHistory.map((item: { id: string }) => item.id)).toEqual(['reward']); expect(vm.historyDropdownOption).toHaveLength(3); expect(wrapper.find('[data-testid="historyFilter"]').exists()).toBe(false);
  });
  it.each([
    ['Atleta Olympia', 'ethereum', 'evm-address'],
    ['solana-devnet', 'solana', 'solana-address'],
  ])('loads non-native token history from the asset screen on %s', async (name, ecosystem, expectedAddress) => {
    registry[name] = { name, ecosystem, assets: [] };
    boundary.route.params.selectedNetwork = name;
    boundary.route.params.assetId = 'selected-token';
    const { vm } = form();
    await vi.advanceTimersByTimeAsync(300);
    expect(vm.isMainNetwork).toBe(false);
    expect(vm.address).toBe(expectedAddress);
    expect(boundary.fetch).toHaveBeenCalledWith({ networkName: name, assetId: 'selected-token' });
  });

  it('provides the correct explorer fallback for Solana mainnet and devnet', async () => {
    boundary.route.params.selectedNetwork = 'solana-devnet'; boundary.accounts.balances = []; const { wrapper } = form();
    expect(wrapper.get('[data-testid="solanaExplorerHistory"]').attributes('href')).toBe('https://solscan.io/account/solana-address?cluster=devnet');
    boundary.route.params.selectedNetwork = 'solana'; await flushPromises(); expect(wrapper.get('[data-testid="solanaExplorerHistory"]').attributes('href')).toBe('https://solscan.io/account/solana-address');
    boundary.accounts.selectedWallet.solanaAddress = ''; await flushPromises(); expect(wrapper.find('[data-testid="solanaExplorerHistory"]').exists()).toBe(false);
  });
});

describe('asset network holdings', () => {
  it('filters ready active balances and sorts by fiat value, popularity or name', async () => {
    // Only the Polkadot balance has a price. The larger token amount on Ethereum has no fiat value.
    const { vm } = form('networks'); expect(vm.sortedNetworks.map((item: { name: string }) => item.name)).toEqual(['polkadot', 'ethereum']);
    vm.filterValueUpdate('popularity'); expect(vm.sortedNetworks[0].name).toBe('ethereum'); vm.filterValueUpdate('name'); expect(vm.sortedNetworks[0].name).toBe('ethereum');
    boundary.accounts.selectedNetwork = FAVORITE_NETWORKS; expect(vm.filteredNetworks.map((item: { name: string }) => item.name)).toEqual(['polkadot']);
    boundary.accounts.selectedNetwork = POPULAR_NETWORKS; expect(vm.filteredNetworks).toHaveLength(2);
    expect(vm.getBalanceInNetworkString('polkadot')).toBe('2 DOT'); expect(vm.getFiatInNetworkString('polkadot')).toBe('$ 4'); expect(vm.getBalanceInNetwork('missing')).toBe(0);
    // Each network has its own trusted price: the group's price id is not one for the Ethereum balance, which has none.
    expect(vm.getFiatInNetworkString('ethereum')).toBe('portfolioPage.priceUnavailable');
  });
  it('includes fully locked holdings in My networks and excludes inactive favorites', () => {
    registry.kusama.favorite = ['alice'];
    boundary.accounts.selectedNetwork = FAVORITE_NETWORKS;
    const { vm } = form('networks', { balances: [
      { name: 'polkadot', id: 'dot-native', total: '5', locked: '5', transferable: '0', state: APIItemState.READY },
      { name: 'kusama', total: '3', transferable: '3', state: APIItemState.READY },
    ] });
    vm.openTab('MyAssets');
    expect(vm.filteredNetworks.map(({ name }) => name)).toEqual(['polkadot']);
    expect(vm.getBalanceInNetworkString('polkadot')).toBe('5 DOT');
    expect(vm.getFiatInNetworkString('polkadot')).toBe('$ 10');
  });
  it('shows only funded holdings in My networks and navigates with exact asset/network identity', async () => {
    const { wrapper, vm, currency } = form('networks'); await wrapper.setProps({ currency: { ...currency, balances: [{ name: 'polkadot', transferable: '0', state: APIItemState.READY }, { name: 'ethereum', transferable: '2', state: APIItemState.READY }] } });
    vm.openTab('MyAssets'); expect(vm.filteredNetworks.map((item: { name: string }) => item.name)).toEqual(['ethereum']); vm.openAsset('ethereum'); expect(boundary.push).toHaveBeenCalledWith({ name: Components.AssetHistory, params: { assetId: 'dot', selectedNetwork: 'ethereum' } });
  });
  it('refreshes EVM balances when opening an EVM asset', () => {
    form('networks', { mainNetwork: 'ethereum' }); expect(boundary.fetchEvm).toHaveBeenCalledWith('dot');
  });
  it('tolerates absent balances and balances for removed networks', async () => {
    const { wrapper, vm, currency } = form('networks', { balances: undefined }); vm.openTab('MyAssets'); expect(vm.filteredNetworks).toEqual([]);
    await wrapper.setProps({ currency: { ...currency, balances: [{ name: 'removed', transferable: '1', state: APIItemState.READY }] } }); expect(vm.sortedNetworks).toEqual([]);
    vm.openAsset('removed'); expect(boundary.push).not.toHaveBeenCalled();
  });
});
