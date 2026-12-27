import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { expect, it, vi } from 'vitest';
import TonConnectApprove from '@/screens/extension-ui/tonConnect/TonConnectApprove.vue';

vi.mock('vue-router', () => ({ useRouter: () => ({}) }));
const denied = vi.hoisted(() => vi.fn(async () => false));
vi.mock('@polkadot/phishing', () => ({ checkIfDenied: denied }));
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
  tonSwapOriginVerified: true,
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
  expect(wrapper.get('.ton-connect__status').text()).toBe('signingReview.verifiedOrigin');
  const network = 'input[name="ton-connect-network"]';
  expect(wrapper.findAll(network)).toHaveLength(1);
  expect(wrapper.get(network + ':checked').attributes('value')).toBe('-3');
  await wrapper.get('[data-testid="approveTonConnect"]').trigger('click');
  expect(store.approveTonConnect).toHaveBeenCalledWith({ id: 'https://test.tonswap.org', address: 'test', network: '-3' });
  store.tonConnectRequests = [request('https://test.tonswap.org.example')];
  await flushPromises();
  expect(wrapper.get('.ton-connect__status').text()).toBe('portfolioPage.unverified');
  expect(wrapper.findAll(network)).toHaveLength(2);
  expect(wrapper.get(network + ':checked').attributes('value')).toBe('-239');
  wrapper.unmount();
});

it('preserves mismatch and phishing warnings, including when the site check fails', async () => {
  const site = request('https://test.tonswap.org');
  store.tonConnectRequests = [{ ...site, manifestMatchesOrigin: false }];
  const wrapper = mount(TonConnectApprove, {
    global: { stubs: { AboveForm: { template: '<div><slot /></div>' }, Icon: true, FButton: true } },
  });
  await flushPromises();
  expect(wrapper.text()).toContain('tonConnect.manifestMismatch');
  expect(wrapper.text()).toContain('portfolioPage.unverified');
  denied.mockRejectedValueOnce(new Error('offline'));
  store.tonConnectRequests = [site];
  await flushPromises();
  expect(wrapper.text()).toContain('portfolioPage.unverified');
  denied.mockResolvedValueOnce(true);
  store.tonConnectRequests = [{ ...site, id: 'flagged' }];
  await flushPromises();
  expect(wrapper.text()).toContain('signingReview.flagged');
  expect(wrapper.find('[data-testid="approveTonConnect"]').exists()).toBe(false);
  wrapper.unmount();
});
