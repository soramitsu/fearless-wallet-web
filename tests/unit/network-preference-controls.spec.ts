import { flushPromises, mount } from '@vue/test-utils';
import { reactive, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkJson } from '@extension-base/types';
type Accounts = { selectedWallet: { address: string; hasEthereum: boolean }; selectedNetwork: string; accounts: unknown[] };
type Controls = { openNotificationPopup(): void; selectedNodeUrl: string; toggleFavorite(network: string): Promise<void> };

const io = vi.hoisted(() => ({ save: vi.fn(), favorite: vi.fn(), notify: vi.fn(), networks: {} as Record<string, NetworkJson>, accounts: {} as Accounts }));
vi.mock('@/extension/messaging', () => ({ upsertNetworkMap: io.save }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => ({ getNetwork: (name: string) => io.networks[name],
  get networks() { return Object.values(io.networks); }, get selectableNetworks() { return Object.values(io.networks); }, toggleFavoriteNetwork: io.favorite }) }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => io.accounts }));
vi.mock('@/util/BaseApi', () => ({ default: { formatAddress: () => '', isEthereumNetwork: () => false } }));
vi.mock('@extension-base/background/handlers/utils', () => ({ isNativeEVMNetwork: () => false }));
vi.mock('@/helpers', () => ({ cut: (value: string) => value, setClipboard: vi.fn() }));
vi.mock('@/screens/accounts/ExportForm.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/accounts/ExportTypeForm.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/accounts/AccountSettingsPopup.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/accounts/AddEthereumAccountPopup.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/router/routes', () => ({ Components: { Nodes: 'Nodes' } }));

import Nodes from '@/screens/accounts/Nodes.vue';
import AccountsLayout from '@/screens/accounts/AccountsLayout.vue';
import NetworkItem from '@/screens/wallet&asset/NetworkItem.vue';
import NetworkManagement from '@/screens/wallet&asset/NetworkManagement.vue';
import Switcher from '@/components/Switcher.vue';

const route = reactive({ name: 'Nodes', params: { network: 'Polkadot' } });
const wrappers: ReturnType<typeof mount>[] = [];
const stubs = {
  AboveForm: { template: '<div><slot /></div>' }, ContentForm: { template: '<div><slot /></div>' },
  Scroll: { template: '<div><slot /></div>' }, ExternalLogo: true, Icon: true, Tooltip: true, FButton: true,
  Switcher: { props: ['disabled', 'value'], template: '<button data-testid="auto" :disabled="disabled" :aria-checked="value" @click="$emit(\'change\', !value)">Auto</button>' },
  NodeItem: { props: ['url', 'isActive'], template: '<button class="node" :data-url="url" :aria-pressed="isActive" @click="$emit(\'changeNode\')">Node</button>' },
  RouterView: true, NetworkItem: true, SearchInput: true, Tabs: true,
  NotificationPopup: { props: ['acceptDisabled', 'headers'], template: '<section data-testid="delete-dialog"><p>{{headers.text}}</p><button :disabled="acceptDisabled" @click="$emit(\'handlerAccept\')">Delete</button><button @click="$emit(\'handlerClose\')">Cancel</button></section>' },
};
function open(component: Component, nativeSwitch = false) {
  const wrapper = mount(component, { attachTo: document.body, global: { components: { Switcher }, stubs: nativeSwitch ? { ...stubs, Switcher: false } : stubs, mocks: { $t: (key: string) => key, $notify: io.notify,
    $route: route, $router: { push: vi.fn(), back: vi.fn() } } } });
  wrappers.push(wrapper);
  return wrapper;
}
function deferred() {
  let resolve!: () => void; let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function deletion(wrapper: ReturnType<typeof mount>, url = 'wss://personal.invalid') {
  await wrapper.setData({ selectedNetwork: 'Polkadot', selectedNodeName: 'Personal', selectedNodeUrl: url });
  (wrapper.vm as unknown as Controls).openNotificationPopup(); await flushPromises();
  await wrapper.get('[data-testid="delete-dialog"] button').trigger('click');
}
describe('acknowledged network controls', () => {
  beforeEach(() => {
    vi.resetAllMocks(); route.params.network = 'Polkadot';
    io.networks = reactive(Object.fromEntries(['Polkadot', 'Kusama'].map((name) => [name, { name, chainId: name,
      nodes: [{ name: 'Public', url: 'wss://public.invalid' }], customNodes: [{ name: 'Personal', url: 'wss://personal.invalid' }],
      currentProvider: 'wss://personal.invalid', isManual: true, favorite: [] }])) as Record<string, NetworkJson>);
    io.accounts = reactive({ selectedWallet: { address: 'owner-a', hasEthereum: true }, selectedNetwork: 'all', accounts: [] });
  });
  afterEach(() => { wrappers.splice(0).forEach((wrapper) => wrapper.unmount()); });

  it('turns automatic selection on only after the worker commits the actual provider choice', async () => {
    const held = deferred(); io.save.mockReturnValue(held.promise);
    const wrapper = open(Nodes);
    await wrapper.get('[data-testid="auto"]').trigger('click');
    expect(io.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'Polkadot', isManual: false, currentProvider: 'wss://public.invalid' }), io.networks.Polkadot);
    expect(wrapper.get('[data-testid="auto"]').attributes('aria-checked')).toBe('false');
    expect(wrapper.get('[data-testid="auto"]').attributes('disabled')).toBeDefined();
    Object.assign(io.networks.Polkadot, io.save.mock.calls[0][0]); held.resolve(); await flushPromises();
    expect(wrapper.get('[data-testid="auto"]').attributes('aria-checked')).toBe('true');
  });

  it('keeps the actual checkbox aligned with acknowledged settings during save and failure', async () => {
    const held = deferred(); io.save.mockReturnValueOnce(held.promise).mockResolvedValueOnce(undefined);
    const wrapper = open(Nodes, true);
    const input = wrapper.get('input[role="switch"]').element as HTMLInputElement;
    input.click(); await flushPromises();
    expect(io.save).toHaveBeenCalledOnce();
    expect(input.disabled).toBe(true);
    expect(input.checked).toBe(false);
    expect(input.getAttribute('aria-checked')).toBe('false');
    held.reject(new Error('storage unavailable')); await flushPromises();
    expect(input.disabled).toBe(false);
    expect(input.checked).toBe(false);
    input.click(); await flushPromises();
    expect(io.save).toHaveBeenCalledTimes(2);
    Object.assign(io.networks.Polkadot, io.save.mock.calls[1][0]); await flushPromises();
    expect(input.checked).toBe(true);
    expect(input.getAttribute('aria-checked')).toBe('true');
  });

  it('retains the current node after failed selection and permits retry', async () => {
    io.save.mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(undefined);
    const wrapper = open(Nodes);
    await wrapper.get('[data-url="wss://public.invalid"]').trigger('click'); await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe('addWallet.google.somethingWrong');
    expect(io.networks.Polkadot.currentProvider).toBe('wss://personal.invalid');
    await wrapper.get('[data-url="wss://public.invalid"]').trigger('click'); await flushPromises();
    expect(io.save).toHaveBeenCalledTimes(2);
  });

  it('does not put a previous network failure on a reused route', async () => {
    const held = deferred(); io.save.mockReturnValue(held.promise);
    const wrapper = open(Nodes);
    await wrapper.get('[data-testid="auto"]').trigger('click');
    route.params.network = 'Kusama'; held.reject(new Error('disk full')); await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });

  it('keeps deletion open until acknowledgement and commits active-node fallback atomically', async () => {
    const held = deferred(); io.save.mockReturnValue(held.promise);
    const wrapper = open(AccountsLayout); await deletion(wrapper);
    expect(io.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ customNodes: [], currentProvider: 'wss://public.invalid', isManual: false }), io.networks.Polkadot);
    expect(wrapper.find('[data-testid="delete-dialog"]').exists()).toBe(true);
    expect(io.networks.Polkadot.customNodes).toHaveLength(1);
    await wrapper.get('[data-testid="delete-dialog"] button').trigger('click'); expect(io.save).toHaveBeenCalledOnce();
    held.resolve(); await flushPromises(); expect(wrapper.find('[data-testid="delete-dialog"]').exists()).toBe(false);
  });

  it('shows failed deletion and lets the same dialog retry', async () => {
    io.save.mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(undefined);
    const wrapper = open(AccountsLayout); await deletion(wrapper); await flushPromises();
    expect(wrapper.get('[data-testid="delete-dialog"]').text()).toContain('addWallet.google.somethingWrong');
    await wrapper.get('[data-testid="delete-dialog"] button').trigger('click'); await flushPromises();
    expect(io.save).toHaveBeenCalledTimes(2); expect(wrapper.find('[data-testid="delete-dialog"]').exists()).toBe(false);
  });

  it('does not dismiss a new deletion dialog when a cancelled request completes', async () => {
    const held = deferred(); io.save.mockReturnValue(held.promise);
    const wrapper = open(AccountsLayout); await deletion(wrapper);
    await wrapper.get('[data-testid="delete-dialog"] button:last-child').trigger('click');
    await wrapper.setData({ selectedNodeName: 'Later', selectedNodeUrl: 'wss://later.invalid' });
    (wrapper.vm as unknown as Controls).openNotificationPopup(); await flushPromises();
    held.resolve(); await flushPromises();
    expect(wrapper.find('[data-testid="delete-dialog"]').exists()).toBe(true);
    expect((wrapper.vm as unknown as Controls).selectedNodeUrl).toBe('wss://later.invalid');
  });

  it('opens a stored group without losing rank zero or including unranked networks', async () => {
    io.accounts.selectedNetwork = 'POPULAR';
    Object.assign(io.networks.Polkadot, { rank: 0 });
    Object.assign(io.networks.Kusama, { rank: null });
    const view = open(NetworkManagement);
    await flushPromises();
    const items = view.findAllComponents(NetworkItem);
    expect(items.filter(item => !item.props('isNetworkGroup')).map(item => item.props('network').name)).toEqual(['Polkadot']);
    expect(items.find(item => item.props('isNetworkGroup'))?.props('isSelected')).toBe(true);
  });

  it('matches saved single networks regardless of case', () => {
    io.accounts.selectedNetwork = 'pOLkAdot';
    const view = open(NetworkManagement);
    const row = view.findAllComponents(NetworkItem).find(item => item.props('network').name === 'Polkadot');
    expect(row?.props('isSelected')).toBe(true);
  });

  it('uses the next wallet’s saved tab and paired networks even while the active flag is stale', async () => {
    Object.assign(io.networks.Polkadot, { rank: 0, chainId: '1' });
    Object.assign(io.networks.Kusama, { favorite: ['owner-b'], chainId: '2' });
    io.accounts.selectedNetwork = 'popular';
    io.accounts.accounts = [
      { address: 'owner-a', active: true, chains: ['1'] },
      { address: 'owner-b', active: false, chains: ['2'] },
    ];
    const view = open(NetworkManagement);
    await flushPromises();
    Object.assign(io.accounts.selectedWallet, { address: 'owner-b', isMobile: true });
    io.accounts.selectedNetwork = 'favorites';
    await flushPromises();
    const networks = view.findAllComponents(NetworkItem).filter(item => !item.props('isNetworkGroup'));
    expect(networks.map(item => item.props('network').name)).toEqual(['Kusama']);
    expect(networks[0].props('isAvailable')).toBe(true);
  });

  it('keeps pending favorites separate for each wallet', async () => {
    const first = deferred();
    io.favorite.mockReturnValueOnce(first.promise).mockResolvedValueOnce(false);
    const view = open(NetworkManagement);
    const controls = view.vm as unknown as Controls;
    const pending = controls.toggleFavorite('Polkadot');
    io.accounts.selectedWallet.address = 'owner-b';
    await controls.toggleFavorite('Polkadot');
    first.resolve();
    await pending;
    expect(io.favorite).toHaveBeenCalledTimes(2);
    expect(io.favorite).toHaveBeenLastCalledWith({ networkName: 'Polkadot', address: 'owner-b' });
    expect(io.notify).toHaveBeenCalledOnce();
  });

  it('limits mobile network choices to the paired EVM chain and Substrate genesis prefix', () => {
    const polkadot = '91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3';
    Object.assign(io.accounts.selectedWallet, { isMobile: true });
    io.accounts.accounts = [{ active: true, address: 'owner-a', chains: [polkadot.slice(0, 32), '1'] }];
    Object.assign(io.networks.Polkadot, { chainId: polkadot, ecosystem: 'substrate' });
    Object.assign(io.networks.Kusama, { chainId: 'b0a8d493285c2df73290dfb7e61f870f17b41801197a149ca93654499ea3dafe', ecosystem: 'substrate' });
    for (const [name, chainId] of [['Ethereum', '1'], ['Polygon', '137']]) {
      io.networks[name] = { ...io.networks.Polkadot, name, chainId, ecosystem: 'ethereum' };
    }
    const view = open(NetworkManagement);
    const choices = view.findAllComponents(NetworkItem).filter((item) => !item.props('isNetworkGroup'));
    expect(choices.filter((item) => item.props('isAvailable')).map((item) => item.props('network').name))
      .toEqual(['Polkadot', 'Ethereum']);
  });

  it('waits for favorite acknowledgement, rejects duplicate activation and captures its wallet', async () => {
    const held = deferred(); io.favorite.mockReturnValue(held.promise);
    const wrapper = open(NetworkManagement);
    const pending = (wrapper.vm as unknown as Controls).toggleFavorite('Polkadot');
    await (wrapper.vm as unknown as Controls).toggleFavorite('Polkadot');
    expect(io.favorite).toHaveBeenCalledExactlyOnceWith({ networkName: 'Polkadot', address: 'owner-a' });
    expect(io.notify).not.toHaveBeenCalled();
    held.resolve(); await pending; expect(io.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'success' }));
  });

  it('reports favorite failure and supports retry', async () => {
    io.favorite.mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(false);
    const wrapper = open(NetworkManagement);
    await (wrapper.vm as unknown as Controls).toggleFavorite('Polkadot');
    expect(io.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'error' }));
    await (wrapper.vm as unknown as Controls).toggleFavorite('Polkadot');
    expect(io.favorite).toHaveBeenCalledTimes(2);
  });

  it.each(['wallet', 'unmount'])('does not announce favorite success after %s departure', async (departure) => {
    const held = deferred(); io.favorite.mockReturnValue(held.promise);
    const wrapper = open(NetworkManagement);
    const pending = (wrapper.vm as unknown as Controls).toggleFavorite('Polkadot');
    expect(io.favorite).toHaveBeenCalledOnce();
    if (departure === 'wallet') io.accounts.selectedWallet.address = 'owner-b'; else wrapper.unmount();
    held.resolve(); await pending; expect(io.notify).not.toHaveBeenCalled();
  });
});
