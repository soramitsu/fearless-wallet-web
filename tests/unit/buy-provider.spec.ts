import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { reactive } from 'vue';
import { i18n } from '@/locales';

const DOT_ADDRESS = '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5';
const boundary = vi.hoisted(() => ({ copy: vi.fn(), extension: {} as { features?: unknown }, route: { params: {} as Record<string, string> } }));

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
import BuyPopup from '@/screens/wallet&asset/BuyPopup.vue';
import AssetHistory from '@/screens/wallet&asset/asset/AssetHistory.vue';

const setFlags = (fiat: Record<string, boolean>) => Object.assign(boundary.extension, { features: { fiat } });
const button = { props: ['text'], template: '<button type="button">{{ text }}</button>' };

const mountPopup = (providers: string[], address = DOT_ADDRESS) =>
  mount(BuyPopup, {
    props: { asset: 'DOT', address, providers },
    global: { plugins: [i18n], stubs: { Popup: { template: '<div><slot /></div>' }, FButton: button } },
  });

// The page of one asset on its own network, as the production registry declares it.
const showsBuy = (network: string, providers: string[]) => {
  boundary.route.params = { assetId: 'asset', selectedNetwork: network };
  const wrapper = mount(AssetHistory, {
    props: { currency: { providers, balances: [{ name: network, isUtility: true }] } },
    global: { plugins: [createPinia()], mocks: { $route: boundary.route, $t: (key: string) => key }, stubs: { BorderButton: button, Blur: true } },
  });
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

  afterEach(() => vi.unstubAllGlobals());

  it('leaves the address MoonPay would ignore out of its link and asks MoonPay for the address form', () => {
    const url = new URL(getProviderUrl('moonpay', 'DOT', DOT_ADDRESS));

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
    expect(open).toHaveBeenCalledExactlyOnceWith(getProviderUrl('moonpay', 'DOT', DOT_ADDRESS));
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
