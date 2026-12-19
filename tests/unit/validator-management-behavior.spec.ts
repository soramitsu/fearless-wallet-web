import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import Checkbox from '@/components/Checkbox.vue';
import FButton from '@/components/FButton.vue';
import Icon from '@/components/Icon.vue';
import Switcher from '@/components/Switcher.vue';
import { SORA_NETWORK_NAME as network } from '@/consts/sora';
import YourValidatorsManagement from '@/screens/staking/myStake/validators/YourValidatorsManagement.vue';
import ValidatorItem from '@/screens/staking/myStake/validators/ValidatorItem.vue';

const rpc = vi.hoisted(() => ({ fee: vi.fn(), balance: vi.fn() }));
const accounts = reactive({ selectedWallet: { name: 'Alice', address: 'alice' }, fiatSymbol: '$' });
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => accounts }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => ({ getAssetPrice: () => ({ price: 2, isExist: true }) }) }));
vi.mock('@/stores/staking', () => ({ useStakingStore: () => ({}) }));
vi.mock('@/extension/messaging', () => ({ getNominateNetworkFee: rpc.fee, fetchBalance: rpc.balance }));
vi.mock('@/locales/useI18n', () => ({ useI18n: () => ({ t: String }) }));
vi.mock('@/screens/wallet&asset/ConfirmationPasswordPopup.vue', () => ({
  default: { name: 'ConfirmationPasswordPopup', props: ['tx', 'fee'], template: '<div data-testid="password" />' },
}));

const candidate = (address: string, apy: string, extra = {}) => ({
  address, name: address, description: '', apy, isKnownGood: true, identityKey: address, isSlashed: false,
  isOversubscribed: false, nominators: [], stake: { total: '4' }, ...extra,
});
const validators = [candidate('A', '20'), candidate('B', '2'), candidate('C', '1', { isKnownGood: false })];
const currency = { groupId: 'group-xor', symbol: 'xor', priceId: 'xor', balances: [
  { name: network, id: 'xor', isUtility: true, precision: 18, transferable: '2' },
] };
const slot = { template: '<div><slot /></div>' };
const mounted: { unmount(): void }[] = [];
function render(overrides = {}) {
  const view = mount(YourValidatorsManagement, {
    attachTo: document.body,
    props: { stakingNetwork: { network, isController: false, stashAddress: 'stash', myValidators: [],
      validators, maxNominations: 2, ...overrides }, stakingCurrency: currency },
    global: { mocks: { $t: String, $n: String }, components: { Checkbox, Switcher, FButton, Icon },
      stubs: { AboveForm: slot, ContentForm: slot, Scroll: slot, Popup: slot, Alert: true, Tooltip: true,
        Identicon: true, SearchInput: true, InfoRow: true, FInput: true, Hint: true } },
  });
  mounted.push(view);
  return view;
}
type View = ReturnType<typeof render>;
const confirm = (view: View) => view.get<HTMLButtonElement>('[data-testid="confirmBtn"] button');
const row = (view: View, index: number) => view.findAllComponents(ValidatorItem)[index];
const check = (view: View, index: number) => row(view, index).get<HTMLInputElement>('input');
const names = (view: View) => view.findAll('[data-testid="validatorName"]').map(el => el.text());
async function manual(overrides = {}) {
  const view = render(overrides);
  await confirm(view).trigger('click');
  await view.get('[data-testid="selectByYourselfBtn"] button').trigger('click');
  await flushPromises();
  return view;
}
async function review(view: View, address = 'A') {
  view.vm.updateSelectedValidators(true, address);
  await view.vm.$nextTick();
  await confirm(view).trigger('click');
  await flushPromises();
}

beforeEach(() => {
  accounts.selectedWallet.address = 'alice';
  rpc.fee.mockReset().mockResolvedValue('0.2');
  rpc.balance.mockReset().mockResolvedValue([{ network, assetId: 'xor', balance: '5' }]);
});
afterEach(() => mounted.splice(0).forEach(view => view.unmount()));

describe('validator selection', () => {
  it('selects with the native checkbox without opening details and keeps the row clickable', async () => {
    const view = await manual();
    await row(view, 0).get('.fw-checkbox__box').trigger('click');
    expect(view.vm.showValidatorInfo).toBe(false);
    expect(view.vm.selectedValidators).toEqual(['A']);
    await check(view, 0).trigger('click');
    expect(view.vm.selectedValidators).toEqual([]);
    await row(view, 0).get('[data-testid="validatorName"]').trigger('click');
    expect(view.vm.showValidatorInfo).toBe(true);
    expect(view.get('[data-testid="status"]').attributes('value')).toBe('—');
  });

  it('disables only unselected validators at the chain cap and ignores stale updates', async () => {
    const view = await manual();
    await check(view, 0).setValue(true);
    await check(view, 1).setValue(true);
    expect(check(view, 2).element.disabled).toBe(true);
    expect(check(view, 0).element.disabled).toBe(false);
    view.vm.updateSelectedValidators(true, 'C');
    view.vm.updateSelectedValidators(true, 'gone');
    expect(view.vm.selectedValidators).toEqual(['A', 'B']);
    await check(view, 1).setValue(false);
    expect(check(view, 2).element.disabled).toBe(false);
  });

  it('allows adding a validator while keeping a previous nomination', async () => {
    const view = await manual({ myValidators: [{ ...validators[0], isActive: true }] });
    await check(view, 0).setValue(true);
    expect(confirm(view).element.disabled).toBe(true);
    await check(view, 1).setValue(true);
    expect(confirm(view).element.disabled).toBe(false);
    await confirm(view).trigger('click');
    await flushPromises();
    expect(view.vm.tx.validators).toEqual(['A', 'B']);
    expect(view.vm.step).toBe(6);
  });

  it('retains a prior blocked nominee while refusing new blocked nominations', async () => {
    const retained = { ...validators[0], blocked: true, isActive: true };
    const view = await manual({ myValidators: [retained], maxNominations: 3,
      validators: [retained, { ...validators[1], blocked: true }, validators[2]] });
    expect(names(view)).toEqual(['A', 'C']);
    expect(view.vm.maxNominations).toBe(2);
    view.vm.updateSelectedValidators(true, 'B');
    expect(view.vm.selectedValidators).toEqual([]);
    await check(view, 0).setValue(true);
    await check(view, 1).setValue(true);
    await confirm(view).trigger('click');
    await flushPromises();
    expect(rpc.fee).toHaveBeenCalledExactlyOnceWith({ network, validators: ['A', 'C'] });
  });

  it('shows only algorithm choices in recommended mode, keeping a deselected choice available', async () => {
    const view = render({ validators: [validators[1], validators[2], validators[0], candidate('slashed', '90', { isSlashed: true })] });
    await confirm(view).trigger('click');
    await view.get('[data-testid="selectSuggestedBtn"] button').trigger('click');
    await confirm(view).trigger('click');
    expect(names(view)).toEqual(['A', 'B']);
    await check(view, 0).setValue(false);
    expect(names(view)).toEqual(['A', 'B']);
    expect(view.vm.selectedValidators).toEqual(['B']);
  });

  it('keeps the identity switch in sync with the displayed list and restores it when cleared', async () => {
    const view = await manual();
    await view.get('[data-testid="filter"]').trigger('click');
    const identity = view.get<HTMLInputElement>('[data-testid="identitySwitcher"] input');
    await identity.trigger('click');
    expect(names(view)).toEqual(['A', 'B']);
    expect(identity.element.checked).toBe(true);
    await identity.trigger('click');
    expect(names(view)).toEqual(['A', 'B', 'C']);
    expect(identity.element.checked).toBe(false);
  });

  it('lists oversubscribed nominations and keeps waiting-only positions out of the elected group', async () => {
    const over = { ...validators[0], isOversubscribed: true };
    const waiting = { ...validators[1], isWaiting: true };
    const view = render({ myValidators: [over, waiting] });
    expect(names(view)).toEqual(['A', 'B']);
    expect(view.findAll('input')).toHaveLength(0);
    await view.setProps({ stakingNetwork: { ...view.props('stakingNetwork'), myValidators: [waiting] } });
    expect(view.find('[data-testid="electedLabel"]').exists()).toBe(false);
  });
});

describe('validator nomination review', () => {
  it('retains the mounted nomination result on a same-account refresh without allowing another approval', async () => {
    const view = await manual();
    await review(view);
    await confirm(view).trigger('click');
    const popup = () => view.getComponent({ name: 'ConfirmationPasswordPopup' });
    const pending = popup().element;
    await view.setProps({ stakingNetwork: { ...view.props('stakingNetwork'), myValidators: [validators[0]] } });
    expect(popup().element).toBe(pending);
    expect(popup().props()).toMatchObject({ fee: '0.2', tx: { validators: ['A'], from: 'alice' } });
    expect(view.find('[data-testid="confirmBtn"]').exists()).toBe(false);
    view.vm.openSelectionValidatorsForm();
    expect(view.vm.step).toBe(1);
    popup().vm.$emit('close', false);
    await flushPromises();
    expect(view.vm.selectedValidators).toEqual([]);
    expect(view.vm.fee).toBe('');
    expect(confirm(view).element.disabled).toBe(false);
  });

  it('allows nomination when the transferable XOR balance covers exactly the fee', async () => {
    const view = await manual();
    await view.setProps({ stakingCurrency: { ...currency, balances: [{ ...currency.balances[0], transferable: '0.2' }] } });
    await review(view);
    expect(confirm(view).element.disabled).toBe(false);
  });

  it('never quotes an empty list, and waits for a fee before allowing approval', async () => {
    const view = await manual();
    expect(rpc.fee).not.toHaveBeenCalled();
    const pending = Promise.withResolvers<string>();
    rpc.fee.mockReturnValueOnce(pending.promise);
    await review(view);
    expect(rpc.fee).toHaveBeenCalledExactlyOnceWith({ network, validators: ['A'] });
    expect(confirm(view).element.disabled).toBe(true);
    view.vm.openSelectionValidatorsForm();
    expect(view.find('[data-testid="password"]').exists()).toBe(false);
    pending.resolve('0.2');
    await flushPromises();
    await confirm(view).trigger('click');
    expect(view.find('[data-testid="password"]').exists()).toBe(true);
  });

  it('ignores an older quote after going back and changing selection', async () => {
    const view = await manual();
    const old = Promise.withResolvers<string>();
    rpc.fee.mockReturnValueOnce(old.promise);
    await review(view);
    view.vm.handlerBack();
    await view.vm.$nextTick();
    await review(view, 'B');
    old.resolve('30');
    await flushPromises();
    expect(view.vm.fee).toBe('0.2');
    expect(confirm(view).element.disabled).toBe(false);
  });

  it.each(['', 'NaN', '-1', 'Infinity'])('keeps malformed fee %j out of approval', async (fee) => {
    const view = await manual();
    rpc.fee.mockResolvedValueOnce(fee);
    await review(view);
    expect(confirm(view).element.disabled).toBe(true);
    expect(view.find('[data-testid="retryNomination"]').exists()).toBe(true);
  });

  it('retries an unavailable quote without losing the selected addresses', async () => {
    const view = await manual();
    rpc.fee.mockRejectedValueOnce(new Error('offline'));
    await review(view);
    expect(confirm(view).element.disabled).toBe(true);
    await view.get('[data-testid="retryNomination"]').trigger('click');
    await flushPromises();
    expect(view.vm.tx.validators).toEqual(['A']);
    expect(confirm(view).element.disabled).toBe(false);
  });

  it('invalidates an open review when the nomination catalogue changes', async () => {
    const view = await manual();
    await review(view);
    await view.setProps({ stakingNetwork: { ...view.props('stakingNetwork'), validators: validators.slice(1) } });
    expect(view.vm.step).toBe(1);
    expect(view.vm.selectedValidators).toEqual([]);
    expect(view.vm.fee).toBe('');
  });

  it('discards a pending quote if a new nomination starts blocking nominators', async () => {
    const view = await manual();
    const pending = Promise.withResolvers<string>();
    rpc.fee.mockReturnValueOnce(pending.promise);
    await review(view);
    await view.setProps({ stakingNetwork: { ...view.props('stakingNetwork'),
      validators: [{ ...validators[0], blocked: true }, ...validators.slice(1)] } });
    pending.resolve('0.2');
    await flushPromises();
    expect(view.vm.step).toBe(1);
    expect(view.vm.selectedValidators).toEqual([]);
    expect(view.vm.fee).toBe('');
    expect(view.find('[data-testid="password"]').exists()).toBe(false);
  });

  it('does not authorize a controller with insufficient funds even when the stash has funds', async () => {
    const view = await manual({ isController: true });
    await view.setProps({ stakingCurrency: { ...currency, balances: [{ ...currency.balances[0], transferable: '0.01' }] } });
    await review(view);
    expect(confirm(view).element.disabled).toBe(true);
    expect(rpc.balance).not.toHaveBeenCalled();
  });

  it('lets the funded controller review without fetching stash funds and resets on a round-trip wallet switch', async () => {
    rpc.balance.mockResolvedValueOnce([{ network, assetId: 'xor', balance: '0' }]);
    const view = await manual({ isController: true });
    await review(view);
    expect(confirm(view).element.disabled).toBe(false);
    await confirm(view).trigger('click');
    expect(view.find('[data-testid="password"]').exists()).toBe(true);
    accounts.selectedWallet.address = 'bob';
    accounts.selectedWallet.address = 'alice';
    await view.vm.$nextTick();
    expect(view.find('[data-testid="password"]').exists()).toBe(false);
    expect(view.vm.step).toBe(1);
    expect(rpc.balance).not.toHaveBeenCalled();
  });
});
