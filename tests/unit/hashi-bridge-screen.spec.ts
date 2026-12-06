import { computed, defineComponent, h, type PropType } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import type { HashiAssetOption, HashiTransferRecord, ResponseHashiQuote } from '@/hashi/types';
import { hashiBridgeMessages } from '@/locales/hashiBridgeMessages';

const XOR = '0x0200000000000000000000000000000000000000000000000000000000000000';
const CEL = '0x009e114047177344617fd5ea6befbe757d91e85fdd696e63abd72646feec69d1';
const E18 = 10n ** 18n;

const flat = (messages: Record<string, unknown>, prefix = ''): Record<string, string> =>
  Object.entries(messages).reduce<Record<string, string>>((result, [key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;

    if (typeof value === 'string') result[path] = value;
    else Object.assign(result, flat(value as Record<string, unknown>, path));

    return result;
  }, {});
const english = flat(hashiBridgeMessages['en-EN']);
const translate = (key: string, params: Record<string, unknown> = {}): string =>
  (english[key] ?? key).replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name] ?? ''));

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  accountsStore: { selectedWallet: { address: 'cnWallet', name: 'Wallet' } },
  getHashiAssets: vi.fn(),
  quoteHashiTransfer: vi.fn(),
  sendHashiTransfer: vi.fn(),
  getHashiTransfers: vi.fn(),
  quoteHashiContinue: vi.fn(),
  continueHashiTransfer: vi.fn(),
}));

vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/consts/global', () => ({ CONTENT_FORM_HEIGHT: 500, IS_PRODUCTION: true, IS_EXTENSION: true }));
vi.mock('@/router/routes', () => ({ Components: { AccountAccessRecovery: 'AccountAccessRecovery' } }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => mocks.accountsStore }));
vi.mock('@/locales/useI18n', () => ({ useI18n: () => ({ t: translate, tc: translate }) }));
vi.mock('@/extension/messaging', () => ({
  getHashiAssets: mocks.getHashiAssets,
  quoteHashiTransfer: mocks.quoteHashiTransfer,
  sendHashiTransfer: mocks.sendHashiTransfer,
  getHashiTransfers: mocks.getHashiTransfers,
  quoteHashiContinue: mocks.quoteHashiContinue,
  continueHashiTransfer: mocks.continueHashiTransfer,
}));

import HashiBridgeRoot from '@/screens/hashi/HashiBridgeRoot.vue';

const FButton = defineComponent({
  props: {
    text: { type: [String, Object] as PropType<string | { text: string; localeProps?: Record<string, unknown> }>, default: '' },
    disabled: { type: Boolean, default: false },
  },
  emits: ['click'],
  setup(props, { attrs, emit }) {
    const label = computed(() =>
      typeof props.text === 'string' ? translate(props.text) : translate(props.text.text, props.text.localeProps)
    );

    return () => h('button', { ...attrs, type: 'button', disabled: props.disabled, onClick: () => emit('click') }, label.value);
  },
});

const stubs = {
  ContentForm: { props: ['fillHeight'], template: '<main><slot /></main>' },
  FButton,
  Icon: { template: '<span />' },
  Scroll: { template: '<div><slot /></div>' },
};

const xorOption: HashiAssetOption = {
  assetId: XOR,
  kind: 'Thischain',
  soraPrecision: 18,
  tokenAddress: null,
  ethereumPrecision: 18,
  symbol: 'XOR',
  name: 'SORA',
  balance: String(12n * E18 + 345n),
  balancePrecision: 18,
};
const celOption: HashiAssetOption = {
  assetId: CEL,
  kind: 'Sidechain',
  soraPrecision: 18,
  tokenAddress: '0xaaaebe6fe48e54f431b0c390cfaf0b017d09d42d',
  ethereumPrecision: 4,
  symbol: 'CEL',
  name: 'Celsius',
  balance: '1234567890000000000',
  balancePrecision: 18,
};
const quote: ResponseHashiQuote = {
  ok: true,
  errors: [],
  direction: 'sora-to-ethereum',
  asset: xorOption,
  soraAddress: 'cnWallet',
  ethereumAddress: '0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A',
  soraAmount: String(5n * E18),
  ethereumAmount: String(5n * E18),
  soraFee: String(7n * 10n ** 17n),
  ethereumFee: String(3_680_000_000_000_000n),
};
const record = (status: HashiTransferRecord['status'], overrides: Partial<HashiTransferRecord> = {}): HashiTransferRecord => ({
  id: `hashi-${status}`,
  direction: 'sora-to-ethereum',
  status,
  assetId: XOR,
  symbol: 'XOR',
  soraAmount: String(5n * E18),
  ethereumAmount: String(5n * E18),
  soraPrecision: 18,
  ethereumPrecision: 18,
  soraAddress: 'cnWallet',
  ethereumAddress: quote.ethereumAddress,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  soraTxHash: '0x' + 'cd'.repeat(32),
  ...overrides,
});

const mountScreen = (props: Record<string, string> = {}) => mount(HashiBridgeRoot, { props, global: { stubs } });

const typeAmount = async (wrapper: ReturnType<typeof mountScreen>, value: string) => {
  await wrapper.get('[data-testid="hashiAmount"]').setValue(value);
  vi.advanceTimersByTime(400);
  await flushPromises();
};

describe('HASHI bridge screen', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setActivePinia(createPinia());
    Object.values(mocks).forEach((mock) => typeof mock === 'function' && 'mockReset' in mock && mock.mockReset());
    mocks.getHashiAssets.mockResolvedValue({ assets: [xorOption, celOption], soraAddress: 'cnWallet', ethereumAddress: quote.ethereumAddress });
    mocks.getHashiTransfers.mockResolvedValue({ records: [] });
    mocks.quoteHashiTransfer.mockResolvedValue(quote);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('lists the wallet\'s tokens with balances and both accounts', async () => {
    const wrapper = mountScreen();
    await flushPromises();

    expect(mocks.getHashiAssets).toHaveBeenCalledWith('sora-to-ethereum');
    expect(wrapper.text()).toContain('cnWallet');
    expect(wrapper.text()).toContain('0x19E7E3…DAff2A');
    expect(wrapper.findAll('[data-testid="hashiAsset"] option').map((option) => option.text())).toEqual([
      'Select a token',
      'XOR · 12',
      'CEL · 1.23456789',
    ]);
    expect(wrapper.text()).toContain('No HASHI transfers from this wallet yet.');
  });

  it('quotes, confirms and sends with the fees the user saw', async () => {
    mocks.sendHashiTransfer.mockResolvedValue({ ok: true, errors: [], record: record('awaiting-approvals') });
    const wrapper = mountScreen();
    await flushPromises();

    await wrapper.get('[data-testid="hashiAsset"]').setValue(XOR);
    await typeAmount(wrapper, '5');

    expect(mocks.quoteHashiTransfer).toHaveBeenCalledWith({ direction: 'sora-to-ethereum', assetId: XOR, amount: '5' });
    expect(wrapper.get('[data-testid="hashiQuote"]').text()).toMatch(/You receive\s*5 XOR.*SORA network fee\s*0\.7 XOR.*Ethereum network fee \(at most\)\s*0\.00368 ETH/s);

    await wrapper.get('[data-testid="hashiReview"]').trigger('click');
    expect(wrapper.get('[data-testid="hashiConfirm"]').text()).toContain('5 XOR · SORA → Ethereum');

    mocks.getHashiTransfers.mockResolvedValue({ records: [record('awaiting-approvals')] });
    await wrapper.get('[data-testid="hashiConfirmButton"]').trigger('click');
    await flushPromises();

    expect(mocks.sendHashiTransfer).toHaveBeenCalledWith({
      direction: 'sora-to-ethereum',
      assetId: XOR,
      amount: '5',
      approvedSoraFee: quote.soraFee,
      approvedEthereumFee: quote.ethereumFee,
    });
    expect(wrapper.text()).toContain('Sent. Follow it under Transfers.');
    expect(wrapper.get('[data-testid="hashiTransfer-awaiting-approvals"]').text()).toContain('The bridge is signing');
  });

  it('shows why a quote cannot be sent and keeps Review off', async () => {
    mocks.quoteHashiTransfer.mockResolvedValue({ ...quote, ok: false, errors: ['hashi_insufficient_eth_fee'] });
    const wrapper = mountScreen();
    await flushPromises();
    await wrapper.get('[data-testid="hashiAsset"]').setValue(XOR);
    await typeAmount(wrapper, '5');

    expect(wrapper.get('[data-testid="hashiError"]').text()).toBe('Not enough ETH for the Ethereum fee.');
    expect(wrapper.get('[data-testid="hashiReview"]').attributes('disabled')).toBeDefined();
  });

  it('fills Max without digits Ethereum cannot hold', async () => {
    const wrapper = mountScreen();
    await flushPromises();
    await wrapper.get('[data-testid="hashiAsset"]').setValue(CEL);
    await wrapper.get('[data-testid="hashiMax"]').trigger('click');

    expect((wrapper.get('[data-testid="hashiAmount"]').element as HTMLInputElement).value).toBe('1.2345');
  });

  it('switches direction and says when the wallet holds nothing there', async () => {
    const wrapper = mountScreen();
    await flushPromises();

    mocks.getHashiAssets.mockResolvedValue({ assets: [], soraAddress: 'cnWallet', ethereumAddress: quote.ethereumAddress });
    await wrapper.get('[data-testid="hashiDirection-ethereum-to-sora"]').trigger('click');
    await flushPromises();

    expect(mocks.getHashiAssets).toHaveBeenLastCalledWith('ethereum-to-sora');
    expect(wrapper.text()).toContain('This wallet holds no HASHI token on Ethereum.');
  });

  it('explains a bridge it cannot reach instead of showing the form', async () => {
    mocks.getHashiAssets.mockResolvedValue({ assets: [], soraAddress: '', ethereumAddress: '', errors: ['hashi_ethereum_unavailable'] });
    const wrapper = mountScreen({ requestedDirection: 'ethereum-to-sora' });
    await flushPromises();

    expect(wrapper.get('[data-testid="hashiUnavailable"]').text()).toContain('Turn on Ethereum in Networks');
    expect(wrapper.find('[data-testid="hashiAsset"]').exists()).toBe(false);
  });

  it('claims a signed transfer for the fee the user confirmed', async () => {
    mocks.getHashiTransfers.mockResolvedValue({ records: [record('ready-to-claim')] });
    mocks.quoteHashiContinue.mockResolvedValue({ ok: true, errors: [], ethereumFee: '4800000000000000', ethBalance: String(E18) });
    mocks.continueHashiTransfer.mockResolvedValue({ ok: true, errors: [], record: record('claim-pending') });
    const wrapper = mountScreen();
    await flushPromises();

    await wrapper.get('[data-testid="hashiContinue-hashi-ready-to-claim"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="hashiContinueConfirm-hashi-ready-to-claim"]').text()).toBe('Claim for at most 0.0048 ETH');

    mocks.getHashiTransfers.mockResolvedValue({ records: [record('claim-pending', { ethTxHash: '0x' + 'ef'.repeat(32) })] });
    await wrapper.get('[data-testid="hashiContinueConfirm-hashi-ready-to-claim"]').trigger('click');
    await flushPromises();

    expect(mocks.continueHashiTransfer).toHaveBeenCalledWith({ id: 'hashi-ready-to-claim', approvedEthereumFee: '4800000000000000' });
    const pending = wrapper.get('[data-testid="hashiTransfer-claim-pending"]');
    expect(pending.text()).toContain('Claim sent to Ethereum');
    expect(pending.find(`a[href="https://etherscan.io/tx/0x${'ef'.repeat(32)}"]`).exists()).toBe(true);
  });

  it('offers to unlock the account when its key waits for a password', async () => {
    mocks.getHashiTransfers.mockResolvedValue({ records: [record('ready-to-claim')] });
    mocks.quoteHashiContinue.mockResolvedValue({ ok: true, errors: [], ethereumFee: '1', ethBalance: '1' });
    mocks.continueHashiTransfer.mockResolvedValue({ ok: false, errors: ['hashi_account_not_signable'], accountAccess: 'previous_password_required' });
    const wrapper = mountScreen();
    await flushPromises();

    await wrapper.get('[data-testid="hashiContinue-hashi-ready-to-claim"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-testid="hashiContinueConfirm-hashi-ready-to-claim"]').trigger('click');
    await flushPromises();

    await wrapper.get('[data-testid="hashiUnlock"]').trigger('click');
    expect(mocks.push).toHaveBeenCalledWith({ name: 'AccountAccessRecovery', query: { address: quote.ethereumAddress } });
  });

  it('keeps following open transfers while the screen is open', async () => {
    mocks.getHashiTransfers.mockResolvedValue({ records: [record('awaiting-approvals')] });
    const wrapper = mountScreen();
    await flushPromises();
    expect(mocks.getHashiTransfers).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(20_000);
    await flushPromises();
    expect(mocks.getHashiTransfers).toHaveBeenCalledTimes(2);

    mocks.getHashiTransfers.mockResolvedValue({ records: [record('complete')] });
    vi.advanceTimersByTime(20_000);
    await flushPromises();
    vi.advanceTimersByTime(20_000);
    await flushPromises();
    expect(mocks.getHashiTransfers).toHaveBeenCalledTimes(3);
    expect(wrapper.get('[data-testid="hashiTransfer-complete"]').text()).toContain('Done');
    wrapper.unmount();
  });
});
