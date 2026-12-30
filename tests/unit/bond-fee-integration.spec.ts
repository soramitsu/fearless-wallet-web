import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StakingService } from '@extension-base/services/staking-service';
import type State from '@extension-base/background/handlers/State';
import type { SoraClient } from '@/sora/client';
import { SoraStaking } from '@/sora/staking';
import { SORA_NETWORK_NAME, SORA_XOR_ASSET_ID } from '@/consts/sora';
import Bond from '@/screens/staking/Bond.vue';

const runtime = vi.hoisted(() => ({
  estimate: vi.fn(), staking: undefined as SoraStaking | undefined,
}));
vi.mock('@/sora', async () => ({
  FPNumber: (await import('@/sora/number')).FPNumber, api: { get staking() { return runtime.staking; } },
}));
vi.mock('@/extension/messaging', () => ({ getBondAndNominateNetworkFee: runtime.estimate }));
vi.mock('@extension-base/stores/Storage', () => ({ storage: {} }));
vi.mock('@/extension/background/extension-base/src/background/handlers/utils', () => ({ getUtilityProps: () => ({ precision: 18 }) }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => accounts }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => networks }));
vi.mock('@/screens/wallet&asset/ConfirmationPasswordPopup.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/wallet&asset/EditAddressBook.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/wallet&asset/HistoryBook.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/main/WalletInfo.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/staking/myStake/validators/SelectValidator.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/staking/myStake/validators/FiltersPopup.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/staking/myStake/validators/SelectionValidatorsForm.vue', () => ({ default: { template: '<div />' } }));

const address = (id: number) => encodeAddress(new Uint8Array(32).fill(id), 69);
const owner = address(1);
const validators = [address(2), address(3)];
const network = { name: SORA_NETWORK_NAME, ecosystem: 'substrate', addressPrefix: 69, chainId: 'sora' };
const networks = { getAssetPrice: () => ({ price: 2 }), getNetwork: () => network, allNetworks: [network] };
const accounts = {
  selectedWallet: { name: 'Alice', address: owner }, accounts: [], acountsEcosystem: [], fiatSymbol: '$',
  balances: [{ groupId: SORA_XOR_ASSET_ID, symbol: 'xor', priceId: 'xor', balances: [
    { name: SORA_NETWORK_NAME, transferable: '10.000000000000000001', precision: 18, isUtility: true, existentialDeposit: '0' },
  ] }],
};
const bond = Object.assign(vi.fn((...args: unknown[]) => ({ bond: args })), { meta: { args: [{}, {}, {}] } });
const fee = vi.fn(async () => '200000000000000000');
const submit = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  runtime.staking = new SoraStaking({
    api: {
      consts: { staking: { maxNominations: 2 } },
      tx: {
        staking: { bond, nominate: (targets: string[]) => ({ nominate: targets }) },
        utility: { batchAll: (calls: unknown[]) => calls },
      },
    },
    formatAddress: (value: string) => encodeAddress(decodeAddress(value), 69),
    address: owner, fee, submit,
  } as unknown as SoraClient);
  const service = new StakingService({} as State);
  runtime.estimate.mockImplementation(service.getBondAndNominateNetworkFee.bind(service));
});

async function open() {
  const wrapper = shallowMount(Bond, {
    props: { stakingNetwork: {
      network: SORA_NETWORK_NAME, minBond: '1', maxNominations: 2, unbondPeriod: 28,
      validators: validators.map((value) => ({ address: value, name: value, isKnownGood: true, isSlashed: false, apy: '10' })),
    } },
    global: {
      renderStubDefaultSlot: true, mocks: { $t: String, $n: String },
      stubs: {
        AboveForm: true, Scroll: true, ContentForm: true, FInput: true, Hint: true,
        InputWithIcon: true, BadgeButton: true, InfoRow: true, Tooltip: true, Icon: true, AssetHighlightIcon: true,
        SelectInput: { template: '<button id="max" @click="$emit(\'setMax\')">Max</button>' },
        FButton: { props: ['disabled'], template: '<button :disabled="disabled" />' },
      },
    },
  });
  await flushPromises();
  return wrapper;
}

describe('bond fee estimation through the local staking adapter', () => {
  it('reserves the quoted fee before Max and continues with the default payout', async () => {
    const form = await open();
    try {
      expect(form.vm.amount).toBe('');
      expect(form.vm.feeMax).toBe('0.2');
      expect(form.vm.fee).toBe('');
      expect(runtime.estimate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        amount: '10.000000000000000001', validators,
      }));
      expect(fee).toHaveBeenCalledExactlyOnceWith([
        { bond: [owner, '10000000000000000001', { Account: owner }] }, { nominate: validators },
      ]);
      expect(form.vm.confirmBtnDisabled).toBe(true);
      await form.get('#max').trigger('click');
      await flushPromises();
      expect(form.vm.amount).toBe('9.800000000000000001');
      expect(fee).toHaveBeenCalledWith([
        { bond: [owner, '9800000000000000001', { Account: owner }] }, { nominate: validators },
      ]);
      expect(form.vm.confirmBtnDisabled).toBe(false);
      await form.get('[data-testid="confirmBtn"]').trigger('click');
      expect(form.vm.step).toBe(2);
      form.vm.openValidatorList(false);
      form.vm.updateSelectedValidators(true, validators[1]);
      await flushPromises();
      expect(form.vm.fee).toBe('0.2');
      expect(fee).toHaveBeenCalledWith([
        { bond: [owner, '9800000000000000001', { Account: owner }] }, { nominate: [validators[1]] },
      ]);
      expect(submit).not.toHaveBeenCalled();
    } finally {
      form.unmount();
    }
  });

  it('quotes the chosen payout account and blocks one base unit above Max', async () => {
    const form = await open();
    try {
      form.vm.setPayoutAddress(address(4));
      form.vm.updateAmount('9.800000000000000002');
      await flushPromises();
      expect(fee).toHaveBeenCalledWith([
        { bond: [owner, '9800000000000000002', { Account: address(4) }] }, { nominate: validators },
      ]);
      expect(form.vm.confirmBtnDisabled).toBe(true);
      form.vm.confirm();
      expect(form.vm.step).toBe(1);
      await form.get('#max').trigger('click');
      await flushPromises();
      expect(form.vm.confirmBtnDisabled).toBe(false);
      expect(form.vm.tx).toMatchObject({ payoutAddress: address(4), amount: '9.800000000000000001' });
      expect(submit).not.toHaveBeenCalled();
    } finally {
      form.unmount();
    }
  });
});
