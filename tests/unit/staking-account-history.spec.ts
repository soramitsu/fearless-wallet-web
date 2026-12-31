import { flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, defineStore } from 'pinia';
import { reactive } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkParams } from '@/stores/staking/types';
import { SORA_NETWORK_NAME as name } from '@/consts/sora';
import { getters } from '@/stores/staking/getters';
import MyStake from '@/screens/staking/myStake/MyStake.vue';

const rpc = vi.hoisted(() => ({ read: vi.fn(), fetch: vi.fn() }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => networks }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => accounts }));
vi.mock('@/stores/staking', () => ({ useStakingStore: () => ({
  getStakingNetwork: () => position, getStakingParams: vi.fn(), getStakingHistory: getters.getStakingHistory({ allStakingNetworks: [] }),
}) }));
vi.mock('@/extension/messaging', () => ({}));
vi.mock('@/router/routes', () => ({ Components: { Staking: 'staking' } }));
vi.mock('@/util/useWalletRecovery', () => ({ useWalletRecovery: () => false }));

const xor = { groupId: 'xor-group', symbol: 'xor', balances: [{ name, id: 'xor', isUtility: true, transferable: '0' }] };
const val = { groupId: 'val-group', symbol: 'val', balances: [{ name, id: 'val', isUtility: false, transferable: '0' }] };
const accounts = reactive({ balances: [xor, val], selectedWallet: { address: 'controller' }, selectedNetwork: name });
const position = reactive({ network: name, stashAddress: 'stash', payeeAddress: 'payee', isOtherPayee: true,
  isController: true, isOtherController: false, activeStake: '2', alerts: [], unbond: { sum: '0' }, redeemAmount: '0' });
const target = { name, chainId: 'sora', assets: [{ id: 'xor', isUtility: true, symbol: 'xor' }, { id: 'val', symbol: 'VAL' }] };
const networks = { getNetwork: () => target, getHistory: rpc.read, fetchHistory: rpc.fetch, networks: [target] };
const reward = { module: 'staking', method: 'rewarded', timestamp: '3', id: 'reward', address: 'payee', success: true };
const event = { module: 'staking', method: 'bond', timestamp: '2', id: 'bond' };
const page = (row: unknown) => ({ timestamp: Date.now(), nodes: [row] });
const open = () => shallowMount(MyStake, { global: {
  renderStubDefaultSlot: true,
  mocks: { $route: { params: { network: name, paramsLoaded: 'true' } }, $t: (key: string) => key },
  stubs: { AboveForm: true, BorderButton: true, ContentForm: true, Scroll: true, Dropdown: true, Loader: true },
} });
beforeEach(() => {
  accounts.balances = [xor, val];
  accounts.selectedNetwork = name;
  Object.assign(position, { stashAddress: 'stash', payeeAddress: 'payee', isOtherPayee: true });
  rpc.read.mockReset();
  rpc.fetch.mockReset().mockResolvedValue(undefined);
});

describe('staking account history', () => {
  it('applies network filters to staking items and tolerates a group lacking a local balance', () => {
    const state = { allStakingNetworks: [{ network: name, assetId: 'xor-group' } as NetworkParams] };
    accounts.selectedNetwork = 'favorites';
    expect(getters.allStakingItems(state)).toEqual([]);
    accounts.selectedNetwork = 'popular';
    expect(getters.allStakingItems(state)).toEqual([]);
    accounts.selectedNetwork = name;
    accounts.balances = [{ ...xor, balances: [{ ...xor.balances[0], name: 'Another chain' }] }];
    expect(getters.allStakingItems(state)[0].transferableAmount).toBe('0');
  });

  it('keeps a direct position lookup and its balance independent of the list filter', () => {
    const row = { network: name, assetId: 'xor-group', transferableAmount: '0', totalStake: '2' } as NetworkParams;
    const store = defineStore('stake-details', { state: () => ({ allStakingNetworks: [row] }), getters })(createPinia());
    accounts.balances = [{ ...xor, balances: [{ ...xor.balances[0], transferable: '3' }] }];
    accounts.selectedNetwork = 'favorites';
    expect(store.allStakingItems).toEqual([]);
    expect(store.getStakingNetwork(name)).toMatchObject({ totalStake: '2', transferableAmount: '3' });
    expect(store.getStakingNetwork('missing')).toBeUndefined();
    accounts.selectedNetwork = name;
    expect(store.getStakingNetwork(name)).toEqual(store.allStakingItems[0]);
  });

  it('ignores the result of a failed lookup for a former payee', async () => {
    const old = Promise.withResolvers<boolean>();
    rpc.read.mockImplementation((_id, _network, address) => address === 'stash' ? page(event) : undefined);
    rpc.fetch.mockReturnValueOnce(old.promise);
    const view = open();
    await flushPromises();
    position.payeeAddress = 'new';
    await flushPromises();
    old.reject(new Error('old request failed'));
    await flushPromises();
    expect(view.find('[data-testid="retryStakeHistory"]').exists()).toBe(false);
    expect(rpc.fetch).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it('never substitutes the active controller for an absent stash or reward destination', () => {
    rpc.read.mockImplementation((_id, _network, address) => page(address === 'stash' ? event : reward));
    const read = getters.getStakingHistory({ allStakingNetworks: [] });
    expect(read(name, 'xor-group', 'stash', '')).toEqual([event]);
    expect(read(name, 'xor-group', '', 'payee')).toEqual([]);
    expect(rpc.read).toHaveBeenCalledTimes(1);
  });

  it('uses the network registry IDs for both pages when rewards return to the stash', () => {
    rpc.read.mockImplementation((id, _network, address) => {
      if (address !== 'stash') return;
      if (id === 'xor') return page(event);
      if (id === 'val') return page(reward);
    });
    expect(getters.getStakingHistory({ allStakingNetworks: [] })(name, 'xor-group', 'stash', 'stash')).toEqual([reward, event]);
  });

  it('refreshes a missing reward account even when the stash has current history', async () => {
    rpc.read.mockImplementation((_id, _network, address) => address === 'stash' ? page(event) : undefined);
    const view = open();
    await flushPromises();
    expect(rpc.fetch.mock.calls.map(([request]) => request.address)).toEqual(['payee']);
    position.payeeAddress = 'next';
    await flushPromises();
    expect(rpc.fetch.mock.calls.map(([request]) => request.address)).toEqual(['payee', 'next']);
    view.vm.openHistoryDetailsForm(reward);
    await flushPromises();
    expect(view.getComponent({ name: 'HistoryDetailsForm' }).props('assetId')).toBe('val-group');
    view.unmount();
  });

  it('waits for utility balances, then requests one account page for a shared destination', async () => {
    Object.assign(position, { payeeAddress: 'stash', isOtherPayee: false });
    accounts.balances = [val];
    const view = open();
    await flushPromises();
    expect(rpc.fetch).not.toHaveBeenCalled();
    accounts.balances = [xor];
    await flushPromises();
    expect(rpc.fetch).toHaveBeenCalledExactlyOnceWith({ networkName: name, assetId: 'xor', address: 'stash' });
    expect(view.vm.rewardedCurrency?.symbol.toLowerCase()).toBe('val');
    expect(view.find('[data-testid="unstake"]').exists()).toBe(true);
    view.unmount();
  });

  it('retries a failed page without losing an otherwise current balance', async () => {
    Object.assign(position, { payeeAddress: '', isOtherPayee: false });
    rpc.read.mockReturnValue({ ...page(event), stale: true });
    rpc.fetch.mockResolvedValueOnce(false);
    const view = open();
    await flushPromises();
    expect(view.find('[data-testid="unstake"]').exists()).toBe(true);
    await view.get('[data-testid="retryStakeHistory"]').trigger('click');
    await flushPromises();
    expect(rpc.fetch).toHaveBeenCalledTimes(2);
    expect(view.find('[data-testid="retryStakeHistory"]').exists()).toBe(false);
    view.unmount();
  });
});
