import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { reactive } from 'vue';
import { i18n } from '@/locales';

const DOT_ADDRESS = '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5';
const boundary = vi.hoisted(() => ({
  copy: vi.fn(),
  extension: {} as { features?: unknown; trustedBuyCountryCode?: string | null },
  route: { params: {} as Record<string, string> },
}));

vi.mock('@/helpers', async (importOriginal) => ({ ...(await importOriginal<object>()), setClipboard: boundary.copy }));
vi.mock('@/consts/global', async (importOriginal) => ({ ...(await importOriginal<object>()), MOONPAY_API_KEY: 'moonpay-key', RAMP_API_KEY: 'ramp-key' }));
vi.mock('@/stores/extension', () => ({ useExtensionStore: () => boundary.extension }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => ({ getNetwork: () => undefined, allNetworks: [] }) }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => ({ accounts: [], balances: [], selectedWallet: { address: '' } }) }));
vi.mock('@/extension/messaging', () => ({ fetchEvmBalance: vi.fn(), getHistory: vi.fn(), toggleFavoriteNetwork: vi.fn() }));
vi.mock('@/extension/messaging/price', () => ({ getFiats: vi.fn() }));
vi.mock('@/router', () => ({ default: { push: vi.fn(), currentRoute: { value: { name: '' } } } }));
vi.mock('@/router/routes', () => ({ Components: {} }));
vi.mock('@/screens/wallet&asset/asset/History.vue', () => ({ default: { template: '<div />' } }));

import { getProviderUrl } from '@/helpers/currencies';
import { moonPayBuyAvailability } from '@/helpers/buyProviders';
import BuyPopup from '@/screens/wallet&asset/BuyPopup.vue';
import AssetHistory from '@/screens/wallet&asset/asset/AssetHistory.vue';

const setFlags = (fiat: Record<string, boolean>) => Object.assign(boundary.extension, { features: { fiat } });
const button = { props: ['text'], template: '<button type="button">{{ text }}</button>' };

const mountPopup = (providers: string[], address = DOT_ADDRESS, asset = 'DOT') =>
  mount(BuyPopup, {
    props: { asset, address, providers },
    global: { plugins: [i18n], stubs: { Popup: { template: '<div><slot /></div>' }, FButton: button } },
  });

// The page of one asset on its own network, as the production registry declares it.
const mountHistory = (network: string, providers: string[], symbol: string) => {
  boundary.route.params = { assetId: 'asset', selectedNetwork: network };
  return mount(AssetHistory, {
    props: { currency: { providers, symbol, balances: [{ name: network, isUtility: true }] } },
    global: { plugins: [createPinia()], mocks: { $route: boundary.route, $t: (key: string) => key }, stubs: { BorderButton: button, Blur: true } },
  });
};

const showsBuy = (network: string, providers: string[], symbol = 'DOT') => {
  const wrapper = mountHistory(network, providers, symbol);
  const shown = wrapper.find('[data-testid="buyBtn"]').exists();

  wrapper.unmount();
  return shown;
};

describe('Buy providers', () => {
  const open = vi.fn();

  beforeEach(() => {
    boundary.extension = reactive({});
    boundary.copy.mockReset().mockResolvedValue(true);
    open.mockReset();
    vi.stubGlobal('open', open);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('MoonPay EEA buy cutoff', () => {
    const cutoff = Date.parse('2027-01-08T00:00:00Z');

    beforeEach(() => {
      vi.spyOn(Date, 'now').mockReturnValue(cutoff);
      setFlags({ moonpay: true, ramp: true });
    });

    it('uses the full EEA, exact symbols and an inclusive UTC cutoff', () => {
      for (const code of 'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO'.split(' ')) {
        for (const asset of ['usdt', ' PyUsd ']) {
          expect(moonPayBuyAvailability(asset, code, cutoff - 1)).toBe('available');
          expect(moonPayBuyAvailability(asset, code)).toBe('restricted');
        }
      }
      for (const asset of ['USDC', 'TUSD', 'DOT', 'USDTX']) {
        expect(moonPayBuyAvailability(asset, 'FR')).toBe('available');
      }
    });

    it.each(['USDT', 'pyusd'])('keeps Ramp for %s and hides Buy only when no enabled provider remains', async (asset) => {
      boundary.extension.trustedBuyCountryCode = ' no ';
      expect(showsBuy('Ethereum', ['moonpay'], asset)).toBe(false);
      expect(showsBuy('Ethereum', ['moonpay', 'ramp'], asset)).toBe(true);
      expect(getProviderUrl('moonpay', asset, DOT_ADDRESS, 'NO')).toBeNull();
      const wrapper = mountPopup(['moonpay', 'ramp'], DOT_ADDRESS, asset);
      expect(wrapper.find('[data-testid="buyAddress"]').exists()).toBe(false);
      expect(wrapper.findAll('button').map((item) => item.text())).toEqual(['ramp']);
      await wrapper.vm.openProvider('moonpay');
      expect(open).not.toHaveBeenCalled();
      await wrapper.get('button').trigger('click');
      expect(open).toHaveBeenCalledExactlyOnceWith(getProviderUrl('ramp', asset, DOT_ADDRESS, 'NO'));
      expect(boundary.copy).not.toHaveBeenCalled();
      setFlags({ moonpay: true, ramp: false });
      expect(showsBuy('Ethereum', ['moonpay', 'ramp'], asset)).toBe(false);
    });

    it('keeps Send and Receive when an EEA update removes the last Buy option', async () => {
      const wrapper = mountHistory('Ethereum', ['moonpay'], 'USDT');
      expect(wrapper.find('[data-testid="buyBtn"]').exists()).toBe(true);
      boundary.extension.trustedBuyCountryCode = 'FI';
      await flushPromises();
      expect(wrapper.find('[data-testid="buyBtn"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="sendBtn"]').exists()).toBe(true);
      expect(wrapper.find('[data-testid="receiveBtn"]').exists()).toBe(true);
      wrapper.unmount();
    });

    it.each(['GB', 'CH', 'US', null, ''])('leaves eligibility to MoonPay outside the EEA or with country %s', async (country) => {
      boundary.extension.trustedBuyCountryCode = country;
      const wrapper = mountPopup(['moonpay'], DOT_ADDRESS, 'usdt');
      expect(wrapper.find('[data-testid="moonpayEeaNotice"]').exists()).toBe(!country);
      expect(showsBuy('Ethereum', ['moonpay'], 'usdt')).toBe(true);
      await wrapper.get('button').trigger('click');
      await flushPromises();
      expect(open).toHaveBeenCalledExactlyOnceWith(getProviderUrl('moonpay', 'usdt', DOT_ADDRESS, country));
    });

    it('rechecks the cutoff after an asynchronous copy, even with a previously enabled button', async () => {
      boundary.extension.trustedBuyCountryCode = 'IE';
      vi.mocked(Date.now).mockReturnValue(cutoff - 1);
      const wrapper = mountPopup(['moonpay'], DOT_ADDRESS, 'pyusd');
      let finish!: (copied: boolean) => void;
      boundary.copy.mockReturnValue(new Promise<boolean>((resolve) => { finish = resolve; }));
      await wrapper.get('button').trigger('click');
      vi.mocked(Date.now).mockReturnValue(cutoff);
      finish(true);
      await flushPromises();
      expect(open).not.toHaveBeenCalled();
    });
  });

  it('leaves the address MoonPay would ignore out of its link and asks MoonPay for the address form', () => {
    const url = new URL(getProviderUrl('moonpay', 'DOT', DOT_ADDRESS, null));

    expect(url.origin).toBe('https://buy.moonpay.com');
    expect(Object.fromEntries(url.searchParams)).toEqual({ apiKey: 'moonpay-key', currencyCode: 'dot', showWalletAddressForm: 'true' });
  });

  it('shows the address and copies it before MoonPay opens', async () => {
    setFlags({ moonpay: true, ramp: false });
    const wrapper = mountPopup(['moonpay', 'ramp', 'coinbase']);

    expect(wrapper.findAll('[data-testid="buyContentBtn"]').map((item) => item.text())).toEqual(['moonpay']);
    expect(wrapper.get('[data-testid="buyAddress"]').text()).toContain('send your DOT');
    expect(wrapper.get('[data-testid="buyAddressValue"]').text()).toBe(DOT_ADDRESS);

    let copied!: (done: boolean) => void;
    boundary.copy.mockReturnValue(new Promise<boolean>((resolve) => { copied = resolve; }));
    await wrapper.get('[data-testid="buyContentBtn"]').trigger('click');
    expect(boundary.copy).toHaveBeenCalledWith(DOT_ADDRESS);
    expect(open).not.toHaveBeenCalled();

    copied(true);
    await flushPromises();
    expect(open).toHaveBeenCalledExactlyOnceWith(getProviderUrl('moonpay', 'DOT', DOT_ADDRESS, null));
  });

  it('stays on the address after a failed copy and opens MoonPay on the next press', async () => {
    setFlags({ moonpay: true, ramp: false });
    boundary.copy.mockResolvedValue(false);
    const wrapper = mountPopup(['moonpay']);

    await wrapper.get('[data-testid="buyContentBtn"]').trigger('click');
    await flushPromises();
    expect(open).not.toHaveBeenCalled();
    expect(wrapper.get('[data-testid="buyCopyFailed"]').attributes('role')).toBe('alert');

    await wrapper.get('[data-testid="buyContentBtn"]').trigger('click');
    await flushPromises();
    expect(open).toHaveBeenCalledOnce();
  });

  it('opens MoonPay without a copy when the wallet has no address on the network', async () => {
    setFlags({ moonpay: true, ramp: false });
    const wrapper = mountPopup(['moonpay'], '');

    expect(wrapper.find('[data-testid="buyAddress"]').exists()).toBe(false);
    await wrapper.get('[data-testid="buyContentBtn"]').trigger('click');
    await flushPromises();
    expect(boundary.copy).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
  });

  it.each([
    ['Polkadot', ['moonpay', 'ramp', 'coinbase'], true],
    ['Polkadot AssetHub', ['moonpay', 'ramp'], true],
    ['Kusama', ['ramp', 'coinbase'], false],
    ['Kusama AssetHub', ['ramp'], false],
    ['Encointer on Kusama', ['ramp'], false],
    ['Ethereum', ['coinbase'], false],
  ])('with Ramp off, the %s page with %j shows Buy: %s', (network, providers, shown) => {
    setFlags({ moonpay: true, ramp: false });
    expect(showsBuy(network, providers)).toBe(shown);
  });

  it('shows Buy for a Ramp-only token while the remote flag still allows Ramp', () => {
    setFlags({ moonpay: true, ramp: true });
    expect(showsBuy('Kusama AssetHub', ['ramp'])).toBe(true);
  });
});
