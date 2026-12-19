import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkJson } from '@extension-base/types';
import type { HistoryElement } from '@/interfaces';
import { SORA_NETWORK_NAME } from '@/consts/sora';
import { getHistoryValue, getHumanTransferFee } from '@/helpers/history';
import { useNetworksStore } from '@/stores/networks';
import HistoryDetailsForm from '@/screens/wallet&asset/asset/HistoryDetailsForm.vue';

vi.mock('@/extension/messaging', () => ({}));
vi.mock('@/extension/messaging/price', () => ({}));
vi.mock('@/util/BaseApi', () => ({ default: {
  isEthereumNetwork: () => false, isBitcoinNetwork: () => false, isIrohaNetwork: () => false,
  isSolanaNetwork: () => false, encodeAddress: () => 'owner',
} }));

const name = SORA_NETWORK_NAME;
const transfer = (from: string, to: string, assetId = 'xor') => ({
  address: 'owner', method: 'transfer', execution: { success: true }, timestamp: '1700000000',
  networkFee: '10000000000000000', data: { assetId, amount: '1.5', from, to },
}) as unknown as HistoryElement;

describe('SORA transfer history', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useNetworksStore().allNetworks = [{
      name, ecosystem: 'substrate', assets: [
        { id: 'native', currencyId: 'xor', isUtility: true, precision: 18 },
        { id: 'token', currencyId: 'pswap', precision: 18 },
      ],
    } as unknown as NetworkJson];
  });

  it('credits a receipt and does not attribute the sender fee to the recipient', () => {
    const entry = transfer('other', 'owner');
    expect(getHistoryValue(entry, 'native', name, 'owner', true)).toMatchObject({ signTransfer: '+', value: 1.5 });
    const details = mount(HistoryDetailsForm, {
      props: { assetId: 'native', historyElement: entry },
      global: {
        mocks: { $route: { params: { selectedNetwork: name } }, $n: String, $t: String },
        stubs: {
          AboveForm: { template: '<main><slot /></main>' }, Scroll: { template: '<div><slot /></div>' },
          Tooltip: true, FButton: true, Icon: true, Identicon: true,
        },
      },
    });
    expect(details.get('[data-testid="amountValue"]').text()).toBe('+1.5');
    expect(details.find('[data-testid="feeLabel"]').exists()).toBe(false);
    details.unmount();
  });

  it('adds the sender fee only to the XOR row', () => {
    const native = transfer('owner', 'other');
    const token = transfer('owner', 'other', 'pswap');
    expect(getHistoryValue(native, 'native', name, 'owner', true)).toMatchObject({ signTransfer: '-', value: 1.51 });
    expect(getHistoryValue(token, 'token', name, 'owner', true)).toMatchObject({ signTransfer: '-', value: 1.5 });
  });

  it('uses indexed counterparties when a transfer has only an amount in its data', () => {
    const entry = {
      ...transfer('other', 'owner'), data: { amount: '1.5' }, dataFrom: 'other', dataTo: 'owner',
    };
    expect(getHistoryValue(entry, 'native', name, 'owner', true)).toMatchObject({ signTransfer: '+', value: 1.5 });
  });

  it('keeps a rejected transfer out of the balance change and an unreported fee unknown', () => {
    const entry = { ...transfer('owner', 'other'), success: false, execution: { success: false } };
    expect(getHistoryValue(entry, 'native', name, 'owner', true)).toMatchObject({ signTransfer: '-', value: 0.01 });
    expect(getHistoryValue(entry, 'native', name, 'owner').value).toBe(1.5);
    const missing = { ...entry, networkFee: undefined };
    expect(getHumanTransferFee(missing, name)).toBeNull();
    expect(getHistoryValue(missing, 'native', name, 'owner', true).value).toBeNull();
  });

  it('counts only the XOR fee on a self-transfer and keeps the requested amount in details', () => {
    const native = transfer('owner', 'owner');
    const token = {
      ...transfer('owner', 'owner', 'pswap'), data: { amount: '1.5' }, dataFrom: 'owner', dataTo: 'owner',
    };
    expect(getHistoryValue(native, 'native', name, 'owner', true)).toMatchObject({ signTransfer: '-', value: 0.01 });
    expect(getHistoryValue(native, 'xor', name, 'owner', true)).toMatchObject({ signTransfer: '-', value: 0.01 });
    expect(getHistoryValue(token, 'token', name, 'owner', true)).toMatchObject({ signTransfer: '', value: 0 });
    expect(getHistoryValue(native, 'native', name, 'owner').value).toBe(1.5);
  });
});
