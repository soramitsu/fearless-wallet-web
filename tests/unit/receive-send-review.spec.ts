import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeIrohaI105Address } from '@/util/iroha';
import { i18n, languageOptions } from '@/locales';
import { bitcoinRecoveryMessages } from '@/locales/bitcoinRecoveryMessages';

const mocks = vi.hoisted(() => ({
  irohaAddress: '',
  copy: vi.fn(),
  save: vi.fn(),
  encode: vi.fn(),
  wallet: { address: 'public-wallet', name: 'Test wallet' },
  balances: [] as unknown[],
  accounts: [] as unknown[],
  networks: [] as { name: string; assets: { symbol: string; id?: string; precision?: number }[]; ecosystem?: string; chainId?: string; disabled?: boolean }[],
}));
vi.mock('@/helpers', async (importOriginal) => ({ ...(await importOriginal<object>()), setClipboard: mocks.copy }));
vi.mock('file-saver', () => ({ saveAs: mocks.save }));
vi.mock('qrcode', () => ({ default: { toDataURL: mocks.encode } }));
vi.mock('@/helpers/numbers', async (importOriginal) => ({ ...(await importOriginal<object>()), addNumbers: () => '1.1' }));
vi.mock('@/helpers/currencies', async (importOriginal) => ({ ...(await importOriginal<object>()), getUtilityAsset: () => ({ symbol: 'DOT' }) }));
vi.mock('@/util/BaseApi', () => ({
  default: {
    isBitcoinNetwork: (network: string) => network.startsWith('Bitcoin'),
    validateAddress: (address: string) => address === 'bc1-next-address',
    isEthereumNetwork: (network: string) => ['ethereum', 'polygon', 'moonbeam'].includes(network.toLowerCase()),
    formatAddress: (_: unknown, network: string) => `${network}-complete-public-address-0123456789abcdef`,
  },
}));
vi.mock('@/helpers/receiveAddress', () => ({
  receiveAddressForNetwork: (_wallet: unknown, _account: unknown, network: { name: string }) =>
    network.name === 'SORA Nexus' ? mocks.irohaAddress : `${network.name}-complete-public-address-0123456789abcdef`,
}));
vi.mock('@/stores/accounts', () => ({
  useAccountsStore: () => ({
    selectedWallet: mocks.wallet,
    get accounts() { return mocks.accounts; },
    portfolioView: { showTestnets: false },
    selectedNetwork: 'all',
    get balances() {
      return mocks.balances;
    },
    fiatSymbol: '$',
  }),
}));
vi.mock('@/stores/networks', () => ({
  useNetworksStore: () => ({
    getNetwork: (name: string) =>
      mocks.networks.find((network) => network.name.toLowerCase() === name.toLowerCase()) ?? { assets: [] },
    get allNetworks() {
      return mocks.networks;
    },
    getAssetPrice: () => ({ price: 0 }),
  }),
}));
vi.mock('@/consts/global', async (importOriginal) => ({ ...(await importOriginal<object>()), IS_EXTENSION: false }));
vi.mock('@/screens/wallet&asset/TransferForm.vue', () => ({ default: { template: '<section><slot name="step2" /></section>' } }));
import ReceiveForm from '@/screens/wallet&asset/ReceiveForm.vue';
import SendForm from '@/screens/wallet&asset/SendForm.vue';
import QR from '@/components/QR.vue';

const translate = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);
const globalFor = (params: Record<string, string>) => ({
  mocks: { $t: translate, $n: (n: number) => String(n), $route: { params }, $router: { back: vi.fn() } },
  stubs: {
    AboveForm: { name: 'AboveForm', props: ['header'], template: '<main><slot /></main>' },
    QR: { props: ['payload'], template: '<div data-qr :data-payload="payload" />' },
    Alert: { template: '<div data-alert><slot /></div>' },
    InputWithIcon: true,
    SelectPopup: true,
    Icon: true,
    Tooltip: true,
    BorderButton: true,
    FButton: true,
    FInput: true,
    InfoRow: true,
    FCorners: { template: '<div><slot /></div>' },
  },
});
const global = globalFor({ network: 'Polkadot', assetId: 'dot' });

const DOT = '887a17c7-1370-4de0-97dd-5422e294fa75';
const KSM = '1e0c2ec6-935f-49bd-a854-5e12ee6c9f1b';
const DAI = '0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1';

const group = (id: string, network: string, symbol: string, currencyId?: string) => ({
  groupId: id,
  symbol,
  tokenName: symbol,
  icon: symbol,
  priceId: symbol,
  balances: [{ id, currencyId, name: network.toLowerCase(), symbol, icon: network, isUtility: false, precision: 10 }],
});

describe('public transfer review data', () => {
  beforeEach(() => {
    mocks.balances = [];
    mocks.networks = ['Polkadot', 'Kusama'].map((name) => ({ name, assets: [] }));
  });

  it('uses the same full selected-network address for text, copy and QR', async () => {
    const wrapper = mount(ReceiveForm, { global });
    await flushPromises();
    for (const network of ['Polkadot', 'Kusama']) {
      await wrapper.setData({ selectedNetwork: network });
      const address = `${network}-complete-public-address-0123456789abcdef`;
      expect(wrapper.get('.full-address').text()).toBe(address);
      expect(wrapper.get('[data-qr]').attributes('data-payload')).toBe(address);
      const copy = wrapper.get('button[data-testid="copyAddress"]');
      expect(copy.attributes('aria-label')).toBe('common.copyToClipboard');
      await copy.trigger('click');
      expect(mocks.copy).toHaveBeenLastCalledWith(address);
    }
    wrapper.unmount();
  });
  it('shows every recipient character and destination network in Send confirmation', async () => {
    const wrapper = mount(SendForm, { global });
    const recipient = '1234567890abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
    await wrapper.setData({ recipient, selectedNetwork: 'Destination network with a long name' });
    expect(wrapper.get('[data-testid="toAddress"]').text()).toBe(recipient);
    expect(wrapper.get('[data-testid="reviewNetwork"]').text()).toBe('Destination network with a long name');
    wrapper.unmount();
  });
});

describe('Receive exports', () => {
  const png = (address: string) => `data:image/png;base64,${btoa(address)}`;
  const write = vi.fn();
  const button = { props: ['disabled'], template: '<button :disabled="disabled" />' };
  const open = () => mount(ReceiveForm, {
    global: { ...global, components: { QR }, stubs: { ...global.stubs, QR: false, BorderButton: button, FButton: button } },
  });
  const dataUrl = (blob: Blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });

  beforeEach(() => {
    mocks.networks = ['Polkadot', 'Kusama'].map((name) => ({ name, assets: [] }));
    mocks.balances = [];
    mocks.save.mockReset();
    mocks.encode.mockReset().mockImplementation(async (address: string) => png(address));
    write.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { userAgent: 'Chrome', clipboard: { write } });
    vi.stubGlobal('ClipboardItem', class {
      constructor(public data: Record<string, Blob>) {}
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('disables both exports until the current image is ready, including during a switch', async () => {
    const wrapper = open();
    await flushPromises();
    const save = wrapper.get('[data-testid="saveQR"]');
    const copy = wrapper.get('[data-testid="copyQR"]');
    expect(save.attributes('disabled')).toBeUndefined();
    let finish!: (value: string) => void;
    mocks.encode.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
    await wrapper.setData({ selectedNetwork: 'Kusama' });
    expect(save.attributes('disabled')).toBeDefined();
    expect(copy.attributes('disabled')).toBeDefined();
    finish(png(wrapper.get('.full-address').text()));
    await flushPromises();
    expect(save.attributes('disabled')).toBeUndefined();
    expect(copy.attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('saves the exact displayed PNG under the address at the click even across a network switch', async () => {
    const wrapper = open();
    await flushPromises();
    const address = wrapper.get('.full-address').text();
    const image = wrapper.get('img').attributes('src');
    let finish: BlobCallback | undefined;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => { finish = callback; });
    await wrapper.get('[data-testid="saveQR"]').trigger('click');
    await wrapper.setData({ selectedNetwork: 'Kusama' });
    finish?.(new Blob([address], { type: 'image/png' }));
    await flushPromises();
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), `${address}.png`);
    expect(await dataUrl(mocks.save.mock.calls[0][0])).toBe(image);
    wrapper.unmount();
  });

  it('copies the displayed PNG and only confirms a successful write on the same address', async () => {
    const wrapper = open();
    await flushPromises();
    const copy = wrapper.get('[data-testid="copyQR"]');
    write.mockRejectedValueOnce(new Error('clipboard denied'));
    await copy.trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="status"]').text()).toContain('ux.retry');
    expect(wrapper.text()).not.toContain('common.copied');
    await copy.trigger('click');
    await flushPromises();
    const item = write.mock.calls[1][0][0];
    expect(await dataUrl(item.data['image/png'])).toBe(wrapper.get('img').attributes('src'));
    expect(wrapper.get('[role="status"]').text()).toContain('common.copiedValue');
    let finish!: (success: boolean) => void;
    mocks.copy.mockReturnValueOnce(new Promise<boolean>((resolve) => { finish = resolve; }));
    await wrapper.get('[data-testid="copyAddress"]').trigger('click');
    await wrapper.setData({ selectedNetwork: 'Kusama' });
    finish(true);
    await flushPromises();
    expect(wrapper.text()).not.toContain('common.copied');
    wrapper.unmount();
  });

  it('hides unsupported PNG copy and offers a retry if QR generation fails', async () => {
    vi.stubGlobal('ClipboardItem', undefined);
    mocks.encode.mockRejectedValueOnce(new Error('cannot encode'));
    const wrapper = open();
    await flushPromises();
    expect(wrapper.find('[data-testid="copyQR"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="saveQR"]').attributes('disabled')).toBeDefined();
    await wrapper.get('[data-testid="retryQR"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('img').attributes('src')).toBe(png(wrapper.get('.full-address').text()));
    expect(wrapper.get('[data-testid="saveQR"]').attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('does not report a copied address if the browser refuses or lacks text clipboard access', async () => {
    const { setClipboard } = await vi.importActual<typeof import('@/helpers')>('@/helpers');
    const wrapper = open();
    const copy = wrapper.get('[data-testid="copyAddress"]');
    const writeText = vi.fn().mockRejectedValueOnce(new Error('permission denied')).mockResolvedValue(undefined);
    for (const clipboard of [undefined, { writeText }, { writeText }]) {
      vi.stubGlobal('navigator', { clipboard });
      mocks.copy.mockImplementationOnce(setClipboard);
      await copy.trigger('click');
      await flushPromises();
      expect(wrapper.get('[role="status"]').text()).toBe(writeText.mock.calls.length === 2 ? 'common.copied' : 'ux.retry');
    }
    expect(writeText).toHaveBeenLastCalledWith(wrapper.get('.full-address').text());
    wrapper.unmount();
  });
});

describe('network-explicit Receive', () => {
  beforeEach(() => {
    mocks.irohaAddress = encodeIrohaI105Address('11'.repeat(32), 'nexus');
    mocks.networks = [
      { name: 'Ethereum', assets: [{ symbol: 'eth' }] },
      { name: 'Polkadot', assets: [{ symbol: 'dot' }] },
      { name: 'Polkadot AssetHub', assets: [{ symbol: 'dot' }] },
      { name: 'Kusama', assets: [{ symbol: 'ksm' }] },
      { name: 'Kusama AssetHub', assets: [{ symbol: 'ksm' }] },
      { name: 'Encointer on Kusama', assets: [{ symbol: 'ksm' }] },
      { name: 'Moonbeam', assets: [{ symbol: 'glmr' }] },
      { name: 'SORA Nexus', assets: [{ symbol: 'xor' }], ecosystem: 'iroha' },
      { name: 'Bitcoin', assets: [{ symbol: 'btc' }], ecosystem: 'bitcoin' },
      { name: 'Solana', assets: [{ symbol: 'sol' }], ecosystem: 'solana' },
    ];
    mocks.balances = [
      group('usdt-eth', 'Ethereum', 'usdt'),
      group(DOT, 'Polkadot', 'dot'),
      group(DOT, 'Polkadot AssetHub', 'dot'),
      group('usdt-assethub', 'Polkadot AssetHub', 'usdt', '1984'),
      group(KSM, 'Kusama', 'ksm'),
      group(KSM, 'Kusama AssetHub', 'ksm'),
      group(KSM, 'Encointer on Kusama', 'ksm'),
      group('xcdot-moonbeam', 'Moonbeam', 'xcDOT'),
      group('xor-nexus', 'SORA Nexus', 'xor'),
      group('btc', 'Bitcoin', 'btc'),
      group('sol', 'Solana', 'sol'),
    ];
  });

  it('names the asset and network in the title, chip and warning, with the EVM note', async () => {
    const wrapper = mount(ReceiveForm, { global: globalFor({ assetId: 'usdt-eth', network: 'Ethereum' }) });
    await flushPromises();

    expect(wrapper.getComponent({ name: 'AboveForm' }).props('header')).toEqual({
      text: 'assets.receiveTokenTitle',
      localeProps: { symbol: 'USDT' },
    });
    expect(wrapper.get('[data-testid="receiveNetworkChip"]').text()).toBe('assets.onNetwork {"network":"Ethereum"}');

    const warning = wrapper.get('[data-testid="receiveOnlyOnNetwork"]').text();
    expect(warning).toContain('assets.receiveOnlyOnNetwork');
    expect(warning).toContain('"symbol":"USDT"');
    expect(warning).toContain('"network":"Ethereum"');
    expect(wrapper.find('[data-testid="receiveEvmSameAddress"]').exists()).toBe(true);
    // The warning sits under the QR code.
    expect(wrapper.get('[data-qr]').element.compareDocumentPosition(wrapper.get('[data-alert]').element)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    wrapper.unmount();
  });

  it('drops the EVM note on Substrate networks and recomputes on a network switch', async () => {
    const wrapper = mount(ReceiveForm, { global: globalFor({ assetId: DOT, network: 'Polkadot AssetHub' }) });
    await flushPromises();
    await wrapper.setData({ selectedNetwork: 'Polkadot' });

    expect(wrapper.get('[data-testid="receiveOnlyOnNetwork"]').text()).toContain('"network":"Polkadot"');
    expect(wrapper.get('[data-testid="receiveOnlyOnNetwork"]').text()).toContain('"symbol":"DOT"');
    expect(wrapper.find('[data-testid="receiveEvmSameAddress"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('lists every network holding the same registry asset, also when opened from AssetHub', async () => {
    const wrapper = mount(ReceiveForm, { global: globalFor({ assetId: KSM, network: 'Kusama AssetHub' }) });
    await flushPromises();

    const names = (wrapper.vm as unknown as { assetNetworks: { name: string }[] }).assetNetworks.map(({ name }) => name);
    expect(names).toEqual(['Kusama', 'Kusama AssetHub', 'Encointer on Kusama']);
    wrapper.unmount();
  });

  it('withholds disabled networks on asset entry and in the picker', () => {
    mocks.networks.find(({ name }) => name === 'Kusama')!.disabled = true;
    const wrapper = mount(ReceiveForm, { global: globalFor({ assetId: KSM, network: 'Kusama' }) });
    expect(wrapper.find('[data-qr]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="copyAddress"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('walletHome.picker.addressUnavailable');
    const vm = wrapper.vm as unknown as { assetNetworks: { name: string }[] };
    expect(vm.assetNetworks.map(({ name }) => name)).toEqual(['Kusama AssetHub', 'Encointer on Kusama']);
    wrapper.unmount();
  });

  it('resolves the canonical id from the portfolio without offering unrelated networks', async () => {
    const wrapper = mount(ReceiveForm, { global: globalFor({ assetId: '1984', network: 'Polkadot AssetHub' }) });
    await flushPromises();

    const vm = wrapper.vm as unknown as { receiveSymbol: string; assetNetworks: { name: string }[] };
    expect(vm.receiveSymbol).toBe('USDT');
    expect(vm.assetNetworks.map(({ name }) => name)).toEqual(['Polkadot AssetHub']);
    wrapper.unmount();
  });

  it('names the network utility token when the asset is not on the selected network', async () => {
    const wrapper = mount(ReceiveForm, { global: globalFor({ assetId: 'usdt-eth', network: 'Ethereum' }) });
    await flushPromises();
    await wrapper.setData({ selectedNetwork: 'Kusama' });

    expect(wrapper.get('[data-testid="receiveOnlyOnNetwork"]').text()).toContain('"symbol":"KSM"');
    expect(wrapper.get('[data-testid="receiveOnlyOnNetwork"]').text()).toContain('"network":"Kusama"');
    wrapper.unmount();
  });

  it.each([32, 1952, 2592])('withholds copy and QR for an unverified Nexus account of size %i', async (size) => {
    mocks.irohaAddress = size === 32 ? 'malformed-address' : encodeIrohaI105Address('01'.repeat(size), 'nexus');
    // Without a recognized network id the wallet cannot verify a new suite.
    const wrapper = mount(ReceiveForm, { global: globalFor({ assetId: 'xor-nexus', network: 'SORA Nexus' }) });
    await flushPromises();
    expect(wrapper.get('[data-testid="nexusReceiveUnavailable"]').text()).toContain('nexusKey.unavailable');
    expect(wrapper.find('[data-testid="copyAddress"]').exists()).toBe(false);
    expect(wrapper.find('[data-qr]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="saveQR"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('says before the QR code that this version cannot send from an Iroha network', async () => {
    const wrapper = mount(ReceiveForm, { global: globalFor({ assetId: 'xor-nexus', network: 'SORA Nexus' }) });
    await flushPromises();

    const note = wrapper.get('[data-testid="receiveSendUnavailable"]');
    expect(note.text()).toContain('assets.receiveSendUnavailable');
    expect(note.text()).toContain('"symbol":"XOR"');
    expect(note.text()).toContain('"network":"SORA Nexus"');
    expect(note.element.compareDocumentPosition(wrapper.get('[data-qr]').element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // The usual network warning still follows the QR code.
    expect(wrapper.get('[data-testid="receiveOnlyOnNetwork"]').text()).toContain('"network":"SORA Nexus"');

    await wrapper.setData({ selectedNetwork: 'Polkadot' });
    expect(wrapper.find('[data-testid="receiveSendUnavailable"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it.each([
    ['btc', 'Bitcoin'],
    ['sol', 'Solana'],
  ])('never shows paused copy on %s Receive, whose send ships enabled', async (assetId, network) => {
    const wrapper = mount(ReceiveForm, { global: globalFor({ assetId, network }) });
    await flushPromises();

    expect(wrapper.find('[data-testid="receiveSendUnavailable"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="receiveOnlyOnNetwork"]').text()).toContain(`"network":"${network}"`);
    wrapper.unmount();
  });

  it('shows the native ticker for xc assets on Substrate EVM networks', async () => {
    const wrapper = mount(ReceiveForm, { global: globalFor({ assetId: 'xcdot-moonbeam', network: 'Moonbeam' }) });
    await flushPromises();

    expect(wrapper.get('[data-testid="receiveOnlyOnNetwork"]').text()).toContain('"symbol":"DOT"');
    expect(wrapper.find('[data-testid="receiveEvmSameAddress"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe('Receive starting from a network', () => {
  beforeEach(() => {
    mocks.accounts = [];
    mocks.networks = [
      { name: 'Polkadot', ecosystem: 'substrate', assets: [{ id: DOT, symbol: 'dot' }] },
      { name: 'Polkadot AssetHub', ecosystem: 'substrate', assets: [{ id: DOT, symbol: 'dot' }, { id: 'usdt', symbol: 'usdt' }] },
    ];
    mocks.balances = [];
  });

  const mountNetwork = (network: string) => {
    const global = globalFor({ network });
    return mount(ReceiveForm, {
      global: {
        ...global,
        stubs: {
          ...global.stubs,
          InputWithIcon: {
            props: ['value', 'placeholder'],
            emits: ['click'],
            template: `<button @click="$emit('click')">{{ placeholder }} {{ value }}</button>`,
          },
          SelectPopup: {
            props: ['options'],
            emits: ['toggleValue'],
            template: `<div><button v-for="option in options" :key="option.value" :data-value="option.value" @click="$emit('toggleValue', option.value)">{{ option.name }}</button></div>`,
          },
        },
      },
    });
  };

  it('shows the address and QR immediately, and lets the recipient choose and clear a token', async () => {
    const wrapper = mountNetwork('Polkadot AssetHub');
    const address = 'Polkadot AssetHub-complete-public-address-0123456789abcdef';

    expect(wrapper.getComponent({ name: 'AboveForm' }).props('header')).toBe('assets.receiveFunds');
    expect(wrapper.get('.full-address').text()).toBe(address);
    expect(wrapper.get('[data-qr]').attributes('data-payload')).toBe(address);
    await wrapper.get('[data-testid="copyAddress"]').trigger('click');
    expect(mocks.copy).toHaveBeenLastCalledWith(address);
    expect(wrapper.get('[data-testid="receiveOnlyOnNetwork"]').text()).toContain('walletHome.picker.networkWarning');

    await wrapper.get('[data-testid="receiveToken"]').trigger('click');
    await wrapper.get('[data-value="usdt"]').trigger('click');
    expect(wrapper.get('[data-testid="receiveToken"]').text()).toContain('USDT');
    expect(wrapper.get('[data-testid="receiveOnlyOnNetwork"]').text()).toContain('"symbol":"USDT"');
    expect(wrapper.get('[data-qr]').attributes('data-payload')).toBe(address);

    await wrapper.get('[data-testid="receiveToken"]').trigger('click');
    await wrapper.get('[data-value=""]').trigger('click');
    expect(wrapper.getComponent({ name: 'AboveForm' }).props('header')).toBe('assets.receiveFunds');
    expect(wrapper.get('.full-address').text()).toBe(address);
    wrapper.unmount();
  });

  it('clears the token and shows only tokens on the newly selected network', async () => {
    const wrapper = mountNetwork('Polkadot AssetHub');
    await wrapper.get('[data-testid="receiveToken"]').trigger('click');
    await wrapper.get('[data-value="usdt"]').trigger('click');
    await wrapper.get('[data-testid="selectedNetwork"]').trigger('click');
    await wrapper.get('[data-value="Polkadot"]').trigger('click');

    expect(wrapper.get('[data-testid="receiveToken"]').text()).toContain('walletHome.picker.noToken');
    expect(wrapper.get('[data-qr]').attributes('data-payload')).toBe('Polkadot-complete-public-address-0123456789abcdef');
    await wrapper.get('[data-testid="receiveToken"]').trigger('click');
    expect(wrapper.find('[data-value="usdt"]').exists()).toBe(false);
    expect(wrapper.get(`[data-value="${DOT}"]`).text()).toBe('DOT');
    wrapper.unmount();
  });

  it('uses the next unused Bitcoin address before and after choosing BTC', async () => {
    mocks.networks = [{ name: 'Bitcoin', ecosystem: 'bitcoin', assets: [{ id: 'btc', symbol: 'btc' }] }];
    mocks.accounts = [{ address: mocks.wallet.address, universalWallet: { publicAccounts: [{ ecosystem: 'bitcoin', address: 'bc1-base-address' }] } }];
    const bitcoin = group('btc', 'Bitcoin', 'btc');
    Object.assign(bitcoin.balances[0], {
      address: mocks.wallet.address,
      bitcoinAddresses: [{ change: 0, index: 0, address: 'Bitcoin-complete-public-address-0123456789abcdef' }],
      bitcoinNextReceiveAddress: 'bc1-next-address',
    });
    mocks.balances = [bitcoin];
    const wrapper = mountNetwork('Bitcoin');

    expect(wrapper.get('.full-address').text()).toBe('bc1-next-address');
    await wrapper.get('[data-testid="receiveToken"]').trigger('click');
    await wrapper.get('[data-value="btc"]').trigger('click');
    expect(wrapper.get('[data-qr]').attributes('data-payload')).toBe('bc1-next-address');
    wrapper.unmount();
  });

  it.each([
    ['another-wallet', 'Bitcoin-complete-public-address-0123456789abcdef'],
    [mocks.wallet.address, 'another-bitcoin-account'],
  ])('ignores Bitcoin discovery for a different owner or receiving branch (%s, %s)', (owner, base) => {
    mocks.networks = [{ name: 'Bitcoin', ecosystem: 'bitcoin', assets: [{ id: 'btc', symbol: 'btc' }] }];
    const bitcoin = group('btc', 'Bitcoin', 'btc');
    Object.assign(bitcoin.balances[0], {
      address: owner,
      bitcoinAddresses: [{ change: 0, index: 0, address: base }],
      bitcoinNextReceiveAddress: 'bc1-next-address',
    });
    mocks.balances = [bitcoin];
    const wrapper = mount(ReceiveForm, { global: globalFor({ network: 'Bitcoin', assetId: 'btc' }) });
    expect(wrapper.get('[data-qr]').attributes('data-payload')).toBe('Bitcoin-complete-public-address-0123456789abcdef');
    wrapper.unmount();
  });

  it('withholds the address on an unknown or incompatible network', () => {
    mocks.networks.push({ name: 'Solana', ecosystem: 'solana', assets: [] });
    for (const network of ['Unknown', 'Solana']) {
      const wrapper = mountNetwork(network);
      expect(wrapper.find('[data-qr]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="copyAddress"]').exists()).toBe(false);
      expect(wrapper.text()).toContain('walletHome.picker.addressUnavailable');
      wrapper.unmount();
    }
  });
});

describe('Receive within an approved token group', () => {
  // Registry chain ids and assets as the reviewed snapshot (and the bundled DOT group) has them.
  const PEOPLE_DOT = 'bb56f037-6f96-45e6-9b3c-c9059bf0f731';
  const HYDRATION_DOT = '4697396b-37c4-426f-a36a-fda1935f365a';

  beforeEach(() => {
    mocks.networks = [
      { name: 'Polkadot', chainId: '91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3', ecosystem: 'substrate', assets: [{ id: DOT, symbol: 'dot', precision: 10 }] },
      { name: 'Polkadot AssetHub', chainId: '68d56f15f85d3136970ec16946040bc1752654e906147f7e43e9d539d7c3de2f', ecosystem: 'substrate', assets: [{ id: DOT, symbol: 'dot', precision: 10 }] },
      { name: 'Polkadot People', chainId: '67fa177a097bfa18f77ea95ab56e9bcdfeb0e5b8a40e46298bb93e16b6fc5008', ecosystem: 'substrate', assets: [{ id: PEOPLE_DOT, symbol: 'dot', precision: 10 }] },
      { name: 'Hydration', chainId: 'afdc188f45c71dacbaa0b62e16a91f726c7b8699a9748cdf715459de6b7f366d', ecosystem: 'substrate', assets: [{ id: 'hdx', symbol: 'hdx', precision: 12 }, { id: HYDRATION_DOT, symbol: 'dot', precision: 10 }] },
      { name: 'Bifrost', chainId: '9f28c6a68e0fc9646eff64935684f6eeeece527e37bbe1f213d22caa1d9d6bed', ecosystem: 'substrate', assets: [{ id: 'vdot', symbol: 'vdot', precision: 10 }] },
    ];
    mocks.balances = [
      group(DOT, 'Polkadot', 'dot'),
      group(DOT, 'Polkadot AssetHub', 'dot'),
      group(PEOPLE_DOT, 'Polkadot People', 'dot'),
      group(HYDRATION_DOT, 'Hydration', 'dot'),
      group('vdot', 'Bifrost', 'vdot'),
    ];
  });

  it('lists every DOT network of the group, never a derivative, and moves to that network’s DOT', async () => {
    const wrapper = mount(ReceiveForm, { global: globalFor({ assetId: DOT, network: 'Polkadot' }) });
    await flushPromises();

    const vm = wrapper.vm as unknown as {
      assetNetworks: { name: string }[];
      selectedAssetId: string;
      toggleSelectedNetwork: (value: string) => void;
    };
    expect(vm.assetNetworks.map(({ name }) => name)).toEqual(['Polkadot', 'Polkadot AssetHub', 'Polkadot People', 'Hydration']);

    vm.toggleSelectedNetwork('Hydration');
    await flushPromises();

    expect(vm.selectedAssetId).toBe(HYDRATION_DOT);
    const warning = wrapper.get('[data-testid="receiveOnlyOnNetwork"]').text();
    expect(warning).toContain('"symbol":"DOT"');
    expect(warning).toContain('"network":"Hydration"');
    expect(wrapper.get('[data-qr]').attributes('data-payload')).toBe('Hydration-complete-public-address-0123456789abcdef');
    wrapper.unmount();
  });
});

describe('network-explicit Send confirmation', () => {
  beforeEach(() => {
    mocks.networks = [
      { name: 'Arbitrum One', assets: [{ symbol: 'eth' }] },
      { name: 'OP Mainnet', assets: [{ symbol: 'eth' }] },
      { name: 'Polkadot AssetHub', assets: [{ symbol: 'dot' }] },
    ];
    mocks.balances = [
      group(DAI, 'Arbitrum One', 'dai'),
      group(DAI, 'OP Mainnet', 'dai'),
      group('usdt-assethub', 'Polkadot AssetHub', 'usdt', '1984'),
    ];
  });

  it('puts the Network row first and resolves the asset on that network', async () => {
    const wrapper = mount(SendForm, { global: globalFor({ assetId: DAI, network: 'op mainnet' }) });
    await flushPromises();

    const rows = wrapper.findAll('.row');
    expect(rows[0].attributes('data-testid')).toBe('reviewNetworkRow');
    expect(rows[0].text()).toContain('common.network');
    expect(wrapper.get('[data-testid="reviewNetwork"]').text()).toBe('OP Mainnet');
    expect((wrapper.vm as unknown as { currency: { balances: { name: string }[] } }).currency.balances[0].name).toBe(
      'op mainnet'
    );
    wrapper.unmount();
  });

  it('shows the asset symbol when opened with the portfolio canonical id', async () => {
    const wrapper = mount(SendForm, { global: globalFor({ assetId: '1984', network: 'Polkadot AssetHub' }) });
    await flushPromises();

    expect((wrapper.vm as unknown as { selectedAssetUpper: string }).selectedAssetUpper).toBe('USDT');
    wrapper.unmount();
  });
});

describe('Send flow strings in every shipped locale', () => {
  // Keys named in the Send screens and their result messages, read from the sources so a new
  // key cannot silently fall back to English (common.network once did in Russian).
  const sources = [
    'src/screens/wallet&asset/SendForm.vue',
    'src/screens/wallet&asset/asset/BitcoinRecovery.vue',
    'src/screens/wallet&asset/EditAddressBook.vue',
    'src/screens/wallet&asset/TransferForm.vue',
    'src/screens/wallet&asset/ConfirmationPasswordPopup.vue',
    'src/helpers/transferErrors.ts',
    'src/helpers/transactionFailure.ts',
  ];
  const keys = [
    ...new Set(
      sources.flatMap((path) => {
        const source = readFileSync(resolve(__dirname, '../..', path), 'utf8');

        return [
          ...source.matchAll(/\$t\(\s*'([A-Za-z]+\.[\w.]+)'/gu),
          ...source.matchAll(/(?:text|placeholder|header|headerText)="([A-Za-z]+\.[A-Za-z][\w.]*)"/gu),
          ...source.matchAll(/'((?:assets|common|ux|crossChainPage|accounts)\.[A-Za-z][\w.]*)'/gu),
        ].map(([, key]) => key);
      })
    ),
  ].sort();
  const lookup = (messages: Record<string, unknown>, key: string) =>
    key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages);

  it('finds the keys it checks', () => {
    expect(keys).toEqual(
      expect.arrayContaining([
        'common.network',
        'assets.transactionUnconfirmed',
        'assets.bitcoinPreviousSendOnNetwork',
        ...Object.keys(bitcoinRecoveryMessages['en-EN'].assets).map((key) => `assets.${key}`),
      ])
    );
  });

  // Inspect the registered locale directly. Calling t() here could hide
  // missing messages by silently falling back to a different language.
  it.each(languageOptions.map(({ value }) => value))('registers every Send flow key in %s', (lang) => {
    const messages = i18n.global.getLocaleMessage(lang);
    expect(keys.filter((key) => typeof lookup(messages, key) !== 'string')).toEqual([]);
    const recovery = bitcoinRecoveryMessages[lang === 'ru-RU' ? lang : 'en-EN'].assets;
    for (const [key, warning] of Object.entries(recovery)) {
      expect(lookup(messages, `assets.${key}`)).toBe(warning);
      expect(warning.trim()).not.toBe('');
    }
  });
});
