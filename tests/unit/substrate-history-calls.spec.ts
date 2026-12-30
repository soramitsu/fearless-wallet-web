import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import HistoryDetailsForm from '@/screens/wallet&asset/asset/HistoryDetailsForm.vue';
import HistoryItem from '@/screens/wallet&asset/asset/HistoryItem.vue';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';

vi.mock('@/extension/messaging', () => ({ getHistory: vi.fn(), toggleFavoriteNetwork: vi.fn() }));
vi.mock('@/extension/messaging/price', () => ({ getFiats: vi.fn() }));

const network = 'Polkadot';
const assetId = 'DOT';
const account = 'wallet';
const global = {
  mocks: { $n: String, $t: (key: string) => key, $route: { params: { selectedNetwork: network, assetId } } },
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

function render(provider: 'subquery' | 'subsquid', fields: Record<string, unknown>) {
  useNetworksStore().allNetworks = [{
    name: network, ecosystem: 'substrate', addressPrefix: 0, externalApi: { history: { type: provider } },
    assets: [{ id: assetId, precision: 10, isUtility: true }],
  } as unknown as NetworkJson];
  const historyElement = { id: '123-4', address: account, timestamp: '1710000000', ...fields };
  const token = { groupId: assetId, icon: 'dot', symbol: 'dot' };
  const item = mount(HistoryItem, { global, props: { historyElement, network, token } });
  const details = mount(HistoryDetailsForm, { global, props: { historyElement, assetId } });
  return { item, details };
}

describe('Polkadot history calls and rewards', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    const accounts = useAccountsStore();
    accounts.selectedWallet.address = account;
    accounts.balances = [{
      groupId: assetId, balances: [{ name: network, id: assetId, precision: 10, isUtility: true }],
    } as unknown as TokenGroup];
  });

  it.each([
    {
      provider: 'subquery',
      fields: { extrinsic: { module: 'staking', method: 'bond', success: false } },
      method: 'bond',
      success: false,
    },
    {
      provider: 'subsquid',
      fields: { entityType: 'CALL', module: 'staking', method: 'nominate', success: true },
      method: 'nominate',
      success: true,
    },
  ] as const)('renders the $provider call without a transfer or reward', ({ provider, fields, method, success }) => {
    const { item, details } = render(provider, fields);
    expect(item.get('[data-testid="tModule"]').text()).toBe('assets.extrinsic');
    const value = item.get('[data-testid="valueHistory"]');
    expect(value.text()).toBe('— DOT');
    expect(value.classes().includes('reject')).toBe(!success);
    expect(details.get('[data-testid="moduleValue"]').text()).toBe('staking');
    expect(details.get('[data-testid="methodValue"]').text()).toBe(method);
    expect(details.get('[data-testid="statusValue"]').text()).toBe(
      success ? 'historyDetails.completed' : 'historyDetails.rejected'
    );
    expect(details.find('[data-testid="eraLabel"]').exists()).toBe(false);
    expect(details.text()).not.toContain('historyDetails.validator');
    expect(details.text()).not.toContain('historyDetails.noValidatorInfo');
    item.unmount();
    details.unmount();
  });

  it('keeps the amount, validator and era of a staking reward', () => {
    const { item, details } = render('subsquid', {
      entityType: 'EVENT', module: 'staking', method: 'rewarded', success: true,
      reward: { amount: '12500000000', era: 123, stash: account, validator: 'validator-1' },
    });
    expect(item.get('[data-testid="valueHistory"]').text()).toBe('+1.25 DOT');
    expect(item.get('[data-testid="hash"]').text()).toBe('validator-1');
    expect(details.get('[data-testid="eraValue"]').text()).toBe('123');
    expect(details.text()).toContain('historyDetails.validator');
    expect(details.text()).toContain('validator-1');
    item.unmount();
    details.unmount();
  });

  it.each([
    ['subquery', { extrinsic: { success: false } }, 'historyDetails.rejected', '-0.01 DOT'],
    ['subquery', { extrinsic: { success: null } }, 'assets.transactionUnconfirmed', '— DOT'],
    ['subsquid', { success: false }, 'historyDetails.rejected', '-0.01 DOT'],
    ['subsquid', { success: true }, 'historyDetails.completed', '-1.26 DOT'],
  ] as const)('uses the %s transfer outcome for both balance and details (%s)', (provider, fields, status, change) => {
    const { item, details } = render(provider, {
      ...fields, transfer: { amount: '12500000000', fee: '100000000', from: account, to: 'other' },
    });
    expect(details.get('[data-testid="statusValue"]').text()).toBe(status);
    expect(details.get('[data-testid="amountValue"]').text()).toBe('-1.25');
    expect(item.get('[data-testid="valueHistory"]').text()).toBe(change);
    item.unmount();
    details.unmount();
  });

  it.each([
    ['other', account, false, '0 DOT'],
    [account, account, true, '-0.01 DOT'],
  ] as const)('does not count a failed receipt or self-transfer as a movement (%s → %s)', (from, to, success, change) => {
    const { item, details } = render('subquery', {
      extrinsic: { success }, transfer: { amount: '12500000000', fee: '100000000', from, to },
    });
    expect(item.get('[data-testid="valueHistory"]').text()).toBe(change);
    item.unmount();
    details.unmount();
  });
});
