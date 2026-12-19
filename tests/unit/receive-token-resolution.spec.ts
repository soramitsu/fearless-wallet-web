import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import ReceiveForm from '@/screens/wallet&asset/ReceiveForm.vue';

const { assets } = vi.hoisted(() => ({
  assets: [
    { id: '887a17c7-1370-4de0-97dd-5422e294fa75', symbol: 'dot', isUtility: true },
    { id: 'ea33432f-9bd9-4d42-93bc-cd45a0e8a44c', symbol: 'usdt', currencyId: '1984' },
    { id: '951ca8aa-c390-4512-a35c-d3851440b580', symbol: 'usdc', currencyId: '1337' },
  ],
}));
vi.mock('@/extension/messaging/legacy-exposure', () => ({ getLegacyExposureStatus: vi.fn() }));
vi.mock('@/stores/networks', () => ({
  useNetworksStore: () => ({ getNetwork: (name: string) => ({ name, ecosystem: 'substrate', addressPrefix: 0, assets }) }),
}));
vi.mock('@/stores/accounts', () => ({
  useAccountsStore: () => ({
    selectedWallet: { address: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY' },
    accounts: [],
    balances: [],
  }),
}));

describe('Receive opened from a legacy currency link before balances arrive', () => {
  it.each([['1984', 'USDT'], ['1337', 'USDC'], [assets[1].id, 'USDT']])('labels %s as %s on Polkadot AssetHub', (assetId, symbol) => {
    const network = 'Polkadot AssetHub';
    const wrapper = mount(ReceiveForm, {
      global: {
        mocks: {
          $t: (key: string, args?: { symbol: string }) => args?.symbol ?? key,
          $route: { params: { assetId, network } },
        },
        stubs: {
          AboveForm: { props: ['header'], template: '<main><slot /></main>' },
          Alert: { template: '<div><slot /></div>' },
          QR: true, Icon: true, BorderButton: true, FButton: true, InputWithIcon: true, SelectPopup: true,
        },
      },
    });
    expect(wrapper.get('[data-testid="receiveOnlyOnNetwork"]').text()).toBe(symbol);
    wrapper.unmount();
  });
});
