import { Address } from '@ton/core';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestCheckTransfer, TonTransferPlan } from '@extension-base/background/types/types';
import { getTransferErrorLocaleKey } from '@/helpers/transferErrors';
import SendForm from '@/screens/wallet&asset/SendForm.vue';
import TransferForm from '@/screens/wallet&asset/TransferForm.vue';

const mocks = vi.hoisted(() => ({ checkTransfer: vi.fn(), useAccountsStore: vi.fn(), useNetworksStore: vi.fn() }));
vi.mock('@/extension/messaging', () => ({
  checkCrossChain: vi.fn(),
  checkScamAddress: vi.fn(async () => ({ info: null, value: false })),
  checkTransfer: mocks.checkTransfer,
}));
vi.mock('@/consts/global', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/consts/global')>()),
  IS_EXTENSION: true,
}));
vi.mock('@/consts/globalClient', () => ({ IS_POPUP: true }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: mocks.useNetworksStore }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: mocks.useAccountsStore }));
vi.mock('@/util/BaseApi', () => ({
  default: { isBitcoinNetwork: () => false, isEthereumNetwork: () => false, isSolanaNetwork: () => false },
}));

const network = 'TON Mainnet';
const nativeId = 'native-ton';
const holder = '0:' + '11'.repeat(32);
const recipient = '0:' + '22'.repeat(32);
const master = new Address(0, Buffer.alloc(32, 33)).toString();
const wallet = new Address(0, Buffer.alloc(32, 44));
const jsonWallet = () => JSON.parse(JSON.stringify(wallet));
const initial = '1.2345';

function quote({ networkKey, from, to, assetId, amount, sendMax, tonMemo = '' }: RequestCheckTransfer, fee?: string) {
  const native = assetId === nativeId;
  const precision = native ? 9 : 6;
  const estimateFee = fee ?? (native ? '0.02' : '0.07');
  const [whole, fraction = ''] = (amount || '0').split('.');
  const tonTransferPlan: TonTransferPlan | undefined = !amount || amount === '0' || sendMax ? undefined : {
    networkKey, from, account: from, to, assetId, nativeId, amount, fee: estimateFee,
    kind: native ? 'native' : 'jetton', wallet: native ? null : wallet.toRawString(), precision,
    units: BigInt(whole + fraction.padEnd(precision, '0')).toString(), tonMemo,
  };

  return { estimateFee, destEstimateFee: '0', tonTransferPlan };
}

const wait = async (ms = 0) => {
  await flushPromises();
  await vi.advanceTimersByTimeAsync(ms);
  await flushPromises();
};

const cleanups: (() => void)[] = [];
async function mountSend(assetId = master, amount = initial, to = recipient) {
  const utility = { id: nativeId, symbol: 'ton', isUtility: true, precision: 9, type: 'normal' };
  const row = { name: network.toLowerCase(), total: '4.25', transferable: '4.25', state: 'ready' };
  const jetton = {
    ...row, id: master, symbol: 'test', isUtility: false, precision: 6, type: 'jetton',
    address: holder, walletAddress: jsonWallet(),
  };
  const net = { active: true, assets: [utility], name: network, chainId: '-239', ecosystem: 'ton', favorite: [] };
  const accounts = reactive({
    accounts: [], acountsEcosystem: [], fiatSymbol: '$', selectedNetwork: network,
    balances: [
      { groupId: nativeId, symbol: utility.symbol, relayChain: network, balances: [{ ...row, ...utility }] },
      { groupId: master, symbol: jetton.symbol, relayChain: network, balances: [jetton] },
    ],
    selectedWallet: { address: holder, name: 'Sender' },
  });
  mocks.useAccountsStore.mockReturnValue(accounts);
  mocks.useNetworksStore.mockReturnValue({ getNetwork: () => net, networks: [net], allNetworks: [net] });
  const wrapper = mount(SendForm, {
    global: {
      mocks: {
        $n: (value: number) => String(value), $t: (key: string) => key, $router: { push: vi.fn() },
        $route: { params: { network, assetId } },
      },
      stubs: {
        AboveForm: { template: '<main><slot /></main>' }, Scroll: { template: '<div><slot /></div>' },
        FCorners: { template: '<div><slot /></div>' }, InfoRow: { props: ['value'], template: '<div>{{ value }}</div>' },
        Alert: true, BadgeButton: true, ConfirmationPasswordPopup: true, EditAddressBook: true,
        ExistentialPopup: true, FButton: true, FInput: true, HistoryBook: true, Icon: true, InputWithIcon: true,
        RecipientInput: true, SelectInput: true, SelectPopup: true, Tooltip: true, WalletInfo: true, WarningAddressPopup: true,
      },
    },
  });
  cleanups.push(() => wrapper.unmount());
  const form = wrapper.getComponent(TransferForm).vm;
  await wait();
  await wrapper.setData({ amount, recipient: to });
  await wait(2100);

  return { wrapper, form, accounts };
}

function enterMemo(wrapper: Awaited<ReturnType<typeof mountSend>>['wrapper'], memo: string) {
  // The form's inputs are stand-ins here, found by their test ID only.
  const field = wrapper.getComponent('[data-testid="tonMemo"]') as unknown as VueWrapper;
  field.vm.$emit('change', memo);
}

describe('TON review on the ordinary Send screen', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setActivePinia(createPinia());
    mocks.checkTransfer.mockReset().mockImplementation(async (request) => quote(request));
  });
  afterEach(() => {
    cleanups.splice(0).forEach(unmount => unmount());
    vi.useRealTimers();
  });

  it.each([
    [nativeId, 'native', '1234500000', '0.02'],
    [master, 'jetton', '1234500', '0.07'],
  ])('freezes the exact %s plan and transaction on entering review', async (assetId, kind, units, fee) => {
    const { wrapper, form } = await mountSend(assetId);
    expect(form.buttonDisabled).toBe(false);
    await form.handlerContinueButton();
    expect(form.step).toBe(2);
    const tx = form.reviewedTonTx;
    expect(Object.isFrozen(tx)).toBe(true);
    expect(Object.isFrozen(tx.tonTransferPlan)).toBe(true);
    expect(tx).toMatchObject({
      from: holder, to: recipient, networkKey: network, assetId, amount: initial, approvedMaxFee: fee,
      tonTransferPlan: { account: holder, kind, units, fee, assetId, amount: initial, wallet: kind === 'native' ? null : wallet.toRawString() },
    });
    expect(wrapper.get('[data-testid="toAddress"]').text()).toBe(recipient);
    expect(wrapper.get('[data-testid="reviewNetwork"]').text()).toBe(network);
    expect(wrapper.text()).toContain(initial);
    const detail = wrapper.find('[data-testid="tonJettonReview"]');
    expect(detail.exists()).toBe(kind === 'jetton');
    if (detail.exists()) {
      expect(detail.text()).toContain(master);
      expect(detail.text()).toContain(wallet.toRawString());
    }
    // A transport retaining the original object cannot change the transaction after review.
    const response = await mocks.checkTransfer.mock.results.at(-1)!.value;
    response.tonTransferPlan.to = holder;
    await form.handlerContinueButton();
    const popup = wrapper.getComponent({ name: 'ConfirmationPasswordPopup' });
    expect(popup.props('tx')).toBe(tx);
    expect(tx.tonTransferPlan.to).toBe(recipient);
  });

  it('uses a fee-only quote for an empty amount, and never approves a placeholder recipient', async () => {
    const { wrapper, form } = await mountSend(master, '', '');
    expect(mocks.checkTransfer).toHaveBeenCalledWith(expect.objectContaining({ amount: '0', to: holder }));
    await wrapper.setData({ amount: initial });
    await wait(2100);
    expect(mocks.checkTransfer).toHaveBeenLastCalledWith(expect.objectContaining({ amount: initial, to: holder }));
    expect(form.tonTransferPlan).toBeNull();
    await form.handlerContinueButton();
    expect(form.step).toBe(1);
  });

  it.each([
    ['missing', undefined], ['wallet', { wallet: recipient }], ['kind', { kind: 'native' }],
    ['network', { networkKey: 'TON Testnet' }], ['master case', { assetId: master.toLowerCase() }],
    ['fee', { fee: '0.01' }], ['amount text', { amount: '1.234500' }], ['units', { units: '1234501' }],
    ['precision', { precision: 9 }], ['native ID', { nativeId: master }], ['account', { account: recipient }],
    ['from', { from: recipient }], ['to', { to: holder }], ['memo', { tonMemo: '104728' }],
  ])('keeps a %s mismatch out of review', async (_label, change) => {
    mocks.checkTransfer.mockImplementation(async (request) => {
      const result = quote(request);
      return { ...result, tonTransferPlan: change && { ...result.tonTransferPlan, ...change } };
    });
    const { form } = await mountSend();
    expect(form.tonTransferPlan).toBeNull();
    await form.handlerContinueButton();
    await wait();
    expect(form.step).toBe(1);
    expect(form.showConfirmationPasswordPopup).toBe(false);
  });

  it.each([
    ['precision', { precision: 9 }], ['asset type', { type: 'normal' }], ['owner', { address: recipient }],
    ['state', { state: 'error' }],
    ['missing wallet', { walletAddress: undefined }], ['wallet', { walletAddress: new Address(0, Buffer.alloc(32, 55)) }],
    ['symbol', { symbol: 'another' }],
  ])('requires fresh approval when the displayed %s changes during review', async (_label, changed) => {
    const { form, accounts } = await mountSend();
    await form.handlerContinueButton();
    expect(form.step).toBe(2);
    Object.assign(accounts.balances[1].balances[0], changed);
    await wait();
    expect(form.step).toBe(1);
    expect(form.tonTransferPlan).toBeNull();
    await form.handlerContinueButton();
    expect(form.showConfirmationPasswordPopup).toBe(false);
    await wait(2100);
    if (_label !== 'symbol') expect(form.tonTransferPlan).toBeNull();
  });

  it.each([
    { walletAddress: wallet }, { address: recipient }, { type: 'jetton' }, { precision: 6 },
  ])('rejects a native asset with conflicting metadata %j', async change => {
    const { form, accounts } = await mountSend(nativeId);
    Object.assign(accounts.balances[0].balances[0], change);
    await wait(2100);
    expect(form.tonTransferPlan).toBeNull();
    await form.handlerContinueButton();
    expect(form.step).toBe(1);
  });

  it('does not replace a case-sensitive master with a case-insensitive match', async () => {
    const { form } = await mountSend(master.toLowerCase());
    expect(form.tonTransferPlan).toBeNull();
    await form.handlerContinueButton();
    expect(form.step).toBe(1);
  });

  it('invalidates the reviewed plan if a different wallet becomes active', async () => {
    const { form, accounts } = await mountSend();
    await form.handlerContinueButton();
    expect(form.step).toBe(2);
    accounts.selectedWallet.address = '0:' + '55'.repeat(32);
    await wait();
    expect(form.step).toBe(1);
    expect(form.reviewedTonTx).toBeNull();
    expect(form.tonTransferPlan).toBeNull();
  });

  it('rejects a newly ambiguous master even when both rows agree', async () => {
    const { form, accounts } = await mountSend();
    await form.handlerContinueButton();
    accounts.balances.push(accounts.balances[1]);
    await wait();
    expect(form.step).toBe(1);
    expect(form.tonTransferPlan).toBeNull();
    await wait(2100);
    expect(form.tonTransferPlan).toBeNull();
  });

  it.each([{ amount: '1.8' }, { recipient: '0:' + '66'.repeat(32) }, { partialFee: '0.01' }])(
    'invalidates approval if a reviewed field changes to %j', async change => {
      const { wrapper, form } = await mountSend();
      await form.handlerContinueButton();
      expect(form.step).toBe(2);
      await wrapper.setData(change);
      await wait();
      expect(form.step).toBe(1);
      expect(form.reviewedTonTx).toBeNull();
      await form.handlerContinueButton();
      expect(form.showConfirmationPasswordPopup).toBe(false);
    }
  );

  it('ignores an old late quote even after a fresh quote succeeded', async () => {
    const { wrapper, form } = await mountSend();
    let release: () => void;
    mocks.checkTransfer.mockImplementationOnce(request => new Promise(resolve => {
      release = () => resolve(quote(request));
    }));
    await wrapper.setData({ amount: '1.5' });
    await wait(2100);
    expect(form.tonTransferPlan).toBeNull();
    await wrapper.setData({ amount: '2.2' });
    await wait(2100);
    expect(form.tonTransferPlan.amount).toBe('2.2');
    release();
    await wait();
    expect(form.tonTransferPlan.amount).toBe('2.2');
  });

  it('quotes the actual Max amount again after the fee moves', async () => {
    const { form } = await mountSend(nativeId);
    mocks.checkTransfer.mockClear();
    mocks.checkTransfer.mockImplementation(async request => quote(request, request.sendMax ? '0.02' : '0.03'));
    await form.setMax();
    await wait();
    expect(form.tonTransferPlan).toBeNull();
    expect(mocks.checkTransfer.mock.lastCall![0]).toMatchObject({ sendMax: true, amount: '4.25' });
    await wait(2100);
    expect(mocks.checkTransfer.mock.lastCall![0]).toMatchObject({ sendMax: false, amount: '4.23' });
    expect(form.tonTransferPlan).toBeNull();
    await wait(2100);
    expect(mocks.checkTransfer.mock.lastCall![0]).toMatchObject({ sendMax: false, amount: '4.22' });
    expect(form.tonTransferPlan).toMatchObject({ amount: '4.22', units: '4220000000', fee: '0.03' });
    await form.handlerContinueButton();
    expect(form.step).toBe(2);
  });

  it.each([nativeId, master])('quotes, reviews and sends the memo exactly (%s)', async (assetId) => {
    const { wrapper, form } = await mountSend(assetId);
    expect(wrapper.get('[data-testid="tonMemoHint"]').text()).toBe('assets.tonMemoHint');
    enterMemo(wrapper, ' 104729 ');
    await wait();
    // The payment quoted before the memo can no longer be reviewed.
    expect(form.tonTransferPlan).toBeNull();
    expect(form.buttonDisabled).toBe(true);
    await wait(2100);
    expect(mocks.checkTransfer.mock.lastCall![0]).toMatchObject({ tonMemo: '104729' });
    await form.handlerContinueButton();
    expect(form.step).toBe(2);
    expect(wrapper.get('[data-testid="tonMemoReview"]').text()).toContain('104729');
    expect(form.reviewedTonTx).toMatchObject({ tonMemo: '104729', tonTransferPlan: { tonMemo: '104729' } });
  });

  it('shows no memo line for a payment without one', async () => {
    const { wrapper, form } = await mountSend(nativeId);
    await form.handlerContinueButton();
    expect(form.step).toBe(2);
    expect(wrapper.find('[data-testid="tonMemoReview"]').exists()).toBe(false);
    expect(form.reviewedTonTx).not.toHaveProperty('tonMemo');
  });

  it('stops a payment to an address that needs a memo until one is entered', async () => {
    mocks.checkTransfer.mockImplementation(async (request) => ({ ...quote(request), ...(request.tonMemo ? {} : { tonMemoRequired: true }) }));
    const { wrapper, form } = await mountSend(nativeId);
    expect(form.buttonText).toBe('assets.tonMemoRequired');
    expect(form.buttonDisabled).toBe(true);
    expect(wrapper.get('[data-testid="tonMemoHint"]').text()).toBe('assets.tonMemoRequiredHint');
    await form.handlerContinueButton();
    expect(form.step).toBe(1);
    enterMemo(wrapper, '104729');
    await wait(2100);
    expect(form.buttonDisabled).toBe(false);
    await form.handlerContinueButton();
    expect(form.step).toBe(2);
  });

  it('refuses a memo that does not fit in one cell', async () => {
    const { wrapper, form } = await mountSend(nativeId);
    enterMemo(wrapper, 'ж'.repeat(62));
    await wait(2100);
    expect(form.buttonText).toBe('assets.tonMemoTooLong');
    expect(form.buttonDisabled).toBe(true);
  });

  it('explains a refusal to proceed with the changed plan', () => {
    expect(getTransferErrorLocaleKey('ton_recipient_requires_memo')).toBe('assets.tonRecipientRequiresMemo');
    expect(getTransferErrorLocaleKey('ton_transfer_review_required')).toBe('assets.solanaPlanChanged');
  });
});
