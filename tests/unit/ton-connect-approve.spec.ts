import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { expect, it, vi } from 'vitest';
import TonConnectApprove from '@/screens/extension-ui/tonConnect/TonConnectApprove.vue';

vi.mock('vue-router', () => ({ useRouter: () => ({}) }));
vi.mock('@polkadot/phishing', () => ({ checkIfDenied: async () => false }));
vi.mock('@/locales/useI18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/plugins/soramitsuUI', () => ({ useNotify: () => vi.fn() }));
vi.mock('@/router/routes', () => ({ Components: {} }));
vi.mock('@/stores/dappSigningKillSwitch', () => ({ useDappSigningKillSwitchStore: () => ({ vetoes: [] }) }));
vi.mock('@/stores/extension', () => ({ useExtensionStore: () => store }));
vi.mock('@/screens/extension-ui/signing/WalletInfo.vue', () => ({ default: { template: '<span />' } }));

const request = (origin: string) => ({
  id: origin,
  origin,
  manifest: { name: 'TONSWAP Testnet', url: origin },
  manifestMatchesOrigin: true,
  accounts: [{ name: 'Wallet', address: 'test' }],
});
const store = reactive({
  tonConnectRequests: [request('https://test.tonswap.org')],
  approveTonConnect: vi.fn().mockResolvedValue(true),
});

it('offers only testnet for TONSWAP and resets the network for the next site', async () => {
  const wrapper = mount(TonConnectApprove, {
    global: {
      stubs: {
        AboveForm: { template: '<div><slot /></div>' },
        Icon: true,
        FButton: { template: '<button />' },
      },
    },
  });
  await flushPromises();
  const network = 'input[name="ton-connect-network"]';
  expect(wrapper.findAll(network)).toHaveLength(1);
  expect(wrapper.get(network + ':checked').attributes('value')).toBe('-3');
  await wrapper.get('[data-testid="approveTonConnect"]').trigger('click');
  expect(store.approveTonConnect).toHaveBeenCalledWith({ id: 'https://test.tonswap.org', address: 'test', network: '-3' });
  store.tonConnectRequests = [request('https://test.tonswap.org.example')];
  await flushPromises();
  expect(wrapper.findAll(network)).toHaveLength(2);
  expect(wrapper.get(network + ':checked').attributes('value')).toBe('-239');
  wrapper.unmount();
});
