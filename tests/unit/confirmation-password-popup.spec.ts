import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { BasicTxErrorCode, type BasicTxResponse } from '@extension-base/background/types/types';
import registry from '../../remote-config/production/chains/v13/chains.json';
import type { NetworkJson } from '@extension-base/types';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';
import { sendNft } from '@/extension/messaging/nfts';
import { SoraSubmissionUnknownError, soraSubmissionUnknownResponse } from '@/sora/submission';

const { makeTransfer, makeSwap, makePool, makeStaking, swapReceiptStatus } = vi.hoisted(() => ({
  swapReceiptStatus: vi.fn(), makeTransfer: vi.fn(), makeSwap: vi.fn(), makePool: vi.fn(), makeStaking: vi.fn(),
}));

vi.mock('@/extension/messaging', () => ({
  makeCrossChain: vi.fn(),
  makePool,
  makeStaking,
  makeSwap,
  makeTransfer,
  swapReceiptStatus,
}));

vi.mock('@/extension/messaging/nfts', () => ({ sendNft: vi.fn() }));

import ConfirmationPasswordPopup from '@/screens/wallet&asset/ConfirmationPasswordPopup.vue';

let transferCallback: ((response: BasicTxResponse) => void) | undefined;
const router = { push: vi.fn() };

const createLocalStorageStub = () => {
  const storage = new Map<string, string>();

  return {
    clear: vi.fn(() => storage.clear()),
    getItem: vi.fn((key: string) => storage.get(key) ?? null),
    key: vi.fn((index: number) => Array.from(storage.keys())[index] ?? null),
    removeItem: vi.fn((key: string) => storage.delete(key)),
    setItem: vi.fn((key: string, value: string) => storage.set(key, value)),
    get length() {
      return storage.size;
    },
  };
};

const mountPopup = async (
  rejectDirectRequest: boolean | Error = false,
  props: Record<string, unknown> = {},
  selectedAddress = '',
) => {
  vi.stubGlobal('localStorage', createLocalStorageStub());
  setActivePinia(createPinia());
  if (selectedAddress) useAccountsStore().selectedWallet.address = selectedAddress;
  transferCallback = undefined;
  makeTransfer.mockImplementation(async (_request: unknown, callback: (response: BasicTxResponse) => void) => {
    transferCallback = callback;

    if (rejectDirectRequest instanceof Error) throw rejectDirectRequest;
    if (rejectDirectRequest) throw new Error('private transport failure');

    return { status: true };
  });

  const wrapper = mount(ConfirmationPasswordPopup, {
    props: {
      amount: '1',
      currency: { symbol: 'dot' },
      extrinsicType: 'transfer',
      fee: '0.1',
      tx: {},
      ...props,
    },
    global: {
      mocks: {
        $n: (value: number) => String(value),
        $router: router,
        $t: (key: string, params?: Record<string, string>) => {
          if (key === 'swapProgress.elapsed') return params?.time;
          return key === 'assets.insufficientBalance' ? `Insufficient balance ${params?.asset ?? ''}`.trim() : key;
        },
      },
      stubs: {
        ExternalLogo: { template: '<span />' },
        FButton: { template: '<button />' },
        Icon: { template: '<span />' },
        Loader: { template: '<span data-testid="pending" />' },
        Popup: { name: 'Popup', emits: ['handlerClose'], template: '<section><slot /></section>' },
        SignMobile: { template: '<span />' },
        Tooltip: { template: '<span />' },
      },
    },
  });

  await flushPromises();
  if (!props.extrinsicType || props.extrinsicType === 'transfer') expect(transferCallback).toBeTypeOf('function');

  return wrapper;
};

describe('staking receipts', () => {
  beforeEach(() => vi.clearAllMocks());

  const claim = { extrinsicType: 'payoutRewards', amount: '2.000000000000000001', value: '6',
    fee: '0.12', feeValue: '1.32', currency: { symbol: 'val' }, feeSymbol: 'xor' };

  it('shows the reward estimate and network fee in separate currencies without reporting a debit', async () => {
    makeStaking.mockResolvedValueOnce({ status: true });
    const wrapper = await mountPopup(false, claim);
    expect(wrapper.text()).toContain('staking.estimatedRewards');
    expect(wrapper.get('[data-testid="confirmedTransferAmount"]').text()).toBe('2.000000000000000001 VAL');
    expect(wrapper.get('[data-testid="stakingReceiptFee"]').text()).toContain('0.12 XOR');
    expect(wrapper.text()).not.toContain('7.32');
    expect(makeStaking).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  it.each(['bond', 'bondExtra', 'unbond', 'rebond', 'redeem'])('separates the %s amount from the network fee', async type => {
    makeStaking.mockResolvedValueOnce({ status: true });
    const wrapper = await mountPopup(false, { extrinsicType: type, currency: { symbol: 'xor' }, amount: '5', fee: '0.1' });
    expect(wrapper.get('[data-testid="confirmedTransferAmount"]').text()).toBe('5 XOR');
    expect(wrapper.get('[data-testid="stakingReceiptFee"]').text()).toContain('0.1 XOR');
    wrapper.unmount();
  });

  it.each(['nominate','setController','setPayee'])('shows only a fee for %s', async type => {
    makeStaking.mockResolvedValueOnce({ status: true });
    const wrapper = await mountPopup(false, { extrinsicType: type, currency: { symbol: 'xor' }, fee: '0.1', amount: '' });
    expect(wrapper.find('[data-testid="confirmedTransferAmount"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="stakingReceiptFee"]').text()).toContain('0.1 XOR');
    wrapper.unmount();
  });

  it.each([{ status: false }, { status: false, outcome: 'unknown' }])('does not present an unsettled payout as paid', async response => {
    makeStaking.mockResolvedValueOnce(response);
    const wrapper = await mountPopup(false, claim);
    expect(wrapper.find('[data-testid="confirmedTransferAmount"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="stakingReceiptFee"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe('swap progress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  it('advances the seal only on network evidence and waits for the final result across a retraction', async () => {
    const { promise, resolve } = Promise.withResolvers<BasicTxResponse>();
    makeSwap.mockReturnValueOnce(promise);
    const wrapper = await mountPopup(false, { extrinsicType: 'swap' });
    const progress = makeSwap.mock.calls[0][1];
    const status = () => wrapper.get('[role="status"]');
    const stage = () => wrapper.get('[data-testid="sealFigure"]').attributes('data-stage');
    expect(status().text()).toContain('swapProgress.preparing');
    expect(status().find('[role="timer"]').exists()).toBe(false);
    for (const [step, seal] of [
      ['quote', 'ready'], ['fee', 'ready'], ['balances', 'ready'], ['signing', 'ready'],
      ['queued', 'signed'], ['broadcast', 'sent'], ['inBlock', 'sent'], ['retracted', 'sent'], ['inBlock', 'sent'],
    ]) {
      progress(step);
      await nextTick();
      expect(status().text()).toContain(`swapProgress.${step}`);
      expect(stage()).toBe(seal);
      expect(wrapper.find('[data-testid="confirmedTransferAmount"]').exists()).toBe(false);
    }
    vi.advanceTimersByTime(65_000);
    await nextTick();
    expect(wrapper.get('[role="timer"]').text()).toBe('1:05');
    expect(status().text()).toContain('swapProgress.included');
    expect(stage()).toBe('sent');

    resolve({ status: true });
    await flushPromises();
    progress('retracted');
    await nextTick();
    expect(stage()).toBe('accepted');
    expect(wrapper.find('[data-testid="swapStatus"]').exists()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(makeSwap).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  it('stops the elapsed clock when the popup closes during a swap', async () => {
    makeSwap.mockReturnValueOnce(new Promise(() => undefined));
    const wrapper = await mountPopup(false, { extrinsicType: 'swap' });
    expect(vi.getTimerCount()).toBe(1);
    wrapper.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('final swap receipt acknowledgment', () => {
  const hash = 'ab'.repeat(32);
  const genesis = 'fe'.repeat(32);
  const walletAddress = 'selected-wallet';
  const tx = { walletAddress };
  const success = { status: true, transactionHash: hash, swapReceiptGenesis: genesis, errors: [] };
  const failure = { ...success, status: false, errors: [{ message: 'sora_swap_dispatch_failed' }] };
  const mountSwap = (selected = walletAddress) => mountPopup(false, { extrinsicType: 'swap', tx }, selected);
  const close = (wrapper: Awaited<ReturnType<typeof mountPopup>>) =>
    wrapper.getComponent({ name: 'Popup' }).vm.$emit('handlerClose');

  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it.each([['succeeded', success], ['failed', failure]] as const)(
    'acknowledges the displayed %s receipt exactly once and waits before closing', async (acknowledge, response) => {
      const ack = Promise.withResolvers<string>();
      makeSwap.mockResolvedValueOnce(response);
      swapReceiptStatus.mockReturnValueOnce(ack.promise);
      const wrapper = await mountSwap();
      expect(wrapper.get('[data-testid="settledTransactionHash"]').text()).toBe(hash);
      expect(swapReceiptStatus).not.toHaveBeenCalled();
      close(wrapper);
      close(wrapper);
      expect(swapReceiptStatus).toHaveBeenCalledExactlyOnceWith({ walletAddress, genesis, hash, acknowledge });
      expect(wrapper.emitted('close')).toBeUndefined();
      ack.resolve('cleared');
      await flushPromises();
      expect(wrapper.emitted('close')).toEqual([[true]]);
      expect(makeSwap).toHaveBeenCalledOnce();
      wrapper.unmount();
    }
  );

  it.each(['disconnect', 'timeout', 'changed'])('lets the user leave after an acknowledgment %s', async reason => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    makeSwap.mockResolvedValueOnce(success);
    if (reason === 'disconnect') swapReceiptStatus.mockRejectedValueOnce(new Error('disconnected'));
    if (reason === 'timeout') swapReceiptStatus.mockReturnValueOnce(new Promise(() => undefined));
    if (reason === 'changed') swapReceiptStatus.mockResolvedValueOnce('changed');
    const wrapper = await mountSwap();
    close(wrapper);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(wrapper.emitted('close')).toEqual([[true]]);
    expect(makeSwap).toHaveBeenCalledOnce();
    expect(swapReceiptStatus).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  it.each([
    ['missing genesis', { ...success, swapReceiptGenesis: undefined }],
    ['invalid genesis', { ...success, swapReceiptGenesis: 'bad' }],
    ['invalid hash', { ...success, transactionHash: 'bad' }],
    ['pre-send failure', { ...failure, errors: [{ message: 'wallet_changed' }] }],
    ['ambiguous failure', { ...failure, errors: [...failure.errors, { message: 'wallet_changed' }] }],
    ['unknown', { ...soraSubmissionUnknownResponse(new SoraSubmissionUnknownError(hash)), swapReceiptGenesis: genesis }],
    ['previous swap', { ...success, previousSwap: 'review' }],
  ] as const)('does not acknowledge a result with %s', async (_, response) => {
    makeSwap.mockResolvedValueOnce(response);
    const wrapper = await mountSwap();
    close(wrapper);
    expect(wrapper.emitted('close')).toEqual([[true]]);
    expect(swapReceiptStatus).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it.each(['changed', 'reselected', 'initial mismatch', 'request changed'])(
    'keeps the receipt when the wallet context is stale (%s)', async reason => {
      makeSwap.mockResolvedValueOnce(success);
      const wrapper = await mountSwap(reason === 'initial mismatch' ? 'other' : walletAddress);
      const wallet = useAccountsStore().selectedWallet;
      if (reason === 'changed' || reason === 'reselected') wallet.address = 'other';
      if (reason === 'reselected' || reason === 'initial mismatch') wallet.address = walletAddress;
      if (reason === 'request changed') await wrapper.setProps({ tx: { walletAddress: 'other' } });
      close(wrapper);
      expect(wrapper.emitted('close')).toEqual([[true]]);
      expect(swapReceiptStatus).not.toHaveBeenCalled();
      wrapper.unmount();
    }
  );

  it('preserves a displayed result on unmount without explicit dismissal', async () => {
    makeSwap.mockResolvedValueOnce(success);
    const wrapper = await mountSwap();
    expect(wrapper.get('[data-testid="settledTransactionHash"]').text()).toBe(hash);
    wrapper.unmount();
    expect(swapReceiptStatus).not.toHaveBeenCalled();
  });

  it('does not acknowledge a result that arrives after dismissal', async () => {
    const result = Promise.withResolvers<typeof success>();
    makeSwap.mockReturnValueOnce(result.promise);
    const wrapper = await mountSwap();
    close(wrapper);
    expect(wrapper.emitted('close')).toEqual([[true]]);
    wrapper.unmount();
    result.resolve(success);
    await flushPromises();
    expect(swapReceiptStatus).not.toHaveBeenCalled();
  });

  it('never acknowledges another operation as a swap', async () => {
    const wrapper = await mountPopup(false, { tx }, walletAddress);
    transferCallback?.(success);
    await nextTick();
    close(wrapper);
    expect(wrapper.emitted('close')).toEqual([[true]]);
    expect(swapReceiptStatus).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});

describe('confirmation password transaction failures', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([['pending', 'previousPending'], ['review', 'reviewPrevious']])(
    'identifies a previous %s swap and never shows the newly requested amount as sent', async (previousSwap, message) => {
      const hash = 'af'.repeat(32);
      makeSwap.mockResolvedValue({ ...soraSubmissionUnknownResponse(new SoraSubmissionUnknownError(hash)), previousSwap });
      const wrapper = await mountPopup(false, { extrinsicType: 'swap' });
      expect(wrapper.get('[data-testid="transactionUnknownMessage"]').text()).toBe(`swapProgress.${message}`);
      expect(wrapper.get('[data-testid="unknownTransactionHash"]').text()).toBe(hash);
      expect(wrapper.find('[data-testid="confirmedTransferAmount"]').exists()).toBe(false);
      expect(makeSwap).toHaveBeenCalledOnce();
      wrapper.unmount();
    }
  );

  it.each(['addLiquidity', 'removeLiquidity'])('does not turn a %s estimate and XOR fee into a debit', async extrinsicType => {
    makePool.mockResolvedValueOnce({ status: true });
    const wrapper = await mountPopup(false, { extrinsicType, currency: { symbol: 'val' }, fee: '0.01' });
    expect(makePool).toHaveBeenCalledOnce();
    expect(wrapper.find('[data-testid="confirmedTransferAmount"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it.each(['swap', 'addLiquidity', 'bond'])(
    'shows uncertain SORA %s completion without failure or another submission', async (extrinsicType) => {
      const submit = extrinsicType === 'swap' ? makeSwap : extrinsicType === 'bond' ? makeStaking : makePool;
      const hash = 'ab'.repeat(32);
      submit.mockResolvedValue(soraSubmissionUnknownResponse(new SoraSubmissionUnknownError(`0x${hash}`)));
      const wrapper = await mountPopup(false, { extrinsicType });

      expect(wrapper.get('[data-testid="transactionUnknownMessage"]').text())
        .toBe('assets.transactionStatusUnknownDetails');
      expect(wrapper.get('[data-testid="unknownTransactionHash"]').text()).toBe(hash);
      expect(wrapper.find('[data-testid="transactionErrorMessage"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="confirmedTransferAmount"]').exists()).toBe(false);
      expect(submit).toHaveBeenCalledTimes(1);
      wrapper.unmount();
    }
  );

  it.each([true, false])('shows a copyable swap hash for the settled status %s', async (status) => {
    const hash = 'ab'.repeat(32);
    makeSwap.mockResolvedValueOnce({ status, transactionHash: hash, errors: status ? [] : [{ message: 'sora_swap_dispatch_failed' }] });
    const wrapper = await mountPopup(false, { extrinsicType: 'swap' });
    expect(wrapper.get('[data-testid="settledTransactionHash"]').text()).toBe(hash);
    expect(wrapper.find('[data-testid="copySettledHashBtn"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="transactionUnknownMessage"]').exists()).toBe(false);
    if (!status) expect(wrapper.get('[data-testid="transactionErrorMessage"]').text()).toBe('swapProgress.dispatchFailed');
    wrapper.unmount();
  });

  it('preserves every unit of the fixed input on a settled swap', async () => {
    makeSwap.mockResolvedValueOnce({ status: true, errors: [] });
    const amount = '9007199254740993.000000000000000001';
    const wrapper = await mountPopup(false, {
      extrinsicType: 'swap', amount, currency: { symbol: 'xor' }, fee: '0', tx: { isExchangeB: false },
    });
    expect(wrapper.get('[data-testid="confirmedTransferAmount"]').text()).toBe('-9,007,199,254,740,993.000000000000000001 XOR');
    wrapper.unmount();
  });

  it('shows the fixed output without reporting the estimated source debit or its fiat price as final', async () => {
    makeSwap.mockResolvedValueOnce({ status: true, errors: [] });
    const wrapper = await mountPopup(false, {
      extrinsicType: 'swap', amount: '1.5', value: '999', currency: { symbol: 'xor' }, fee: '0',
      tx: { isExchangeB: true, amountB: '2.000000000000000001', symbolB: 'val' },
    });
    expect(wrapper.get('[data-testid="confirmedTransferAmount"]').text()).toBe('+2.000000000000000001 VAL');
    expect(wrapper.find('[data-testid="confirmedTransferValue"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('warns that a SORA swap may have been submitted even when no hash was received', async () => {
    makeSwap.mockResolvedValue(soraSubmissionUnknownResponse(new SoraSubmissionUnknownError()));
    const wrapper = await mountPopup(false, { extrinsicType: 'swap' });

    expect(wrapper.get('[data-testid="transactionUnconfirmedMessage"]').text())
      .toBe('assets.transactionStatusUnknownDetails');
    expect(wrapper.find('[data-testid="confirmedTransferAmount"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="transactionErrorMessage"]').exists()).toBe(false);
    expect(makeSwap).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('shows an uncertain outcome with its hash, without claiming failure or retrying', async () => {
    const wrapper = await mountPopup();
    const hash = 'ab'.repeat(32);

    transferCallback?.({
      status: false,
      outcome: 'unknown',
      transactionHash: hash,
      errors: [{ message: 'private provider diagnostic' }],
    });
    await nextTick();

    expect(wrapper.get('[data-testid="transactionUnknownMessage"]').text())
      .toBe('assets.transactionStatusUnknownDetails');
    expect(wrapper.get('[data-testid="unknownTransactionHash"]').text()).toBe(hash);
    expect(wrapper.find('[data-testid="transactionErrorMessage"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="confirmedTransferAmount"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="pending"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('private provider diagnostic');
    expect(makeTransfer).toHaveBeenCalledTimes(1);
  });

  it('shows an EVM send of unknown outcome with its 0x hash', async () => {
    const wrapper = await mountPopup();
    const hash = `0x${'ab'.repeat(32)}`;

    transferCallback?.({
      status: false,
      outcome: 'unknown',
      transactionHash: hash,
      errors: [{ message: 'evm_broadcast_ambiguous' }],
    });
    await nextTick();

    expect(wrapper.get('[data-testid="transactionUnknownMessage"]').text())
      .toBe('assets.transactionStatusUnknownDetails');
    expect(wrapper.get('[data-testid="unknownTransactionHash"]').text()).toBe(hash);
    expect(wrapper.find('[data-testid="transactionErrorMessage"]').exists()).toBe(false);
  });

  it('surfaces insufficient balance and does not expose raw provider diagnostics', async () => {
    const wrapper = await mountPopup();

    transferCallback?.({
      status: false,
      errors: [
        {
          code: BasicTxErrorCode.BALANCE_TO_LOW,
          message: 'Invalid Transaction: secret provider diagnostic',
        },
      ],
    });
    await nextTick();

    expect(wrapper.get('[data-testid="transactionErrorMessage"]').text()).toBe('Insufficient balance DOT');
    expect(wrapper.text()).not.toContain('secret provider diagnostic');
  });

  it('shows a safe generic failure for hostile backend text', async () => {
    const wrapper = await mountPopup();

    transferCallback?.({
      status: false,
      errors: [{ message: '<img src=x onerror="steal()"> bearer-token=secret' }],
    });
    await nextTick();

    expect(wrapper.get('[data-testid="transactionErrorMessage"]').text()).toBe('assets.transactionFailedDetails');
    expect(wrapper.html()).not.toContain('bearer-token');
    expect(wrapper.html()).not.toContain('<img src=x');
  });

  it('fails closed when a response contradicts success with an error', async () => {
    const wrapper = await mountPopup();

    transferCallback?.({ status: true, errors: [{ message: 'contradictory response' }] });
    await nextTick();

    expect(wrapper.get('[data-testid="transactionErrorMessage"]').text()).toBe('assets.transactionFailedDetails');
    expect(wrapper.text()).not.toContain('contradictory response');
  });

  it('does not render a failure message for an unambiguous success', async () => {
    const wrapper = await mountPopup();

    transferCallback?.({ status: true, errors: [] });
    await nextTick();

    expect(wrapper.find('[data-testid="transactionErrorMessage"]').exists()).toBe(false);
  });

  it('leaves pending state and shows a safe failure when the request promise rejects', async () => {
    const wrapper = await mountPopup(true);

    expect(wrapper.find('[data-testid="pending"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="transactionErrorMessage"]').text()).toBe('assets.transactionFailedDetails');
    expect(wrapper.text()).not.toContain('private transport failure');
  });
});

describe('confirmation popup for a send the network may already have', () => {
  beforeEach(() => vi.clearAllMocks());

  const bitcoinSend = {
    amount: '0.0005',
    currency: { groupId: 'BTC', symbol: 'btc' },
    fee: '0',
    tx: { networkKey: 'Bitcoin' },
    value: '30',
  };

  it('says the transfer is not confirmed yet instead of calling it an error', async () => {
    const wrapper = await mountPopup(false, bitcoinSend);

    transferCallback?.({ status: false, errors: [{ message: 'bitcoin_broadcast_ambiguous' }] });
    await nextTick();

    const popup = wrapper.vm as unknown as { headerType: string; popupHeader: string };

    expect(popup.headerType).toBe('pending');
    expect(popup.popupHeader).toBe('assets.transactionUnconfirmed');
    expect(wrapper.find('[data-testid="transactionErrorMessage"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="transactionUnconfirmedMessage"]').text()).toBe(
      'assets.bitcoinBroadcastUnconfirmed'
    );
    // The full amount, not "-0" and not a minus sign: it has not left the wallet for certain.
    expect(wrapper.get('[data-testid="confirmedTransferAmount"]').text()).toBe('0.0005 BTC');
    expect(wrapper.get('[data-testid="confirmedTransferValue"]').text()).toContain('30');
  });

  it('offers the asset history on that network as the next step', async () => {
    const wrapper = await mountPopup(false, bitcoinSend);

    transferCallback?.({ status: false, errors: [{ message: 'solana_broadcast_ambiguous' }] });
    await nextTick();
    await wrapper.get('[data-testid="viewHistoryBtn"]').trigger('click');

    expect(router.push).toHaveBeenCalledWith({
      name: 'AssetHistory',
      params: { assetId: 'BTC', selectedNetwork: 'Bitcoin' },
    });
    // The popup names the route without importing the route table.
    expect(readFileSync(resolve(__dirname, '../../src/router/routes.ts'), 'utf8')).toMatch(
      /AssetHistory = 'AssetHistory'/u
    );
  });

  it('shows no "-0" amount for a failed send that charged nothing', async () => {
    const wrapper = await mountPopup(false, bitcoinSend);

    transferCallback?.({ status: false, errors: [{ message: 'bitcoin_broadcast_rejected' }] });
    await nextTick();

    expect(wrapper.get('[data-testid="transactionErrorMessage"]').text()).toBe('assets.bitcoinBroadcastRejected');
    expect(wrapper.find('[data-testid="confirmedTransferAmount"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="viewHistoryBtn"]').exists()).toBe(false);
  });
});

describe('a send from an account that waits for a password', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['legacy_password_required', 'migration.legacyPasswordRequired'],
    ['previous_password_required', 'accountAccess.previousPasswordRequired'],
  ])('%s: says why nothing was sent and opens Account access for the sender', async (code, message) => {
    const wrapper = await mountPopup(new Error(code), {
      tx: { from: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94', networkKey: 'Ethereum' },
    });

    expect(wrapper.get('[data-testid="transactionErrorMessage"]').text()).toBe(message);
    await wrapper.get('[data-testid="unlockAccountBtn"]').trigger('click');

    expect(router.push).toHaveBeenCalledExactlyOnceWith({
      name: 'AccountAccessRecovery',
      query: { address: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94' },
    });
    expect(wrapper.emitted('close')).toBeUndefined();
    // The popup names the route without importing the route table.
    expect(readFileSync(resolve(__dirname, '../../src/router/routes.ts'), 'utf8')).toMatch(
      /AccountAccessRecovery = 'AccountAccessRecovery'/u
    );
  });

  it('offers the unlock for a TON phrase reported through the transfer callback', async () => {
    const wrapper = await mountPopup(false, { tx: { from: 'UQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqEBI' } });

    transferCallback?.({ status: false, errors: [{ message: 'ton_seed_needs_previous_password' }] });
    await nextTick();

    expect(wrapper.get('[data-testid="transactionErrorMessage"]').text()).toBe(
      'accountAccess.previousPasswordRequired'
    );
    expect(wrapper.find('[data-testid="unlockAccountBtn"]').exists()).toBe(true);
  });

  it('keeps other failures without the unlock action', async () => {
    const wrapper = await mountPopup(true);

    expect(wrapper.get('[data-testid="transactionErrorMessage"]').text()).toBe('assets.transactionFailedDetails');
    expect(wrapper.find('[data-testid="unlockAccountBtn"]').exists()).toBe(false);
  });
});

describe('NFT result explorer', () => {
  const hash = '0x' + 'ab'.repeat(32);
  afterEach(() => vi.restoreAllMocks());

  it('uses the transaction template for the selected network including its path and query', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    vi.mocked(sendNft).mockResolvedValueOnce({ status: true, hash, errors: [] });
    const view = await mountPopup(false, { extrinsicType: 'nft', tx: { network: 'Ethereum' } });
    useNetworksStore().allNetworks = (registry as unknown as NetworkJson[]).filter(({ name }) => name === 'Ethereum');
    await nextTick();
    await view.get('[data-testid="viewInEtherscanBtn"]').trigger('click');
    expect(open.mock.calls[0][0]).toBe(`https://www.okx.com/web3/explorer/eth/tx/${hash}?channelID=flessw`);
    view.unmount();
  });

  it('shows the recoverable hash and no success mark while an NFT receipt is unknown', async () => {
    vi.mocked(sendNft).mockResolvedValueOnce({
      status: false, outcome: 'unknown', transactionHash: hash, errors: [{ message: 'evm_broadcast_ambiguous' }],
    });
    const view = await mountPopup(false, { extrinsicType: 'nft', tx: { network: 'Ethereum' } });
    useNetworksStore().allNetworks = (registry as unknown as NetworkJson[]).filter(({ name }) => name === 'Ethereum');
    await nextTick();
    expect(view.get('[data-testid="unknownTransactionHash"]').text()).toBe(hash);
    expect(view.find('[data-testid="nftSuccessMsg"]').exists()).toBe(false);
    expect(view.find('.icon-check').exists()).toBe(false);
    expect(view.find('[data-testid="viewInEtherscanBtn"]').exists()).toBe(true);
    expect(view.findAll('.copy-hash')).toHaveLength(1);
    view.unmount();
  });

  it('retains the hash and explorer on a reverted NFT send', async () => {
    vi.mocked(sendNft).mockResolvedValueOnce({ status: false, hash, errors: [] });
    const view = await mountPopup(false, { extrinsicType: 'nft', tx: { network: 'Ethereum' } });
    useNetworksStore().allNetworks = (registry as unknown as NetworkJson[]).filter(({ name }) => name === 'Ethereum');
    await nextTick();
    expect(view.find('[data-testid="transactionErrorMessage"]').exists()).toBe(true);
    expect(view.find('[data-testid="nftSuccessMsg"]').exists()).toBe(false);
    expect(view.find('[data-testid="copyHashBtn"]').exists()).toBe(true);
    expect(view.find('[data-testid="viewInEtherscanBtn"]').exists()).toBe(true);
    view.unmount();
  });

  it('keeps the hash available without offering a missing explorer', async () => {
    vi.mocked(sendNft).mockResolvedValueOnce({ status: true, hash, errors: [] });
    const view = await mountPopup(false, { extrinsicType: 'nft', tx: { network: 'unknown' } });
    expect(view.find('[data-testid="copyHashBtn"]').exists()).toBe(true);
    expect(view.find('[data-testid="viewInEtherscanBtn"]').exists()).toBe(false);
    view.unmount();
  });
});
