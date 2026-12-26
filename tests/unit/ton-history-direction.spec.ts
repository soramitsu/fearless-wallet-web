import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import type { TonEvent } from '@/interfaces';
import { TON_ID } from '@/consts/currencies';
import HistoryDetailsForm from '@/screens/wallet&asset/asset/HistoryDetailsForm.vue';
import HistoryItem from '@/screens/wallet&asset/asset/HistoryItem.vue';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';

vi.mock('@/extension/messaging', () => ({ getHistory: vi.fn(), toggleFavoriteNetwork: vi.fn() }));
vi.mock('@/extension/messaging/price', () => ({ getFiats: vi.fn() }));

const network = 'TON Mainnet';
const jetton = 'jetton-master';
const global = {
  mocks: { $n: String, $t: (key: string) => key, $route: { params: { selectedNetwork: network } } },
  stubs: {
    AboveForm: { template: '<div><slot /></div>' },
    Scroll: { template: '<div><slot /></div>' },
    ExternalLogo: true,
    FButton: true,
    Icon: true,
    Identicon: true,
    Tooltip: true,
  },
};

// HistoryService groups swaps by the output jetton. The input here uses a different precision.
const swap: TonEvent = {
  method: 'swap', timestamp: 1710000000, eventId: 'event', userWallet: 'wallet', isOutEvent: true,
  success: true, networkFee: '12500000', symbolIn: 'in', symbol: 'out', amountIn: '3000000000', amountOut: '1250000',
};

function render(historyElement: TonEvent) {
  const token = { groupId: jetton, icon: 'out', symbol: 'out' };
  const item = mount(HistoryItem, { global, props: { historyElement, network, token } });
  const details = mount(HistoryDetailsForm, { global, props: { historyElement, assetId: jetton } });
  return { item, details };
}

describe('TON jetton history', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useNetworksStore().allNetworks = [{
      name: network, ecosystem: 'ton', assets: [{ id: TON_ID, precision: 9, isUtility: true }],
    } as unknown as NetworkJson];
    useAccountsStore().balances = [{
      groupId: jetton, balances: [{ name: network, id: jetton, precision: 6 }],
    } as unknown as TokenGroup];
  });

  it('shows the swap output as received and keeps the network fee in TON', () => {
    const { item, details } = render(swap);
    expect(item.get('[data-testid="valueHistory"]').text()).toBe('+1.25 OUT');
    expect(item.get('[data-testid="hash"]').text()).toBe('IN → OUT');
    expect(item.get('[data-testid="tModule"]').text()).toBe('history.swap');
    expect(details.get('[data-testid="amountValue"]').text()).toBe('+1.25');
    expect(details.get('[data-testid="feeValue"]').text()).toBe('0.0125');
    expect(details.text()).not.toContain('historyDetails.from');
    expect(details.text()).not.toContain('historyDetails.to');
    item.unmount();
    details.unmount();
  });

  it('does not substitute the input for an unavailable output or report a failed swap as a credit', async () => {
    const { item, details } = render({ ...swap, amountOut: undefined, networkFee: undefined });
    expect(item.get('[data-testid="valueHistory"]').text()).toBe('— OUT');
    expect(details.get('[data-testid="amountValue"]').text()).toBe('—');
    expect(details.find('[data-testid="feeLabel"]').exists()).toBe(false);
    await item.setProps({ historyElement: { ...swap, success: false } });
    expect(item.get('[data-testid="valueHistory"]').text()).toBe('0 OUT');
    expect(item.get('[data-testid="valueHistory"]').classes()).toContain('reject');
    item.unmount();
    details.unmount();
  });

  it.each([
    { success: false, to: 'recipient' },
    { success: true, to: 'wallet' },
  ])('shows no jetton movement for failed and self transfers but retains the requested amount ($to)', (fields) => {
    const { item, details } = render({
      method: 'transfer', timestamp: 1710000000, symbol: 'out', isOutEvent: true,
      amount: '1250000', from: 'wallet', networkFee: '12500000', ...fields,
    });
    expect(item.get('[data-testid="valueHistory"]').text()).toBe('0 OUT');
    expect(details.get('[data-testid="amountValue"]').text()).toBe('-1.25');
    expect(details.get('[data-testid="feeValue"]').text()).toBe('0.0125');
    item.unmount();
    details.unmount();
  });

  it('keeps ordinary outgoing transfers signed and includes both known parties', () => {
    const { item, details } = render({
      method: 'transfer', timestamp: 1710000000, success: true, symbol: 'out',
      isOutEvent: true, amount: '1250000', from: 'wallet', to: 'recipient', networkFee: '12500000',
    });
    expect(item.get('[data-testid="valueHistory"]').text()).toBe('-1.25 OUT');
    expect(item.get('[data-testid="tModule"]').text()).toBe('history.outgoing');
    expect(details.text()).toContain('wallet');
    expect(details.text()).toContain('recipient');
    expect(details.get('[data-testid="feeValue"]').text()).toBe('0.0125');
    item.unmount();
    details.unmount();
  });
});
