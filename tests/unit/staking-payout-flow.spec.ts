import { encodeAddress } from '@polkadot/util-crypto';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import FButton from '@/components/FButton.vue';
import InfoRow from '@/components/InfoRow.vue';
import SelectInput from '@/components/SelectInput.vue';
import NotificationPopup from '@/components/NotificationPopup.vue';
import { SORA_NETWORK_NAME as network } from '@/consts/sora';
import PendingRewardForm from '@/screens/staking/myStake/rewards/PendingRewardForm.vue';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';

const rpc = vi.hoisted(() => ({ rewards: vi.fn(), fee: vi.fn(), balance: vi.fn(), claim: vi.fn() }));
vi.mock('@/extension/messaging', () => ({
  getRewards: rpc.rewards, getPayoutsFee: rpc.fee, fetchBalance: rpc.balance, makeStaking: rpc.claim,
}));
vi.mock('@/extension/messaging/price', () => ({}));
vi.mock('@/locales/useI18n', () => ({ useI18n: () => ({ t: String, tc: String }) }));
vi.mock('@/util/useWalletRecovery', () => ({ useWalletRecovery: () => false }));

const owner = encodeAddress(new Uint8Array(32).fill(3));
const payee = encodeAddress(new Uint8Array(32).fill(4), 69);
const stash = encodeAddress(new Uint8Array(32).fill(5), 69);
const payout = (sum = '2', era = '11') => ({
  payouts: [{ era, validators: ['former'] }], validators: [{ address: 'former', rewards: sum }], sum,
});
const slot = { template: '<div><slot /></div>' };
const views: { unmount(): void }[] = [];
function render(overrides = {}, available = '10') {
  const position = reactive({ network, stashAddress: stash, payeeAddress: payee, payeeName: 'Recipient',
    controllerAddress: owner, validators: [{ address: 'active', name: 'Current validator' }], ...overrides });
  const currency = reactive({ groupId: 'group-xor', symbol: 'xor', priceId: 'xor',
    balances: [{ name: network, isUtility: true, precision: 18, transferable: available }] });
  const view = mount(PendingRewardForm, {
    props: { stakingNetwork: position, stakingCurrency: currency,
      rewardedCurrency: { groupId: 'group-val', symbol: 'val', priceId: 'val' } },
    global: {
      mocks: { $t: String, $n: String, $i18n: { locale: 'en-EN' } },
      components: { FButton, InfoRow, SelectInput, NotificationPopup },
      stubs: { AboveForm: slot, Scroll: slot, ContentForm: slot, FCorners: slot, Popup: slot,
        FInput: true, Tooltip: true, Rotate: slot, ExternalLogo: true, BorderButton: true,
        Icon: true, Identicon: true, Loading: true, Loader: true, SignMobile: true, SealFigure: true },
    },
  });
  views.push(view);
  const confirm = async () => {
    await view.get('[data-testid="confirmBtn"] button').trigger('click');
    await flushPromises();
  };
  return { view, confirm, position, currency };
}
beforeEach(() => {
  setActivePinia(createPinia());
  const accounts = useAccountsStore();
  accounts.selectedWallet.address = owner;
  accounts.selectedWallet.name = 'Signer';
  const networks = useNetworksStore();
  networks.fiats = [{ id: 'usd', name: 'USD', symbol: '$', icon: '' }];
  networks.assetsPrice.tokenPriceMap = { val: 3, xor: 11 };
  rpc.rewards.mockReset().mockResolvedValue(payout());
  rpc.fee.mockReset().mockResolvedValue('0.12');
  rpc.balance.mockReset().mockResolvedValue([{ balance: '0' }]);
  rpc.claim.mockReset().mockResolvedValue({ status: true });
});
afterEach(() => views.splice(0).forEach(view => view.unmount()));

describe('pending staking rewards', () => {
  it('accepts a signer with the exact fee, and rejects a balance one base unit short', async () => {
    const { view, confirm, currency } = render({}, '0.119999999999999999');
    await flushPromises();
    await confirm();
    const button = () => view.get<HTMLButtonElement>('[data-testid="confirmBtn"] button');
    expect(button().element.disabled).toBe(true);
    currency.balances[0].transferable = '0.12';
    await view.vm.$nextTick();
    expect(button().element.disabled).toBe(false);
    await confirm();
    expect(rpc.claim).toHaveBeenCalledOnce();
  });

  it('keeps the historical validator address, resolves current names, and preserves tiny rewards', async () => {
    rpc.rewards.mockResolvedValueOnce({
      payouts: [{ era: '11', validators: ['former','active'] }], sum: '2.000000000000000001',
      validators: [{ address: 'former', rewards: '0.000000000000000001' }, { address: 'active', rewards: '2' }],
    });
    const { view } = render();
    await flushPromises();
    expect(view.findAll('[data-testid="validatorName"]').map(el => el.text())).toEqual(['former', 'Current validator']);
    expect(view.get('[data-testid="rewards"]').text()).toBe('0.000000000000000001 VAL');
  });

  it('reviews one selected page with its own fee and never sends the aggregate on direct-only runtimes', async () => {
    const individual = ['2','3'].map((sum, page) => ({
      ...payout(sum), payouts: [{ era: '11', validators: ['former'], page }],
    }));
    rpc.rewards.mockResolvedValueOnce({ ...payout('5'), payouts: individual.flatMap(item => item.payouts), individual });
    rpc.fee.mockResolvedValueOnce('0.1').mockResolvedValueOnce('0.2');
    const { view, confirm } = render();
    await flushPromises();
    expect(rpc.fee).toHaveBeenCalledExactlyOnceWith({ network, payouts: individual[0].payouts });
    expect(view.get('[data-testid="confirmBtn"]').text()).toBe('stakingRewards.claimSelected');
    await view.get('[data-testid="claimPage-1"]').setValue();
    await flushPromises();
    expect(rpc.fee).toHaveBeenLastCalledWith({ network, payouts: individual[1].payouts });
    await confirm();
    expect(view.get('[data-testid="fiatAmount"]').text()).toBe('$9');
    await confirm();
    expect(rpc.claim).toHaveBeenCalledExactlyOnceWith({ type: 'payoutRewards',
      params: { payouts: individual[1].payouts, from: owner, networkName: network, isMobile: false } });
    expect(view.get('[data-testid="confirmedTransferAmount"]').text()).toBe('3 VAL');
    expect(view.get('[data-testid="stakingReceiptFee"]').text()).toContain('0.2 XOR');
  });

  it('keeps a late direct quote from authorizing a different page after a round trip', async () => {
    const individual = ['2','3'].map((sum, page) => ({
      ...payout(sum), payouts: [{ era: '11', validators: ['former'], page }],
    }));
    rpc.rewards.mockResolvedValueOnce({ ...payout('5'), payouts: individual.flatMap(item => item.payouts), individual });
    const slow = Promise.withResolvers<string>();
    rpc.fee.mockResolvedValueOnce('0.1').mockReturnValueOnce(slow.promise).mockResolvedValueOnce('0.2');
    const { view, confirm } = render({ payeeName: payee });
    await flushPromises();
    await view.get('[data-testid="claimPage-1"]').setValue();
    expect(view.get('[data-testid="confirmBtn"] button').attributes('disabled')).toBeDefined();
    await view.get('[data-testid="claimPage-0"]').setValue();
    slow.resolve('0.001');
    await flushPromises();
    expect(view.vm.fee).toBe('0.2');
    await confirm();
    expect(view.get('[data-testid="reviewedPage"]').text()).toContain('former');
    expect(view.get('[data-testid="setPayee"]').text().split(payee)).toHaveLength(2);
    expect(view.get('[data-testid="fiatAmount"]').text()).toBe('$6');
    expect(rpc.claim).not.toHaveBeenCalled();
  });

  it('quotes the stash rewards, uses the selected controller to pay and keeps VAL separate from XOR through the receipt', async () => {
    const { view, confirm } = render({ isController: true });
    await flushPromises();
    expect(rpc.rewards).toHaveBeenCalledExactlyOnceWith({ address: stash, network });
    expect(rpc.balance).not.toHaveBeenCalled();
    await confirm();
    expect(view.get('[data-testid="rewardDestination"]').text()).toContain(payee);
    expect(view.get('[data-testid="fiatAmount"]').text()).toBe('$6');
    await confirm();
    expect(rpc.claim).toHaveBeenCalledExactlyOnceWith({ type: 'payoutRewards',
      params: { payouts: payout().payouts, from: owner, networkName: network, isMobile: false } });
    expect(view.get('[data-testid="confirmedTransferAmount"]').text()).toBe('2 VAL');
    expect(view.get('[data-testid="stakingReceiptFee"]').text()).toContain('0.12 XOR');
  });

  it('does not use a funded stash to approve an unfunded controller', async () => {
    rpc.balance.mockResolvedValueOnce([{ balance: '500' }]);
    const { confirm, view } = render({ isController: true }, '0.01');
    await flushPromises();
    await confirm();
    expect(view.vm.disabledBtn).toBe(true);
    await confirm();
    expect(rpc.claim).not.toHaveBeenCalled();
  });

  it.each(['', ' ', '-1', 'NaN', 'Infinity'])('allows retry after an invalid payout fee (%s)', async fee => {
    rpc.fee.mockResolvedValueOnce(fee);
    const { view, confirm } = render();
    await flushPromises();
    expect(view.vm.disabledBtn).toBe(true);
    expect(view.get('[role="alert"]').text()).toContain('common.estimateFeeError');
    view.vm.confirm();
    expect(view.vm.step).toBe(1);
    await view.get('[data-testid="retryRewards"]').trigger('click');
    await flushPromises();
    await confirm();
    expect(view.vm.step).toBe(2);
    expect(rpc.claim).not.toHaveBeenCalled();
  });

  it('distinguishes a failed lookup from a successful empty page and never quotes empty payouts', async () => {
    rpc.rewards.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ sum: '0', payouts: [], validators: [] });
    const { view } = render();
    await flushPromises();
    expect(view.find('[role="alert"]').exists()).toBe(true);
    await view.get('[data-testid="retryRewards"]').trigger('click');
    await flushPromises();
    expect(view.find('[data-testid="noRewards"]').exists()).toBe(true);
    expect(view.find('[role="alert"]').exists()).toBe(false);
    expect(rpc.fee).not.toHaveBeenCalled();
  });

  it('drops a late reward response across a round trip between stashes', async () => {
    const slow = Promise.withResolvers<ReturnType<typeof payout>>();
    rpc.rewards.mockReturnValueOnce(slow.promise).mockResolvedValue(payout('7', '13'));
    const { view, position } = render();
    await flushPromises();
    position.stashAddress = payee;
    position.stashAddress = stash;
    await flushPromises();
    slow.resolve(payout());
    await flushPromises();
    expect(view.vm.summaryRewards).toBe('7');
    expect(rpc.fee).toHaveBeenCalledExactlyOnceWith({ payouts: payout('7','13').payouts, network });
  });

  it('discards a fee for a different payee without disturbing the replacement review', async () => {
    const slow = Promise.withResolvers<string>();
    rpc.fee.mockReturnValueOnce(slow.promise);
    const { view, position, confirm } = render();
    await flushPromises();
    position.payeeAddress = stash;
    await flushPromises();
    await confirm();
    slow.reject(new Error('old request failed'));
    await flushPromises();
    expect(view.vm.step).toBe(2);
    expect(view.vm.fee).toBe('0.12');
    expect(view.vm.loadError).toBe('');
    expect(view.get('[data-testid="rewardDestination"]').text()).toContain(stash);
  });

  it('invalidates approval after switching wallets even when the original wallet is reselected immediately', async () => {
    const { view, confirm } = render();
    await flushPromises();
    await confirm();
    const accounts = useAccountsStore();
    accounts.selectedWallet.address = payee;
    accounts.selectedWallet.address = owner;
    view.vm.confirm();
    await flushPromises();
    expect(view.vm.step).toBe(1);
    expect(rpc.claim).not.toHaveBeenCalled();
  });

  it('warns about unknown fiat value without claiming one asset is worth less than another', async () => {
    useNetworksStore().assetsPrice.tokenPriceMap = { val: 3 };
    const { view, confirm } = render();
    await flushPromises();
    await confirm();
    await confirm();
    expect(rpc.claim).not.toHaveBeenCalled();
    expect(view.get('[data-testid="notificationSubtext"]').text()).toBe('stakingRewards.comparisonUnavailable');
    await view.get('[data-testid="acceptBtn"] button').trigger('click');
    await flushPromises();
    expect(rpc.claim).toHaveBeenCalledOnce();
  });

  it('dismisses an equal-value warning when a fresh price changes the comparison', async () => {
    const prices = useNetworksStore().assetsPrice;
    prices.tokenPriceMap = { val: 1, xor: 2 };
    rpc.fee.mockResolvedValue('1');
    const { view, confirm } = render();
    await flushPromises();
    await confirm();
    await confirm();
    expect(view.get('[data-testid="notificationSubtext"]').text()).toBe('stakingRewards.equalFee');
    prices.tokenPriceMap.xor = 3;
    view.vm.handlerAccept();
    await flushPromises();
    expect(view.vm.showWarningPopup).toBe(false);
    expect(rpc.claim).not.toHaveBeenCalled();
    await confirm();
    expect(view.get('[data-testid="notificationSubtext"]').text()).toBe('staking.rewardLess');
  });

  it('rechecks fee funding when accepting a fee warning and refuses a stale acceptance', async () => {
    rpc.rewards.mockResolvedValue(payout('0.1'));
    const { view, confirm, currency } = render();
    await flushPromises();
    await confirm();
    await confirm();
    expect(view.get('[data-testid="notificationSubtext"]').text()).toBe('staking.rewardLess');
    currency.balances[0].transferable = '0';
    view.vm.handlerAccept();
    await flushPromises();
    expect(rpc.claim).not.toHaveBeenCalled();
    view.vm.closeWarningPopup();
    currency.balances[0].transferable = '5';
    view.vm.handlerAccept();
    await flushPromises();
    expect(rpc.claim).not.toHaveBeenCalled();
  });

  it('compares the payout and fee before any display rounding', async () => {
    useNetworksStore().assetsPrice.tokenPriceMap = { val: 1, xor: 1 };
    rpc.rewards.mockResolvedValue(payout('1.000000000000000001'));
    rpc.fee.mockResolvedValue('1');
    const { confirm } = render();
    await flushPromises();
    await confirm();
    await confirm();
    expect(rpc.claim).toHaveBeenCalledOnce();
  });

  it.each([
    { payee: 'None', payeeAddress: '' },
    { payee: 'Controller', payeeAddress: '', controllerAddress: '' },
    { payee: '', payeeAddress: '' },
  ])('does not offer a regular payout to a missing destination (%j)', async overrides => {
    const { view } = render(overrides);
    await flushPromises();
    expect(view.vm.disabledBtn).toBe(true);
    expect(view.find('[role="alert"]').exists()).toBe(true);
    expect(rpc.fee).not.toHaveBeenCalled();
  });
});

it('clears the last usable SORA fee table after a failed static refresh', () => {
  const networks = useNetworksStore();
  networks.setSoraFees({ fees: { StakingUnbond: '0.03' } });
  networks.setSoraFees({ fees: { StakingUnbond: '0', StakingRebond: '0' } });
  expect(networks.soraFees).toBeNull();
});
