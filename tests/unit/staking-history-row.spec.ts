import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import Icon from '@/components/Icon.vue';
import { SORA_NETWORK_NAME, SORA_VAL_ASSET_ID, SORA_XOR_ASSET_ID } from '@/consts/sora';
import HistoryItem from '@/screens/staking/myStake/HistoryItem.vue';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';

vi.mock('@/extension/messaging', () => ({}));
vi.mock('@/extension/messaging/price', () => ({}));
vi.mock('@/util/BaseApi', () => ({ default: { isEthereumNetwork: () => false, encodeAddress: () => 'stash' } }));

const reward = {
  id: 'reward', address: 'stash', method: 'rewarded', module: 'staking', timestamp: '1700000000',
  data: { amount: '2' }, execution: { success: true }, networkFee: '0',
};
const row = () => mount(HistoryItem, {
  props: {
    network: SORA_NETWORK_NAME, history: reward, stakingAssetId: SORA_XOR_ASSET_ID, rewardedAssetId: SORA_VAL_ASSET_ID,
  },
  global: { components: { Icon }, mocks: { $t: String, $n: String } },
});

beforeEach(() => {
  setActivePinia(createPinia());
  const networks = useNetworksStore();
  networks.allNetworks = [{
    name: SORA_NETWORK_NAME, ecosystem: 'substrate', addressPrefix: 69,
    assets: [{ id: SORA_XOR_ASSET_ID, isUtility: true, precision: 18 }, { id: SORA_VAL_ASSET_ID, precision: 18 }],
  } as unknown as NetworkJson];
  networks.fiats = [{ id: 'usd', name: 'USD', symbol: '$', icon: '' }];
  networks.assetsPrice.tokenPriceMap = { xor: 11, val: 3 };
  useAccountsStore().balances = [
    { groupId: SORA_XOR_ASSET_ID, symbol: 'XOR', priceId: 'xor', balances: [] },
    { groupId: SORA_VAL_ASSET_ID, symbol: 'VAL', priceId: 'val', balances: [] },
  ] as unknown as TokenGroup[];
});

describe('SORA staking history row', () => {
  it('uses the reward price for VAL and the staking price for XOR on a reused row', async () => {
    const view = row();
    expect(view.get('[data-testid="operationAmount"]').text()).toBe('+2 VAL');
    expect(view.get('[data-testid="operationValue"]').text()).toBe('$6');
    await view.setProps({ history: { ...reward, method: 'bond', data: { value: '2' } } });
    expect(view.get('[data-testid="operationAmount"]').text()).toBe('-2 XOR');
    expect(view.get('[data-testid="operationValue"]').text()).toBe('$22');
    view.unmount();
  });

  it('shows an unavailable fiat value if the reward has no usable price', async () => {
    const networks = useNetworksStore();
    networks.assetsPrice.tokenPriceMap = { xor: 11 };
    const view = row();
    expect(view.get('[data-testid="operationAmount"]').text()).toBe('+2 VAL');
    expect(view.get('[data-testid="operationValue"]').text()).toBe('—');
    networks.assetsPrice.tokenPriceMap.val = 0;
    await view.vm.$nextTick();
    expect(view.get('[data-testid="operationValue"]').text()).toBe('—');
    view.unmount();
  });

  it('opens details once per click on the nested icon or elsewhere on the row', async () => {
    const view = row();
    await view.get('[data-testid="operationDetails"] use').trigger('click');
    expect(view.emitted('openHistoryDetailsForm')).toEqual([[reward]]);
    await view.get('[data-testid="operationAmount"]').trigger('click');
    expect(view.emitted('openHistoryDetailsForm')).toEqual([[reward], [reward]]);
    view.unmount();
  });
});
