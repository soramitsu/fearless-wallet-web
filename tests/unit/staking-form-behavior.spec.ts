import { encodeAddress } from '@polkadot/util-crypto';
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils';
import { reactive } from 'vue';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import MainStakingForm from '@/screens/staking/myStake/stakingForms/MainStakingForm.vue';
import { SORA_NETWORK_NAME, SORA_XOR_ASSET_ID } from '@/consts/sora';
const boundary = vi.hoisted(() => ({ accounts: null as any, networks: null as any, staking: null as any, controller: vi.fn(), balance: vi.fn(), clipboard: vi.fn() }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => boundary.accounts }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => boundary.networks }));
vi.mock('@/stores/staking', () => ({ useStakingStore: () => boundary.staking }));
vi.mock('@/extension/messaging', () => ({ checkController: boundary.controller, fetchBalance: boundary.balance }));
vi.mock('@/util/BaseApi', () => ({ default: { validateAddress: (address: string) => address.startsWith('valid-') || address === bob, formatAddress: ({ address }: { address: string }) => address } }));
vi.mock('@/helpers', async original => ({ ...await original<any>(), getClipboard: () => '', readClipboard: boundary.clipboard }));
vi.mock('@/screens/staking/myStake/stakingForms/WithdrawUnbonded.vue', () => ({ default: { name: 'WithdrawUnbonded', template: '<div><slot /></div>' } }));
vi.mock('@/screens/staking/myStake/stakingForms/Unbond.vue', () => ({ default: { name: 'Unbond', template: '<div><slot /></div>' } }));
vi.mock('@/screens/staking/myStake/stakingForms/Rebond.vue', () => ({ default: { name: 'Rebond', template: '<div><slot /></div>' } }));
vi.mock('@/screens/staking/myStake/stakingForms/BondExtra.vue', () => ({ default: { name: 'BondExtra', template: '<div><slot /></div>' } }));
vi.mock('@/screens/staking/myStake/stakingForms/ControllerAccount.vue', () => ({ default: { name: 'ControllerAccount', template: '<div><slot /></div>' } }));
vi.mock('@/screens/staking/myStake/stakingForms/Payee.vue', () => ({ default: { name: 'Payee', template: '<div><slot /></div>' } }));
vi.mock('@/screens/wallet&asset/ConfirmationPasswordPopup.vue', () => ({
  default: { name: 'ConfirmationPasswordPopup', props: ['amount', 'fee', 'tx', 'currency', 'extrinsicType'], template: '<div />' },
}));
vi.mock('@/screens/wallet&asset/EditAddressBook.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/wallet&asset/HistoryBook.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/main/WalletInfo.vue', () => ({ default: { template: '<div />' } }));
const stash = (balance: string) => ({ balance, network: SORA_NETWORK_NAME, assetId: SORA_XOR_ASSET_ID });
const bob = encodeAddress(new Uint8Array(32).fill(3), 69);
const wrappers: VueWrapper[] = [];
beforeEach(() => {
  boundary.controller.mockReset().mockResolvedValue(true); boundary.balance.mockReset().mockResolvedValue([stash('4')]); boundary.clipboard.mockReset().mockResolvedValue('valid-clipboard');
  boundary.accounts = reactive({ selectedWallet: { name: 'Alice', address: 'alice' }, acountsEcosystem: [], allAcountsEcosystem: [{ name: 'Bob', address: bob }] });
  boundary.networks = reactive({ getNetwork: () => ({ ecosystem: 'substrate', chainId: 'sora', addressPrefix: 69 }), getAssetPrice: () => ({ price: 2 }), soraFees: { StakingBondExtra: '0.1', StakingRebond: '0.2', StakingUnbond: '0.3', StakingSetController: '0.4', StakingWithdrawUnbonded: '0.5', StakingSetPayee: '0.6' } });
  boundary.staking = { getMyStakingInfo: vi.fn().mockResolvedValue(undefined) };
});
afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()); vi.restoreAllMocks(); });
async function form(type = 'bondExtra', network: Record<string, any> = {}) {
  const currency = { groupId: SORA_XOR_ASSET_ID, symbol: 'xor', priceId: 'xor', balances: [{ name: SORA_NETWORK_NAME, transferable: '10', precision: 18, isUtility: true, existentialDeposit: '0' }] };
  const stakingNetwork = { network: SORA_NETWORK_NAME, transferableAmount: '10', activeStake: '30', unbond: { sum: '12', unlocking: [{ value: '5' }, { value: '7' }] }, redeemAmount: '8', isController: false, stashAddress: 'stash', ...network };
  const wrapper = shallowMount(MainStakingForm, { props: { type, stakingCurrency: currency, stakingNetwork }, global: { renderStubDefaultSlot: true, mocks: { $t: (key: string) => key }, stubs: {
    AboveForm: { template: '<div><slot /></div>' }, Scroll: { template: '<div><slot /></div>' }, FInput: true,
    SelectInput: { name: 'SelectInput', props: ['amount', 'readonly'], inheritAttrs: false, template: `<input :value="amount" :readonly="readonly" @input="$emit('update:amount', $event.target.value)" />` },
    FButton: { props: ['disabled', 'text'], template: '<button :disabled="disabled">{{ text }}</button>' }, BadgeButton: true,
  } } });
  wrappers.push(wrapper); await flushPromises(); return { wrapper, vm: wrapper.vm as any, currency };
}
const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
describe('staking management form', () => {
  it('keeps the submitted redemption and its fee until close, then uses the refreshed quote', async () => {
    const { wrapper, vm } = await form('redeem');
    const receipt = () => wrapper.getComponent({ name: 'ConfirmationPasswordPopup' });
    await wrapper.get('[data-testid="confirmBtn"]').trigger('click');
    const first = receipt().element;
    boundary.networks.soraFees.StakingWithdrawUnbonded = '0';
    await wrapper.setProps({ stakingNetwork: { ...wrapper.props('stakingNetwork'), redeemAmount: '3' } });
    expect(vm.amount).toBe('3');
    expect(receipt().element).toBe(first);
    expect(receipt().props()).toMatchObject({ amount: '8', fee: '0.5', tx: { amount: '8', from: 'alice' }, extrinsicType: 'redeem' });
    receipt().vm.$emit('close', false);
    await flushPromises();
    expect(vm.confirmBtnDisabled).toBe(true);
    boundary.networks.soraFees.StakingWithdrawUnbonded = '0.4';
    await flushPromises();
    await wrapper.get('[data-testid="confirmBtn"]').trigger('click');
    expect(receipt().props()).toMatchObject({ amount: '3', fee: '0.4', tx: { amount: '3' } });
  });

  it('allows the exact XOR fee for an unbond but never borrows even one unit from locked stake', async () => {
    const { wrapper, vm, currency } = await form('unbond');
    vm.updateAmount('1');
    const fund = (transferable: string, isUtility = true) => wrapper.setProps({
      stakingCurrency: { ...currency, balances: [{ ...currency.balances[0], transferable, isUtility }] },
    });
    await fund('0.299999999999999999');
    expect(vm.confirmBtnDisabled).toBe(true);
    await fund('50', false);
    expect(vm.confirmBtnDisabled).toBe(true);
    await fund('0.3');
    expect(vm.confirmBtnDisabled).toBe(false);
  });

  it('keeps the active stash available for a controller change and rejects a stale choice', async () => {
    const { vm } = await form('setController');
    vm.confirm();
    vm.updateControllerAddress('valid-existing');
    const wallets = boundary.accounts.allAcountsEcosystem;
    wallets[0].active = true;
    wallets.push({ name: 'Wrong chain', address: bob, isMobile: true, chains: ['1'] },
      { name: 'No SS58', address: '0x' + 'ab'.repeat(20), walletEcosystem: 'evm' });
    vm.toggleMyWalletsVisibility();
    expect(vm.recipientWallets).toHaveLength(1);
    const [choice] = vm.recipientWallets;
    wallets.shift();
    vm.setWallet(choice);
    await flushPromises();
    expect(vm.showMyWallets).toBe(false);
    expect(vm.showMyWalletsButton).toBe(false);
    expect(vm.controllerAddress).toBe('valid-existing');
  });

  it('redeems unlocked stake even when liquid funds only cover the fee and follows changes to the unlocked amount', async () => {
    const { wrapper, vm, currency } = await form('redeem', { redeemAmount: '25' });
    expect(vm.amount).toBe('25');
    expect(vm.confirmBtnDisabled).toBe(false);
    await wrapper.setProps({ stakingNetwork: { ...wrapper.props('stakingNetwork'), redeemAmount: '17' } });
    expect(vm.tx.amount).toBe('17');
    await wrapper.setProps({ stakingCurrency: { ...currency, balances: [{ ...currency.balances[0], transferable: '0.1' }] } });
    expect(vm.confirmBtnDisabled).toBe(true);
    await wrapper.setProps({ stakingNetwork: { ...wrapper.props('stakingNetwork'), redeemAmount: '0' }, stakingCurrency: currency });
    expect(vm.confirmBtnDisabled).toBe(true);
  });

  it.each(['unbond', 'rebond', 'redeem', 'setPayee'])('uses the selected controller to cover %s fees', async type => {
    boundary.balance.mockResolvedValueOnce([{ ...stash('500'), assetId: 'VAL' }, stash('0.01')]);
    const { wrapper, vm, currency } = await form(type, { isController: true });
    if (type === 'unbond') vm.updateAmount('1');
    if (type === 'setPayee') {
      vm.confirm();
      vm.setRecipient('valid-payee');
    }
    expect(vm.confirmBtnDisabled).toBe(false);
    expect(boundary.balance).not.toHaveBeenCalled();
    const poor = { ...currency.balances[0], transferable: '0.01' };
    await wrapper.setProps({ stakingCurrency: { ...currency, balances: [{ ...poor, name: 'another', transferable: '500' }, poor] } });
    vm.confirm();
    expect(vm.showConfirmationPasswordPopup).toBe(false);
    expect(vm.confirmBtnDisabled).toBe(true);
    await wrapper.setProps({ stakingCurrency: currency });
    expect(vm.confirmBtnDisabled).toBe(false);
  });

  it('checks the selected balance immediately across controller and stash changes', async () => {
    const { wrapper, vm, currency } = await form('unbond', { isController: true });
    vm.updateAmount('1');
    boundary.accounts.selectedWallet.address = 'other-controller';
    await wrapper.setProps({ stakingNetwork: { ...wrapper.props('stakingNetwork'), stashAddress: 'other' },
      stakingCurrency: { ...currency, balances: [{ ...currency.balances[0], transferable: '0' }] } });
    expect(vm.confirmBtnDisabled).toBe(true);
    boundary.accounts.selectedWallet.address = 'alice';
    await wrapper.setProps({ stakingNetwork: { ...wrapper.props('stakingNetwork'), stashAddress: 'stash' }, stakingCurrency: currency });
    expect(vm.confirmBtnDisabled).toBe(false);
    expect(boundary.balance).not.toHaveBeenCalled();
  });

  it('highlights the controller selection independently of the payee', async () => {
    const { vm } = await form('setController');
    vm.confirm();
    vm.updateControllerAddress(bob);
    expect(vm.getStatusWallet(bob)).toBe(true);
    expect(vm.getStatusWallet('valid-another')).toBe(false);
  });

  it.each(['setController', 'setPayee'])('does not replace a newer %s selection with delayed clipboard data', async type => {
    const { vm } = await form(type);
    vm.confirm();
    const pending = deferred<string>();
    boundary.clipboard.mockReturnValueOnce(pending.promise);
    const paste = vm.paste();
    vm.setRecipient('valid-replacement');
    pending.resolve('valid-stale');
    await paste;
    expect(vm.tx[type === 'setPayee' ? 'payee' : 'controllerAddress']).toBe('valid-replacement');
    boundary.clipboard.mockResolvedValueOnce(' valid-new\n');
    await vm.paste();
    expect(vm.tx[type === 'setPayee' ? 'payee' : 'controllerAddress']).toBe('valid-new');
  });

  it('blocks confirmation for negative fee quotes', async () => {
    const { vm } = await form('bondExtra');
    vm.updateAmount('1');
    boundary.networks.soraFees.StakingBondExtra = '-1';
    vm.confirm();
    expect(vm.showConfirmationPasswordPopup).toBe(false);
  });

  it.each([['bondExtra', '0.1', '9.9'], ['unbond', '0.3', '30'], ['rebond', '0.2', '12'], ['redeem', '0.5', '8']])('respects %s balances, fee and Max semantics', async (type, fee, maximum) => {
    const { wrapper, vm } = await form(type);
    expect(vm.fee).toBe(fee); expect(vm.header).toBe(`staking.${type}`);
    if (type === 'rebond') expect(vm.amount).toBe('7');
    if (type === 'redeem') expect(wrapper.get('input').attributes('readonly')).toBeDefined();
    await vm.setMax(); expect(vm.amount).toBe(maximum);
    expect(vm.amountValue).toBe(String(Number(maximum) * 2));
    expect(vm.confirmBtnDisabled).toBe(false);
    await wrapper.get('[data-testid="confirmBtn"]').trigger('click');
    expect(vm.showConfirmationPasswordPopup).toBe(true);
    expect(vm.tx).toMatchObject({ amount: maximum, from: 'alice', networkName: SORA_NETWORK_NAME });
    vm.confirmationPasswordPopupClose(true); await flushPromises();
    expect(boundary.staking.getMyStakingInfo).toHaveBeenCalledWith({ network: SORA_NETWORK_NAME });
    expect(wrapper.emitted('closeForm')).toHaveLength(1);
  });
  it.each(['', '0', '-1', '11', 'NaN'])('rejects an invalid extra-bond amount %s', async amount => {
    const { vm } = await form(); vm.updateAmount(amount);
    expect(vm.confirmBtnDisabled).toBe(true);
    vm.confirm(); expect(vm.showConfirmationPasswordPopup).toBe(false);
  });
  it('cannot submit until a network fee is available', async () => {
    const { vm } = await form(); vm.updateAmount('1'); boundary.networks.soraFees = undefined;
    expect(vm.fee).toBe(''); expect(vm.confirmBtnDisabled).toBe(true);
  });
  it.each(['setController', 'setPayee'])('edits %s through history, clipboard and local wallets', async type => {
    const { vm, wrapper } = await form(type);
    expect(vm.showAmountInput).toBe(false); expect(vm.btnText).toBe('common.edit');
    await wrapper.get('[data-testid="confirmBtn"]').trigger('click'); expect(vm.step).toBe(2);
    expect(vm.confirmBtnDisabled).toBe(true);
    vm.toggleHistoryBookVisibility(); expect(vm.header).toBe('assets.chooseFromHistory'); expect(vm.showBtn).toBe(false);
    vm.toggleEditBook('valid-new'); expect(vm.header).toBe('assets.addContact'); expect(vm.newAddress).toBe('valid-new');
    vm.handlerBack(); expect(vm.showHistoryBook).toBe(true); vm.handlerBack(); expect(vm.showHistoryBook).toBe(false);
    vm.paste(); await flushPromises(); expect(vm.tx[type === 'setPayee' ? 'payee' : 'controllerAddress']).toBe('valid-clipboard');
    vm.toggleMyWalletsVisibility(); expect(vm.header).toBe('assets.wallets'); vm.setWallet(vm.recipientWallets[0]); await flushPromises();
    expect(vm.showMyWallets).toBe(false); expect(vm.tx[type === 'setPayee' ? 'payee' : 'controllerAddress']).toBe(bob);
    expect(vm.confirmBtnDisabled).toBe(false);
    vm.confirm(); expect(vm.showConfirmationPasswordPopup).toBe(true);
    vm.confirmationPasswordPopupClose(false); expect(vm.showConfirmationPasswordPopup).toBe(false); expect(wrapper.emitted('closeForm')).toBeUndefined();
  });
  it('requires fee funds when changing the payee', async () => {
    const { wrapper, vm, currency } = await form('setPayee'); vm.confirm(); vm.setPayoutAddress('valid-payee');
    await wrapper.setProps({ stakingCurrency: { ...currency, balances: [{ ...currency.balances[0], transferable: '0' }] } });
    expect(vm.confirmBtnDisabled).toBe(true);
  });
  it('distinguishes a controller already in use from a failed check and permits retry', async () => {
    const { wrapper, vm } = await form('setController');
    vm.confirm();
    const request = deferred<boolean>();
    boundary.controller.mockReturnValueOnce(request.promise);
    vm.updateControllerAddress('valid-new');
    expect(vm.confirmBtnDisabled).toBe(true);
    expect(vm.controllerStatus).toBe('checking');
    request.reject(new Error('offline'));
    await flushPromises();
    expect(vm.controllerStatus).toBe('unavailable');
    expect(vm.confirmBtnDisabled).toBe(true);
    boundary.controller.mockResolvedValueOnce(false);
    await wrapper.get('[data-testid="retryController"]').trigger('click');
    await flushPromises();
    expect(vm.controllerStatus).toBe('inUse');
    expect(vm.confirmBtnDisabled).toBe(true);
    vm.updateControllerAddress('');
    expect(vm.controllerStatus).toBe('idle');
  });

  it('discards a controller result from a different stash and guards the picker', async () => {
    const { wrapper, vm } = await form('setController');
    vm.confirm();
    const pending = deferred<boolean>();
    boundary.controller.mockReturnValueOnce(pending.promise);
    vm.updateControllerAddress('valid-controller');
    await wrapper.setProps({ stakingNetwork: { ...wrapper.props('stakingNetwork'), stashAddress: 'new-stash' } });
    pending.resolve(true);
    await flushPromises();
    expect(vm.controllerAddress).toBe('');
    expect(vm.isValidController).toBe(false);
    vm.updateControllerAddress('valid-controller');
    await flushPromises();
    vm.toggleHistoryBookVisibility();
    vm.confirm();
    expect(vm.showConfirmationPasswordPopup).toBe(false);
  });

  it('checks controller suitability before allowing confirmation and ignores stale checks', async () => {
    const { vm } = await form('setController'); vm.confirm();
    const old = deferred<boolean>(), current = deferred<boolean>();
    boundary.controller.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    vm.updateControllerAddress('valid-old'); await flushPromises();
    expect(vm.confirmBtnDisabled).toBe(true);
    vm.updateControllerAddress('valid-current'); await flushPromises(); current.resolve(false); await flushPromises(); old.resolve(true); await flushPromises();
    expect(vm.isValidController).toBe(false); expect(vm.confirmBtnDisabled).toBe(true);
  });
  it('handles controller lookup rejection without allowing submission', async () => {
    const { vm } = await form('setController'); vm.confirm();
    boundary.controller.mockRejectedValueOnce(new Error('offline'));
    vm.updateControllerAddress('valid-unavailable'); await flushPromises();
    expect(vm.isValidController).toBe(false); expect(vm.confirmBtnDisabled).toBe(true);
  });
  it('shows an empty rebond balance when no unlocking chunks exist', async () => {
    const { vm } = await form('rebond', { unbond: { sum: '0', unlocking: [] } });
    expect(vm.amount).toBe(''); expect(vm.confirmBtnDisabled).toBe(true);
  });
  it('does not confirm when the signer has too little XOR even with a well-funded stash', async () => {
    boundary.balance.mockResolvedValueOnce([stash('500')]);
    const { wrapper, vm, currency } = await form('unbond', { isController: true });
    await wrapper.setProps({ stakingCurrency: { ...currency, balances: [{ ...currency.balances[0], transferable: '0.01' }] } });
    vm.updateAmount('1');
    vm.confirm();
    expect(vm.showConfirmationPasswordPopup).toBe(false);
    expect(boundary.balance).not.toHaveBeenCalled();
  });

  it('keeps an unavailable static fee from being reviewed as a free operation', async () => {
    const { vm, wrapper } = await form('unbond');
    vm.updateAmount('1');
    boundary.networks.soraFees.StakingUnbond = '0';
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('common.estimateFeeError');
    vm.confirm();
    expect(vm.showConfirmationPasswordPopup).toBe(false);
    boundary.networks.soraFees.StakingUnbond = '0.3';
    await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(vm.confirmBtnDisabled).toBe(false);
  });

  it('still closes after a successful operation when refreshing details fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { wrapper, vm } = await form(); boundary.staking.getMyStakingInfo.mockRejectedValueOnce(new Error('offline'));
    vm.confirmationPasswordPopupClose(true); await flushPromises();
    expect(wrapper.emitted('closeForm')).toHaveLength(1); expect(warn).toHaveBeenCalled();
  });
});
