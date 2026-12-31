import { encodeAddress } from '@polkadot/util-crypto';
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h, KeepAlive, reactive, ref } from 'vue';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { NETWORK_STATUS } from '@extension-base/api/types/networks';
import SwapForm from '@/screens/polkaswap/swap/SwapForm.vue';
import { SORA_NETWORK_NAME, SORA_XOR_ASSET_ID, SORA_VAL_ASSET_ID } from '@/consts/sora';
import { MarketType } from '@/interfaces';
const receipt = vi.hoisted(() => ({ read: vi.fn(), copy: vi.fn(), status: vi.fn() }));
vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: receipt.read } }));
vi.mock('@/helpers', async original => ({ ...await original<typeof import('@/helpers')>(), setClipboard: receipt.copy }));
const boundary = vi.hoisted(() => ({ accounts: null as any, networks: null as any, extension: null as any, quote: vi.fn() }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => boundary.accounts }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => boundary.networks }));
vi.mock('@/stores/extension', () => ({ useExtensionStore: () => boundary.extension }));
vi.mock('@/extension/messaging', () => ({ checkSwap: boundary.quote, swapReceiptStatus: receipt.status }));
vi.mock('@/screens/polkaswap/swap/SwapPreview.vue', () => ({ default: { name: 'SwapPreview', template: '<div />' } }));
vi.mock('@/screens/polkaswap/PolkaswapAlert.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/polkaswap/swap/SwapInfo.vue', () => ({ default: { name: 'SwapInfo', template: '<div />' } }));
vi.mock('@/screens/polkaswap/PolkaswapSettings.vue', () => ({ default: { name: 'PolkaswapSettings', template: '<div />' } }));
vi.mock('@/screens/polkaswap/PolkaswapSettingsHeader.vue', () => ({ default: { name: 'PolkaswapSettingsHeader', template: '<div />' } }));
vi.mock('@/screens/wallet&asset/ConfirmationPasswordPopup.vue', () => ({ default: { name: 'ConfirmationPasswordPopup', props: ['tx', 'currency', 'amount', 'value'], template: '<div />' } }));
vi.mock('@/screens/polkaswap/swap/Disclaimer.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/pools/PoolsBanner.vue', () => ({ default: { template: '<div />' } }));
const wrappers: VueWrapper[] = [];
const balance = (groupId: string, symbol: string, transferable: string) => ({ groupId, symbol, priceId: groupId, relayChain: SORA_NETWORK_NAME, icon: '/asset.svg', tokenName: symbol, balances: [{ id: groupId, name: SORA_NETWORK_NAME, symbol, transferable, total: transferable, precision: 18, isUtility: symbol === 'xor', existentialDeposit: '0' }] });
const quote = (amountA = '1', amountB = '2') => ({ amountA, amountB, AToB: '2', BToA: '0.5', minMaxValue: '1.99', route: 'XOR → VAL', swapOptions: { amountA, amountB, assetAId: SORA_XOR_ASSET_ID, assetBId: SORA_VAL_ASSET_ID } });
const deferred = () => { let resolve!: (value: ReturnType<typeof quote>) => void; let reject!: (error: Error) => void; const promise = new Promise<ReturnType<typeof quote>>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
beforeEach(() => {
  receipt.read.mockReset().mockResolvedValue({});
  receipt.copy.mockReset();
  receipt.status.mockReset();
  vi.useFakeTimers(); boundary.quote.mockReset().mockResolvedValue(quote());
  boundary.accounts = reactive({ accounts: [{ address: 'alice' }], selectedWallet: { address: 'alice' }, fiatSymbol: '$', showPolkaswapAlert: false, balances: [balance(SORA_XOR_ASSET_ID, 'xor', '10'), balance(SORA_VAL_ASSET_ID, 'val', '20')] });
  // Both assets have a trusted registry price (priced as the portfolio prices them; tests/unit/swap-pool-price.spec.ts).
  boundary.networks = reactive({ allNetworks: [{ name: SORA_NETWORK_NAME, active: true, disabled: false, networkStatus: NETWORK_STATUS.CONNECTED, assets: [{ id: SORA_XOR_ASSET_ID, priceId: 'sora', isUtility: true }, { id: SORA_VAL_ASSET_ID, priceId: 'sora-validator-token' }] }], soraFees: { Swap: '0.01' }, assetsPrice: { tokenPriceMap: { sora: 2, 'sora-validator-token': 2 } } });
  boundary.extension = reactive({ features: { actions: { polkaswap: true } } });
});
afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()); vi.clearAllTimers(); vi.useRealTimers(); });
function form(params: Record<string, string> = {}, cached = false) {
  const back = vi.fn();
  const active = ref(true);
  const component = cached ? defineComponent({
    setup: () => () => h(KeepAlive, null, { default: () => active.value ? h(SwapForm) : h('div') }),
  }) : SwapForm;
  const root = shallowMount(component, { global: { renderStubDefaultSlot: true,
    mocks: { $t: (key: string) => key, $n: (value: number) => String(value), $route: { params, query: {} }, $router: { back } },
    stubs: { SwapForm: false, KeepAlive: false, Icon: true, AboveForm: { template: '<div><slot name="header"/><slot /></div>' }, Scroll: { template: '<div><slot /></div>' }, FButton: { props: ['disabled', 'text'], template: '<button :disabled="disabled">{{ text }}</button>' }, SelectInput: { name: 'SelectInput', inheritAttrs: false, props: ['amount', 'asset', 'totalAmount'], template: '<input :value="amount" @input="$emit(\'update:amount\', $event.target.value)" />' }, SelectPopup: { name: 'SelectPopup', props: ['options'], template: '<div />' } },
  } });
  const wrapper = cached ? root.getComponent(SwapForm) : root;
  wrappers.push(root);
  return { wrapper, vm: wrapper.vm as any, back, active };
}
async function ready(cached = false) { const context = form({}, cached); await context.wrapper.setData({ receiveAssetId: SORA_VAL_ASSET_ID }); return context; }

describe('swap receipt recovery', () => {
  const key = new Uint8Array(32).fill(7);
  const walletAddress = encodeAddress(key, 42);
  const genesis = '19'.repeat(32);
  const hash = 'bc'.repeat(32);
  const request = { walletAddress, genesis, hash };
  const recordKey = JSON.stringify([genesis, encodeAddress(key, 69)]);
  function stored(status?: string, savedHash = hash) {
    const block = status && status !== 'review' ? 56 : undefined;
    return { pendingSoraSwaps: { [recordKey]: { hash: savedHash, nonce: 1, expiresAt: 70, status, block } } };
  }
  beforeEach(() => {
    boundary.accounts.selectedWallet.address = walletAddress;
    boundary.accounts.accounts[0].address = walletAddress;
    boundary.networks.allNetworks[0].chainId = '0x' + genesis;
    receipt.read.mockResolvedValue(stored());
  });

  it('checks only the saved hash and guards repeated taps until a separate acknowledgment', async () => {
    let done!: (value: string) => void;
    receipt.status.mockReturnValueOnce(new Promise<string>(resolve => { done = resolve; }));
    const { wrapper, vm } = await ready();
    await flushPromises();
    await vm.updateSendAmount('1');
    await vm.proceed();
    expect(vm.step).toBe(1);
    expect(vm.buttonPreviewDisabled).toBe(true);
    expect(wrapper.find('[data-testid="acknowledgeSwapReceipt"]').exists()).toBe(false);
    const button = wrapper.get('[data-testid="checkSwapReceipt"]');
    await button.trigger('click');
    await vm.updateSwapReceipt(false);
    expect(button.attributes('disabled')).toBeDefined();
    expect(receipt.status).toHaveBeenCalledExactlyOnceWith(request);
    expect(boundary.quote).not.toHaveBeenCalled();
    done('succeeded');
    await flushPromises();
    expect(wrapper.get('[role="status"]').text()).toBe('swapProgress.swapSucceeded');
    expect(wrapper.find('[data-testid="checkSwapReceipt"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="acknowledgeSwapReceipt"]').text()).toBe('swapProgress.done');
    receipt.status.mockResolvedValueOnce('cleared');
    receipt.read.mockResolvedValue({});
    await wrapper.get('[data-testid="acknowledgeSwapReceipt"]').trigger('click');
    await flushPromises();
    expect(receipt.status).toHaveBeenLastCalledWith({ ...request, acknowledge: 'succeeded' });
    expect(wrapper.find('[data-testid="previousSwap"]').exists()).toBe(false);
    expect(vm.sendAmount).toBe('');
    expect(vm.receiveAmount).toBe('');
    expect(vm.quoteReady).toBe(false);
    await vm.proceed();
    expect(vm.step).toBe(1);
    expect(vm.showConfirmationPasswordPopup).toBe(false);
    await vm.updateSendAmount('1');
    await vm.proceed();
    expect(vm.step).toBe(2);
    expect(vm.showConfirmationPasswordPopup).toBe(false);
  });

  it.each([
    ['succeeded', 'swapProgress.swapSucceeded'], ['failed', 'swapProgress.dispatchFailed'],
    ['included', 'swapProgress.includedUnknown'], ['review', 'swapProgress.reviewPrevious'],
  ])('shows a restored %s status offline and binds acknowledgment to that result', async (status, message) => {
    receipt.read.mockResolvedValue(stored(status));
    boundary.networks.allNetworks[0].networkStatus = NETWORK_STATUS.DISCONNECTED;
    const { wrapper } = form();
    await flushPromises();
    expect(wrapper.get('[role="status"]').text()).toBe(message);
    const manual = status === 'review' || status === 'included';
    expect(wrapper.find('[data-testid="checkSwapReceipt"]').exists()).toBe(manual);
    const acknowledge = wrapper.get('[data-testid="acknowledgeSwapReceipt"]');
    expect(acknowledge.text()).toBe(manual ? 'swapProgress.checkedHistory' : 'swapProgress.done');
    expect(receipt.status).not.toHaveBeenCalled();
    receipt.status.mockResolvedValueOnce('changed');
    receipt.read.mockResolvedValue(stored(undefined, 'de'.repeat(32)));
    await acknowledge.trigger('click');
    await flushPromises();
    expect(receipt.status).toHaveBeenCalledExactlyOnceWith({ ...request, acknowledge: status });
    expect(wrapper.get('[data-testid="previousSwap"]').text()).toContain('de'.repeat(32));
    expect(wrapper.find('[data-testid="acknowledgeSwapReceipt"]').exists()).toBe(false);
  });

  it('keeps a hash after timeout or a missing reply and can recheck inclusion without a quote', async () => {
    let late!: (result: string) => void;
    receipt.status.mockReturnValueOnce(new Promise<string>(resolve => { late = resolve; }))
      .mockResolvedValueOnce(undefined).mockResolvedValueOnce('pending').mockResolvedValueOnce('included')
      .mockResolvedValueOnce('failed');
    const { wrapper } = form();
    await flushPromises();
    const check = wrapper.get('[data-testid="checkSwapReceipt"]');
    await check.trigger('click');
    await vi.advanceTimersByTimeAsync(45_001);
    late('succeeded');
    await flushPromises();
    expect(wrapper.get('[role="status"]').text()).toBe('swapProgress.statusUnavailable');
    for (const status of ['statusUnavailable', 'pendingCheck', 'includedUnknown', 'dispatchFailed']) {
      await check.trigger('click');
      await flushPromises();
      expect(wrapper.get('[role="status"]').text()).toBe('swapProgress.' + status);
      expect(wrapper.get('[data-testid="previousSwap"]').text()).toContain(hash);
      expect(wrapper.find('[data-testid="acknowledgeSwapReceipt"]').exists())
        .toBe(status === 'includedUnknown' || status === 'dispatchFailed');
    }
    expect(boundary.quote).not.toHaveBeenCalled();
  });

  it.each(['wallet', 'network', 'deactivate'])('ignores a delayed check after %s changes', async context => {
    let done!: (value: string) => void;
    receipt.status.mockReturnValueOnce(new Promise<string>(resolve => { done = resolve; }));
    const { wrapper, active, vm } = form({}, true);
    await flushPromises();
    await wrapper.get('[data-testid="checkSwapReceipt"]').trigger('click');
    if (context === 'wallet') boundary.accounts.selectedWallet.address = encodeAddress(new Uint8Array(32).fill(8), 42);
    if (context === 'network') boundary.networks.allNetworks[0].chainId = '12'.repeat(32);
    if (context === 'deactivate') active.value = false;
    await flushPromises();
    done('succeeded');
    await flushPromises();
    expect(vm.receiptStatus).toBeUndefined();
    expect(vm.showConfirmationPasswordPopup).toBe(false);
    if (context !== 'deactivate') expect(vm.previousSwapHash).toBe('');
  });

  it('keeps preview blocked when local recovery storage fails and retries the local read first', async () => {
    receipt.read.mockRejectedValueOnce(new Error('offline'));
    const { wrapper, vm } = form();
    await flushPromises();
    expect(vm.buttonPreviewDisabled).toBe(true);
    expect(wrapper.get('[role="status"]').text()).toBe('swapProgress.statusUnavailable');
    expect(wrapper.find('[data-testid="copySwapReceipt"]').exists()).toBe(false);
    await wrapper.get('[data-testid="checkSwapReceipt"]').trigger('click');
    await flushPromises();
    expect(receipt.status).not.toHaveBeenCalled();
    expect(wrapper.get('[data-testid="previousSwap"]').text()).toContain(hash);
  });
});

describe('swap form quoting and confirmation', () => {
  it('offers the saved hash without a connection or quote, then hides it on account change', async () => {
    const key = new Uint8Array(32).fill(7);
    const genesis = '19'.repeat(32);
    const hash = 'bc'.repeat(32);
    const recordKey = JSON.stringify([genesis, encodeAddress(key, 69)]);
    receipt.read.mockResolvedValue({ pendingSoraSwaps: { [recordKey]: { hash, nonce: 1, expiresAt: 70 } } });
    boundary.accounts.selectedWallet.address = encodeAddress(key, 42);
    const network = boundary.networks.allNetworks[0];
    network.chainId = genesis;
    network.networkStatus = NETWORK_STATUS.DISCONNECTED;
    const { wrapper } = form();
    await flushPromises();
    expect(wrapper.get('[data-testid="previousSwap"]').text()).toContain(hash);
    await wrapper.get('[data-testid="copySwapReceipt"]').trigger('click');
    expect(receipt.copy).toHaveBeenCalledExactlyOnceWith(hash);
    expect(boundary.quote).not.toHaveBeenCalled();
    boundary.accounts.selectedWallet.address = encodeAddress(new Uint8Array(32).fill(8), 42);
    await flushPromises();
    expect(wrapper.find('[data-testid="previousSwap"]').exists()).toBe(false);
  });

  it('quotes a user-entered source amount, previews it and requires password confirmation', async () => {
    const { wrapper, vm } = await ready();
    expect(wrapper.get('[data-testid="proceed"]').attributes('disabled')).toBeDefined();
    await wrapper.findAll('input')[0].setValue('1'); await flushPromises();
    expect(boundary.quote).toHaveBeenCalledWith(expect.objectContaining({ amountA: '1', assetAId: SORA_XOR_ASSET_ID, assetBId: SORA_VAL_ASSET_ID, isExchangeB: false }));
    expect(wrapper.findAll('input')[1].element.value).toBe('2');
    expect(wrapper.get('[data-testid="AtoBprice"]').text()).toBe('2 VAL');
    expect(wrapper.get('[data-testid="BtoAprice"]').text()).toBe('0.5 XOR');
    expect(wrapper.get('[data-testid="proceed"]').attributes('disabled')).toBeUndefined();
    await wrapper.get('[data-testid="proceed"]').trigger('click');
    expect(vm.step).toBe(2);
    await wrapper.get('[data-testid="proceed"]').trigger('click');
    expect(vm.showConfirmationPasswordPopup).toBe(true);
    expect(vm.tx.amountB).toBe('2');
    vm.confirmationPasswordPopupClose(true); await flushPromises();
    expect(vm.step).toBe(1); expect(vm.sendAmount).toBe(''); expect(vm.receiveAmount).toBe('');
    const count = boundary.quote.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(boundary.quote).toHaveBeenCalledTimes(count);
    expect(vm.swapInterval).toBeUndefined();
  });
  it('quotes an exact receive amount and reverses the pair while preserving that amount', async () => {
    const { wrapper, vm } = await ready();
    boundary.quote.mockResolvedValue(quote('1.5', '3'));
    await wrapper.findAll('input')[1].setValue('3'); await flushPromises();
    expect(vm.isExchangeB).toBe(true); expect(vm.sendAmount).toBe('1.5');
    expect(boundary.quote).toHaveBeenLastCalledWith(expect.objectContaining({ isExchangeB: true, amountB: '3' }));
    await wrapper.get('[data-testid="swapAssets"]').trigger('click'); await flushPromises();
    expect(vm.sendAssetId).toBe(SORA_VAL_ASSET_ID); expect(vm.receiveAssetId).toBe(SORA_XOR_ASSET_ID);
    expect(vm.isExchangeB).toBe(false); expect(vm.sendAmount).toBe('3');
  });
  it('uses transferable balance minus the fee for Max', async () => {
    const { vm } = await ready(); vm.setMax(); await flushPromises();
    expect(vm.sendAmount).toBe('9.99');
    expect(boundary.quote).toHaveBeenLastCalledWith(expect.objectContaining({ amountA: '9.99' }));
  });
  it('keeps the full decimal slippage limit and rates when the locale uses grouping', async () => {
    const { wrapper, vm } = await ready();
    boundary.quote.mockResolvedValue({
      ...quote('1', '1234.567890123456789123'),
      minMaxValue: '1228.395050672839505177', AToB: '1234.567890123456789123', BToA: '0.000810000007290000',
    });
    await vm.updateSendAmount('1');
    expect(vm.minMaxAmountCut).toBe('1,228.395050672839505177 VAL');
    expect(wrapper.get('[data-testid="AtoBprice"]').text()).toBe('1,234.567890123456789123 VAL');
    expect(wrapper.get('[data-testid="BtoAprice"]').text()).toBe('0.00081000000729 XOR');
  });
  it('clears the old conversion while waiting for a new amount and does not starve a slow quote', async () => {
    const { vm } = await ready();
    await vm.updateSendAmount('1');
    const pending = deferred();
    boundary.quote.mockReturnValueOnce(pending.promise);
    const updating = vm.updateSendAmount('3');
    expect(vm.receiveAmount).toBe('');
    expect(vm.showSwapInfo).toBe(false);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(boundary.quote).toHaveBeenCalledTimes(2);
    pending.resolve(quote('3', '6'));
    await updating;
    expect(vm.receiveAmount).toBe('6');
    expect(vm.buttonPreviewDisabled).toBe(false);
  });
  it('expires a stalled quote and ignores it when a new quote is already active', async () => {
    const { vm } = await ready();
    const pending = deferred();
    boundary.quote.mockReturnValueOnce(pending.promise);
    const stalled = vm.updateSendAmount('5');
    await vi.advanceTimersByTimeAsync(30_001);
    await stalled;
    expect(vm.buttonPreviewDisabled).toBe(true);
    expect(vm.quoteError).toBe(true);
    await vm.updateSendAmount('1');
    pending.resolve(quote('5', '10'));
    await flushPromises();
    expect(vm.receiveAmount).toBe('2');
    expect(vm.quoteReady).toBe(true);
  });
  it('uses the exact quoted fee for Max and discards it after closing the result', async () => {
    const { vm } = await ready();
    boundary.quote.mockResolvedValue({ ...quote(), networkFee: '0.010000000000000001' });
    await vm.updateSendAmount('1');
    vm.setMax();
    expect(vm.sendAmount).toBe('9.989999999999999999');
    await flushPromises();
    await vm.proceed();
    await vm.proceed();
    boundary.networks.soraFees.Swap = '0.02';
    vm.confirmationPasswordPopupClose(true);
    expect(vm.step).toBe(1);
    expect(vm.fee).toBe('0.02');
    expect(vm.quoteReady).toBe(false);
    expect(vm.review).toBeUndefined();
    boundary.quote.mockResolvedValue({ ...quote(), networkFee: '0.03' });
    await vm.updateSendAmount('1');
    expect(vm.fee).toBe('0.03');
  });
  it('reserves the maximum spend plus XOR fees for a fixed output', async () => {
    const { vm } = await ready();
    boundary.quote.mockResolvedValue({ ...quote('9.98', '20'), minMaxValue: '10.0299' });
    await vm.updateReceiveAmount('20');
    expect(vm.buttonPreviewDisabled).toBe(true);
    boundary.accounts.balances[0].balances[0].transferable = '10.0399';
    expect(vm.buttonPreviewDisabled).toBe(false);
  });
  it('does not use future swap proceeds to cover an unpaid XOR fee', async () => {
    const { vm } = await ready();
    boundary.accounts.balances[0].balances[0].transferable = '0.001';
    vm.sendAssetId = SORA_VAL_ASSET_ID;
    vm.receiveAssetId = SORA_XOR_ASSET_ID;
    await vm.updateSendAmount('1');
    expect(vm.buttonPreviewDisabled).toBe(true);
    expect(vm.buttonText.localeProps.asset).toBe('XOR');
  });
  it('rechecks spendable funds on preview and does not confirm a stale fee', async () => {
    const { vm } = await ready();
    await vm.updateSendAmount('1');
    await vm.proceed();
    boundary.accounts.balances[0].balances[0].transferable = '0.5';
    await vm.proceed();
    expect(vm.showConfirmationPasswordPopup).toBe(false);
    boundary.accounts.balances[0].balances[0].transferable = '10';
    boundary.networks.soraFees.Swap = '0.02';
    await vm.proceed();
    expect(vm.showConfirmationPasswordPopup).toBe(false);
    await flushPromises();
    expect(vm.step).toBe(1);
  });
  it('retains the reviewed fee, wallet, asset and amount while a submitted swap settles', async () => {
    const { vm, wrapper } = await ready();
    boundary.quote.mockResolvedValue({ ...quote(), networkFee: '0.010000000000000001' });
    await vm.updateSendAmount('1');
    await vm.proceed();
    await vm.proceed();
    const popup = wrapper.getComponent({ name: 'ConfirmationPasswordPopup' });
    expect(popup.props('tx')).toMatchObject({ walletAddress: 'alice', approvedMaxFee: '0.010000000000000001', amountA: '1' });
    const tx = popup.props('tx');
    boundary.accounts.balances = [];
    boundary.networks.soraFees.Swap = '0.02';
    await flushPromises();
    expect(vm.showConfirmationPasswordPopup).toBe(true);
    expect(popup.props('tx')).toBe(tx);
    expect(popup.props('currency')).toMatchObject({ symbol: 'xor', groupId: SORA_XOR_ASSET_ID });
    expect(popup.props('amount')).toBe('1');
    expect(popup.props('value')).toBe('2');
  });
  it('discards a quote from a replaced chain even if both networks are connected', async () => {
    boundary.networks.allNetworks[0].chainId = '11'.repeat(32);
    const { vm } = await ready();
    const pending = deferred();
    boundary.quote.mockReturnValueOnce(pending.promise);
    const updating = vm.updateSendAmount('1');
    boundary.networks.allNetworks[0].chainId = '22'.repeat(32);
    pending.resolve(quote());
    await updating;
    expect(vm.quoteReady).toBe(false);
    expect(vm.receiveAmount).toBe('');
    expect(vm.buttonPreviewDisabled).toBe(true);
  });
  it('filters asset choices, excludes the opposite asset, and clears filtering after selection', async () => {
    const { vm } = await ready();
    vm.toggleSelectAssetPopupVisibility('receive'); vm.handlerFilter('vAl');
    expect(vm.optionsCurrency.map((option: any) => option.value)).toEqual([SORA_VAL_ASSET_ID]);
    expect(vm.top).toBe(248); expect(vm.selectPopupValue).toBe(SORA_VAL_ASSET_ID);
    vm.toggleSelectedAsset(SORA_VAL_ASSET_ID);
    expect(vm.showSelectPopup).toBe(false); expect(vm.filterValue).toBe('');
    vm.toggleSelectAssetPopupVisibility('send');
    expect(vm.top).toBe(145); expect(vm.optionsCurrency.map((option: any) => option.value)).toEqual([SORA_XOR_ASSET_ID]);
    vm.toggleSelectAssetPopupVisibility(''); expect(vm.showSelectPopup).toBe(false);
  });
  it('edits, cancels, saves and resets temporary swap settings', async () => {
    const { vm } = await ready();
    vm.toggleSettingsVisibility(); vm.updateSlippage(2); vm.updateMarketType(MarketType.SMART);
    expect(vm.header).toBe('assets.swapSettings'); expect(vm.widthButton).toBe('49%'); expect(vm.buttonPreviewDisabled).toBe(false);
    vm.closeForm(); expect(vm.slippage).toBe(0.5);
    vm.toggleSettingsVisibility(); vm.updateSlippage(3); await vm.proceed();
    expect(vm.slippage).toBe(3); expect(vm.showSettings).toBe(false);
    vm.toggleSettingsVisibility(); vm.resetSettings(); await flushPromises();
    expect(vm.slippage).toBe(0.5); expect(vm.marketType).toBe(MarketType.SMART);
  });
  it.each(['isExternal', 'isInjected', 'isHardware', 'isMobile'])('blocks confirmation for a wallet marked %s', async flag => {
    const { wrapper, vm } = await ready(); await vm.updateSendAmount('1'); await flushPromises();
    boundary.accounts.accounts[0][flag] = true; await flushPromises();
    expect(wrapper.get('[data-testid="polkaswapCapability"]').text()).toContain('signer');
    expect(vm.buttonPreviewDisabled).toBe(true); await vm.proceed(); expect(vm.step).toBe(1);
  });
  it('blocks runtime, feature, disclaimer and absent-asset states', async () => {
    const { vm } = await ready();
    boundary.networks.allNetworks[0].disabled = true;
    boundary.extension.features.actions.polkaswap = false;
    boundary.accounts.showPolkaswapAlert = true;
    boundary.accounts.balances = [];
    expect(vm.capabilityReasons).toEqual(['account', 'runtime', 'assets', 'disclaimer', 'disabled']);
    await vm.checkSwap(); expect(boundary.quote).not.toHaveBeenCalled();
  });
  it('initializes fee-recovery routes and backs out through preview before closing', async () => {
    const { vm, back } = form({ assetId: SORA_VAL_ASSET_ID, restPriceXOR: '0.02' });
    expect(vm.sendAssetId).toBe(SORA_VAL_ASSET_ID); expect(vm.receiveAssetId).toBe(SORA_XOR_ASSET_ID); expect(vm.receiveAmount).toBe('0.02'); expect(vm.isExchangeB).toBe(true);
    vm.step = 2; vm.back(); expect(vm.step).toBe(1); expect(back).not.toHaveBeenCalled();
    vm.back(); expect(back).toHaveBeenCalledTimes(1);
  });
  it('ignores an older quote that resolves after the current amount', async () => {
    const { vm } = await ready(); const old = deferred(), latest = deferred();
    boundary.quote.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    vm.updateSendAmount('1'); vm.updateSendAmount('4');
    latest.resolve(quote('4', '8')); await flushPromises(); old.resolve(quote('1', '2')); await flushPromises();
    expect(vm.sendAmount).toBe('4'); expect(vm.receiveAmount).toBe('8'); expect(vm.tx.amountA).toBe('4');
  });
  it('cancels quoting and invalidates pending responses when the amount is cleared', async () => {
    const { vm } = await ready(); const pending = deferred(); boundary.quote.mockReturnValueOnce(pending.promise);
    vm.updateSendAmount('1'); vm.updateSendAmount('');
    pending.resolve(quote()); await flushPromises();
    expect(vm.receiveAmount).toBe(''); expect(vi.getTimerCount()).toBe(0);
    expect(vm.buttonPreviewDisabled).toBe(true);
  });
  it('blocks confirmation while a replacement quote is pending, handles failure, and recovers', async () => {
    const { vm } = await ready(); await vm.updateSendAmount('1');
    const pending = deferred(); boundary.quote.mockReturnValueOnce(pending.promise);
    const updating = vm.updateSendAmount('3');
    expect(vm.buttonPreviewDisabled).toBe(true); await vm.proceed(); expect(vm.step).toBe(1);
    pending.reject(new Error('RPC unavailable')); await updating;
    expect(vm.buttonText).toBe('common.estimateFeeError'); expect(vm.receiveAmount).toBe('');
    expect(vm.buttonPreviewDisabled).toBe(true); expect(vm.tx).toEqual({});
    await vm.updateSendAmount('2');
    expect(vm.quoteReady).toBe(true); expect(vm.buttonPreviewDisabled).toBe(false);
  });
  it('refreshes quotes periodically but never replaces the amount being reviewed', async () => {
    const { vm } = await ready(); await vm.updateSendAmount('1');
    await vi.advanceTimersByTimeAsync(10_000); expect(boundary.quote).toHaveBeenCalledTimes(2);
    await vm.proceed(); expect(vm.step).toBe(2);
    const approved = vm.tx;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(boundary.quote).toHaveBeenCalledTimes(2); expect(vm.tx).toBe(approved);
    vm.back(); await flushPromises();
    expect(boundary.quote).toHaveBeenCalledTimes(3);
  });
  it('invalidates the old account quote and closes confirmation when the wallet changes', async () => {
    const { vm } = await ready(); const pending = deferred(); boundary.quote.mockReturnValueOnce(pending.promise);
    vm.updateSendAmount('1'); boundary.accounts.selectedWallet.address = 'bob'; await flushPromises();
    pending.resolve(quote()); await flushPromises();
    expect(vm.receiveAmount).toBe(''); expect(vm.quoteReady).toBe(false); expect(vm.step).toBe(1);
    expect(vm.showConfirmationPasswordPopup).toBe(false); expect(vm.swapInterval).toBeUndefined();
  });
  it('refreshes the retained amount when returning to the cached swap screen', async () => {
    const { vm, active } = await ready(true); await vm.updateSendAmount('1');
    active.value = false; await flushPromises();
    const pending = deferred(); boundary.quote.mockReturnValueOnce(pending.promise);
    active.value = true; await flushPromises();
    expect(vm.sendAmount).toBe('1'); expect(boundary.quote).toHaveBeenCalledTimes(2);
    expect(vm.quotePending).toBe(true); expect(vm.buttonPreviewDisabled).toBe(true);
    pending.resolve(quote('1', '3')); await flushPromises();
    expect(vm.receiveAmount).toBe('3'); expect(vm.quoteReady).toBe(true);
    expect(vm.buttonPreviewDisabled).toBe(false); expect(vi.getTimerCount()).toBe(1);
  });
  it('requires a fresh preview after the network reconnects during confirmation', async () => {
    const { vm } = await ready(); await vm.updateSendAmount('1');
    await vm.proceed(); await vm.proceed();
    boundary.networks.allNetworks[0].networkStatus = NETWORK_STATUS.DISCONNECTED;
    await flushPromises();
    expect(vm.showConfirmationPasswordPopup).toBe(false); expect(vm.step).toBe(1);
    const pending = deferred(); boundary.quote.mockReturnValueOnce(pending.promise);
    boundary.networks.allNetworks[0].networkStatus = NETWORK_STATUS.CONNECTED;
    await flushPromises();
    expect(boundary.quote).toHaveBeenCalledTimes(2); expect(vm.quotePending).toBe(true);
    expect(vm.buttonPreviewDisabled).toBe(true);
    pending.resolve(quote('1', '3')); await flushPromises();
    expect(vm.step).toBe(1); expect(vm.receiveAmount).toBe('3');
    expect(vm.showConfirmationPasswordPopup).toBe(false);
    await vm.proceed(); expect(vm.step).toBe(2);
  });
  it('waits for activation before restarting quotes after a background reconnect', async () => {
    const { vm, active } = await ready(true); await vm.updateSendAmount('1');
    active.value = false; await flushPromises();
    boundary.networks.allNetworks[0].networkStatus = NETWORK_STATUS.DISCONNECTED;
    await flushPromises();
    boundary.networks.allNetworks[0].networkStatus = NETWORK_STATUS.CONNECTED;
    await flushPromises();
    expect(boundary.quote).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
    active.value = true; await flushPromises();
    expect(boundary.quote).toHaveBeenCalledTimes(2); expect(vm.quoteReady).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
  });
  it('releases refresh timers and prevents late state changes on unmount', async () => {
    const { wrapper, vm } = await ready(); const pending = deferred(); boundary.quote.mockReturnValueOnce(pending.promise);
    vm.updateSendAmount('1'); wrapper.unmount(); pending.resolve(quote()); await flushPromises();
    expect(vi.getTimerCount()).toBe(0); expect(vm.receiveAmount).toBe('');
  });
});
