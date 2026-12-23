import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HistoryBook from '@/screens/wallet&asset/HistoryBook.vue';
import Icon from '@/components/Icon.vue';

const fixture = vi.hoisted(() => ({
  refresh: vi.fn(), balances: { isBalanceLoading: false },
  fetch: vi.fn(), stored: vi.fn(), history: vi.fn(), wallet: { address: 'alice', isTon: false },
}));
vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: fixture.stored } }));
vi.mock('@/extension/messaging/balance', () => ({ refreshWalletBalances: fixture.refresh }));
vi.mock('@/stores/accounts', () => ({
  useAccountsStore: () => ({ selectedWallet: fixture.wallet, get isBalanceLoading() { return fixture.balances.isBalanceLoading; } }),
}));
vi.mock('@/stores/networks', () => ({
  useNetworksStore: () => ({
    getNetwork: (name: string) => ({ name, addressPrefix: 42, ecosystem: 'substrate' }),
    getHistory: fixture.history, fetchHistory: fixture.fetch,
  }),
}));
vi.mock('@/helpers/recipientAddress', () => ({
  contactAddress: (address: string) => address, addressKey: (address: string) => address,
  listedContactAddress: (address: string) => address,
}));
vi.mock('@/util/BaseApi', () => ({
  default: { encodeAddress: (address: string) => address, isEthereumNetwork: () => false },
}));

const open = () => mount(HistoryBook, {
  props: { assetId: 'dot', network: 'Polkadot' },
  global: {
    mocks: { $t: (key: string) => key },
    components: { Icon },
    stubs: { Scroll: { template: '<div><slot /></div>' }, Identicon: true, FButton: true, Loader: true },
  },
});

describe('send recipient history', () => {
  beforeEach(() => {
    fixture.balances = reactive({ isBalanceLoading: false });
    fixture.refresh.mockReset().mockResolvedValue(true);
    fixture.wallet = reactive({ address: 'alice', isTon: false });
    fixture.fetch.mockReset().mockResolvedValue(undefined);
    fixture.stored.mockReset().mockResolvedValue({ addressBook: {} });
    fixture.history.mockReset();
  });

  it('waits for a pending recipient lookup before announcing an empty history', async () => {
    const pending = Promise.withResolvers<void>();
    fixture.fetch.mockReturnValueOnce(pending.promise);
    const view = open();
    await flushPromises();
    expect(view.find('[data-testid="noHistory"]').exists()).toBe(false);
    pending.resolve();
    await flushPromises();
    expect(view.find('[data-testid="noHistory"]').exists()).toBe(true);
    view.unmount();
  });

  it('retries a failed history request without reloading or hiding saved contacts', async () => {
    fixture.stored.mockResolvedValue({ addressBook: { Polkadot: [{ name: 'Alice', address: 'addr' }] } });
    fixture.fetch.mockRejectedValueOnce(new Error('offline'));
    const view = open();
    await flushPromises();
    expect(view.get('[data-testid="name"]').text()).toBe('Alice');
    const retry = view.get('[data-testid="retryHistory"]');
    const pending = Promise.withResolvers<void>();
    fixture.fetch.mockReturnValueOnce(pending.promise);
    await retry.trigger('click');
    expect(retry.attributes('disabled')).toBeDefined();
    await retry.trigger('click');
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    pending.resolve();
    await flushPromises();
    expect(view.find('[data-testid="retryHistory"]').exists()).toBe(false);
    expect(fixture.stored).toHaveBeenCalledOnce();
    expect(view.get('[data-testid="name"]').text()).toBe('Alice');
    view.unmount();
  });

  it('treats a false result as unavailable and keeps cached recipients usable', async () => {
    fixture.fetch.mockResolvedValueOnce(false);
    fixture.history.mockReturnValue({ stale: true, nodes: [
      { address: 'alice', transfer: { from: 'alice', to: 'bob' } },
    ] });
    const view = open();
    await flushPromises();
    expect(view.find('[data-testid="retryHistory"]').exists()).toBe(true);
    await view.get('.row').trigger('click');
    expect(view.emitted('setRecipient')).toEqual([['bob']]);
    view.unmount();
  });

  it('keeps wallet requests separate when an old failure arrives before a new empty result', async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    fixture.fetch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const view = open();
    fixture.wallet.address = 'other';
    await flushPromises();
    first.reject(new Error('old failure'));
    await flushPromises();
    expect(view.find('[data-testid="retryHistory"]').exists()).toBe(false);
    expect(view.find('[data-testid="noHistory"]').exists()).toBe(false);
    second.resolve();
    await flushPromises();
    expect(view.find('[data-testid="noHistory"]').exists()).toBe(true);
    view.unmount();
  });

  it('bounds the wait for balances and retries the current wallet when its snapshot arrives', async () => {
    vi.useFakeTimers();
    fixture.balances.isBalanceLoading = true;
    const view = open();
    try {
      await vi.advanceTimersByTimeAsync(20_000);
      fixture.wallet.address = 'other';
      await vi.advanceTimersByTimeAsync(10_001);
      expect(view.find('[data-testid="retryHistory"]').exists()).toBe(false);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(view.find('[data-testid="noHistory"]').exists()).toBe(false);
      const retry = view.get('[data-testid="retryHistory"]');
      await retry.trigger('click');
      await vi.dynamicImportSettled();
      expect(fixture.refresh).toHaveBeenCalledOnce();
      expect(fixture.fetch).not.toHaveBeenCalled();
      expect(retry.attributes('disabled')).toBeDefined();
      fixture.balances.isBalanceLoading = false;
      await vi.advanceTimersByTimeAsync(30_001);
      expect(fixture.fetch).toHaveBeenCalledOnce();
      expect(view.find('[data-testid="retryHistory"]').exists()).toBe(false);
      expect(view.find('[data-testid="noHistory"]').exists()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it('stops waiting on unmount and lets a failed balance retry be tried again', async () => {
    vi.useFakeTimers();
    fixture.balances.isBalanceLoading = true;
    fixture.refresh.mockRejectedValueOnce(new Error('unavailable'));
    const view = open();
    try {
      await vi.advanceTimersByTimeAsync(30_001);
      const retry = view.get('[data-testid="retryHistory"]');
      await retry.trigger('click');
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(1);
      expect(retry.attributes('disabled')).toBeUndefined();
      await retry.trigger('click');
      await vi.dynamicImportSettled();
      expect(fixture.refresh).toHaveBeenCalledTimes(2);
      view.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers a retry for a stalled provider and dismisses the error when its page arrives', async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<void>();
    const page = reactive<{ current?: { timestamp: number; nodes: never[] } }>({});
    fixture.history.mockImplementation(() => page.current);
    fixture.fetch.mockReturnValueOnce(pending.promise);
    const view = open();
    try {
      await vi.advanceTimersByTimeAsync(30_001);
      expect(view.find('[data-testid="retryHistory"]').exists()).toBe(true);
      expect(view.find('[data-testid="noHistory"]').exists()).toBe(false);
      page.current = { timestamp: Date.now(), nodes: [] };
      pending.resolve();
      await vi.advanceTimersByTimeAsync(1);
      expect(view.find('[data-testid="retryHistory"]').exists()).toBe(false);
      expect(view.find('[data-testid="noHistory"]').exists()).toBe(true);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it('keeps different non-BMP contact initials intact', async () => {
    fixture.stored.mockResolvedValue({ addressBook: { Polkadot: [
      { name: '𠮷田', address: 'yoshida' }, { name: '𠮟', address: 'other' },
    ] } });
    const view = open();
    await flushPromises();
    expect(view.findAll('[data-testid="labelKey"]').map(el => el.text()).sort()).toEqual(['𠮟', '𠮷'].sort());
    view.unmount();
  });

  it('opens the contact editor without also selecting the recipient or closing history', async () => {
    fixture.history.mockReturnValue({ nodes: [{ address: 'alice', transfer: { from: 'alice', to: 'bob' } }] });
    const wrapper = open();
    await flushPromises();
    await wrapper.get('[data-testid="setAddress"]').trigger('click');
    expect(wrapper.emitted('toggleEditBook')).toEqual([['bob']]);
    expect(wrapper.emitted('setRecipient')).toBeUndefined();
    expect(wrapper.emitted('toggleHistoryBookVisibility')).toBeUndefined();
    await wrapper.get('.row').trigger('click');
    expect(wrapper.emitted('setRecipient')).toEqual([['bob']]);
    expect(wrapper.emitted('toggleHistoryBookVisibility')).toEqual([[]]);
    wrapper.unmount();
  });

  it('refreshes an expired history even when cached recipients are visible', async () => {
    fixture.history.mockReturnValue({ timestamp: Date.now() - 60_000, nodes: [
      { address: 'alice', transfer: { from: 'alice', to: 'bob' } },
    ] });
    const wrapper = open();
    await flushPromises();
    expect(wrapper.findAll('.row')).toHaveLength(1);
    expect(fixture.fetch).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  it('reloads for the network prop and wallet even when the token id is unchanged', async () => {
    const wrapper = open();
    await flushPromises();
    await wrapper.setProps({ network: 'Polkadot AssetHub' });
    fixture.wallet.address = 'second';
    await flushPromises();
    expect(fixture.fetch.mock.calls.map(([request]) => request.networkName)).toEqual([
      'Polkadot', 'Polkadot AssetHub', 'Polkadot AssetHub',
    ]);
    wrapper.unmount();
  });

  it('filters self transfers from recent TON recipients and refreshes stale suggestions', async () => {
    fixture.wallet.isTon = true;
    fixture.history.mockReturnValue({ stale: true, nodes: [
      { method: 'swap', from: 'wallet', to: 'pool', isOutEvent: true, success: true },
      { method: 'transfer', from: 'wallet', to: 'wallet', isOutEvent: true, success: true },
      { method: 'transfer', from: 'wallet', to: 'other', isOutEvent: true, success: true },
    ] });
    const wrapper = open();
    await flushPromises();
    expect(wrapper.findAll('.row')).toHaveLength(1);
    expect(fixture.fetch).toHaveBeenCalledOnce();
    await wrapper.get('.row').trigger('click');
    expect(wrapper.emitted('setRecipient')).toEqual([['other']]);
    wrapper.unmount();
  });

  it('uses the selected account for blank owners and checks nested success', async () => {
    fixture.history.mockReturnValue({ timestamp: Date.now(), nodes: [
      { address: '', transfer: { from: 'alice', to: 'bob' }, extrinsic: { success: false } },
      { address: '', transfer: { from: 'alice', to: 'pending' }, extrinsic: { success: null } },
      { address: '', transfer: { from: 'stranger', to: 'other' } },
      { address: '', transfer: { from: 'alice', to: 'carol' } },
    ] });
    const wrapper = open();
    await flushPromises();
    expect(fixture.fetch).not.toHaveBeenCalled();
    expect(wrapper.findAll('.row')).toHaveLength(1);
    await wrapper.get('.row').trigger('click');
    expect(wrapper.emitted('setRecipient')).toEqual([['carol']]);
    wrapper.unmount();
  });

  it('never offers an incoming receipt, a rejected transfer or an empty destination as a recent recipient', async () => {
    fixture.history.mockReturnValue({ nodes: [
      { address: 'alice', transfer: { from: 'bob', to: 'alice' } },
      { address: 'alice', transfer: { from: 'alice', to: '' } },
      { address: 'alice', success: false, transfer: { from: 'alice', to: 'rejected' } },
      { address: 'alice', transfer: { from: 'alice', to: 'carol' } },
    ] });
    const wrapper = open();
    await flushPromises();
    expect(wrapper.findAll('.row')).toHaveLength(1);
    await wrapper.get('.row').trigger('click');
    expect(wrapper.emitted('setRecipient')).toEqual([['carol']]);
    wrapper.unmount();
  });
});
