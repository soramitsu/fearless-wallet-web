const { checkTransfer, checkCrossChain } = vi.hoisted(() => ({ checkTransfer: vi.fn(), checkCrossChain: vi.fn() }));

vi.mock('@/extension/messaging', () => ({ checkTransfer, checkCrossChain, checkScamAddress: vi.fn() }));
vi.mock('@/screens/wallet&asset/ConfirmationPasswordPopup.vue', () => ({ default: { template: '<div />' } }));

import TransferForm from '@/screens/wallet&asset/TransferForm.vue';

type FormMethod = (this: Record<string, unknown>, ...args: unknown[]) => unknown;
const component = TransferForm as unknown as {
  computed: { tx: FormMethod; evmAssetKey: FormMethod };
  watch: Record<string, unknown>;
  methods: Record<string, FormMethod>;
};

function context() {
  const form: Record<string, unknown> = {
    $emit: vi.fn(),
    assetPrice: '1',
    currency: {},
    currencyBalance: { precision: 8 },
    estimateFeeError: false,
    feeQuoteRevision: 0,
    isBitcoinTransferDisabled: false,
    isFetchingFees: false,
    isTransfer: true,
    isValidAddressByNetwork: true,
    isValidRecipientAddress: true,
    syncedAmount: '0.0005',
    syncedAssetId: 'BTC',
    syncedDestNet: '',
    syncedFee: '0.00000418',
    syncedNetwork: 'Bitcoin',
    syncedRecipient: 'entered-recipient',
    transactionAddress: 'stored-account',
    transferableAmount: '0.0006',
    getFeeEstimateRecipient: vi.fn(() => 'placeholder-recipient'),
    calcTransferableSendMinusFee: vi.fn(),
  };

  for (const [name, method] of Object.entries(component.methods)) form[name] ??= method.bind(form);

  return form;
}

describe('transfer fee approval and max amount', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it('snapshots the EVM chain, asset and units in the confirmation request', () => {
    const row = { id: 'token', precision: 6, isUtility: false };
    const network = { ecosystem: 'ethereum', chainId: '1' };
    const form = { ...context(), originNet: network, currencyBalance: row, syncedNetwork: 'Ethereum', transferAssetId: row.id };
    const tx = component.computed.tx.call(form);
    const quoteKey = () => component.methods.feeQuoteRequestKey.call({
      ...form, evmAssetKey: component.computed.evmAssetKey.call(form),
    });
    const original = quoteKey();

    expect(component.watch.evmAssetKey).toBe('calculateFee');
    row.precision = 18;
    expect(quoteKey()).not.toEqual(original);
    row.precision = 6;
    row.isUtility = true;
    expect(quoteKey()).not.toEqual(original);
    row.isUtility = false;
    network.chainId = '2';
    expect(quoteKey()).not.toEqual(original);
    expect(tx).toMatchObject({ assetId: 'token', approvedEvmAsset: { chainId: '1', id: 'token', precision: 6, isUtility: false } });
  });

  it('quotes the actual recipient and forwards max requests and the reviewed fee cap', async () => {
    const form = context();

    checkTransfer.mockResolvedValue({ estimateFee: '0.00000418', destEstimateFee: '0' });
    await component.methods.verifyTx.call(form, '0.0006', true);
    expect(checkTransfer).toHaveBeenCalledWith(expect.objectContaining({ to: 'entered-recipient', sendMax: true, amount: '0.0006' }));
    expect(component.computed.tx.call(form)).toMatchObject({ approvedMaxFee: '0.00000418', to: 'entered-recipient' });
  });

  it('uses the exact maximum returned by the UTXO quote even after an earlier estimate failed', async () => {
    const form = context();

    form.estimateFeeError = true;
    form.syncedFee = '';
    checkTransfer.mockResolvedValue({ estimateFee: '0.00000356', maxAmount: '0.00059644', destEstimateFee: '0' });
    await component.methods.setMax.call(form);

    expect(form.syncedAmount).toBe('0.00059644');
    expect(form.syncedFee).toBe('0.00000356');
    expect(form.estimateFeeError).toBe(false);
    expect(form.calcTransferableSendMinusFee).not.toHaveBeenCalled();
  });

  it('keeps the Bitcoin fee rate for the Max amount while clearing stale spendable funds', async () => {
    vi.useFakeTimers();
    const form = context();
    form.isQuotedTransferNetwork = true;
    checkTransfer.mockResolvedValue({
      estimateFee: '0.00000356',
      bitcoin: { maxSendable: '0.00059644', spendable: '0.0006', feeRateSatPerVbyte: 3 },
    });
    await component.methods.setMax.call(form);
    component.methods.calculateFee.call(form);
    clearTimeout(form.timeoutSubscription as ReturnType<typeof setTimeout>);
    await component.methods.verifyTx.call(form);
    expect(checkTransfer).toHaveBeenLastCalledWith(expect.objectContaining({
      amount: '0.00059644', bitcoinFeeRateSatPerVbyte: 3,
    }));
    expect(form.bitcoinQuote).toBeNull();

    form.syncedRecipient = 'another-recipient';
    await component.methods.verifyTx.call(form);
    expect(checkTransfer.mock.lastCall?.[0].bitcoinFeeRateSatPerVbyte).toBeUndefined();
  });

  it('quotes the actual spend again when pressing Max leaves the amount unchanged', async () => {
    vi.useFakeTimers();
    const form = context();
    form.isQuotedTransferNetwork = true;
    const bitcoin = { maxSendable: form.syncedAmount, feeRateSatPerVbyte: 3 };
    checkTransfer.mockResolvedValueOnce({ estimateFee: '0', bitcoin });
    checkTransfer.mockResolvedValueOnce({ estimateFee: '0.0000033', bitcoin });
    await component.methods.setMax.call(form);
    await vi.advanceTimersByTimeAsync(2100);
    expect(checkTransfer).toHaveBeenLastCalledWith(expect.objectContaining({ amount: form.syncedAmount, sendMax: false }));
    expect(form.syncedFee).toBe('0.0000033');
  });

  it('invalidates the approved fee immediately and ignores an old quote after an edit', async () => {
    vi.useFakeTimers();
    const form = context();
    let complete: (value: unknown) => void = () => undefined;

    form.verifyTx = vi.fn(() => new Promise((resolve) => { complete = resolve; }));
    const pending = component.methods.calculateEstimates.call(form);

    form.syncedAmount = '0.00055';
    component.methods.calculateFee.call(form);
    expect(form.syncedFee).toBe('');
    expect(form.isFetchingFees).toBe(true);
    complete({ estimateFee: '0.00000418', destEstimateFee: '0' });
    await pending;

    expect(form.syncedFee).toBe('');
    expect(form.isFetchingFees).toBe(true);
    vi.clearAllTimers();
  });

  it('sends the token of the cross-chain quote being confirmed and drops it as soon as the form changes', async () => {
    const form = context();
    Object.assign(form, {
      isTransfer: false,
      syncedNetwork: 'Polkadot',
      syncedDestNet: 'Polkadot Asset Hub',
      syncedAssetId: 'polkadot-dot',
      canonicalAssetKey: 'asset-key',
      reviewedRouteId: 'reviewed-route',
      reviewedRouteProviderId: 'wallet-xcm',
    });
    checkCrossChain.mockResolvedValue({
      estimateFee: '0.01',
      destEstimateFee: '0.001',
      minimum: '0.01',
      executionFingerprint: 'quote-fingerprint',
      quoteToken: 'quote-token',
    });

    await component.methods.calculateEstimates.call(form);
    expect(component.computed.tx.call(form)).toMatchObject({
      expectedOriginFee: '0.01',
      expectedDestinationFee: '0.001',
      expectedExecutionFingerprint: 'quote-fingerprint',
      quoteToken: 'quote-token',
    });

    vi.useFakeTimers();
    component.methods.calculateFee.call(form);
    expect(component.computed.tx.call(form)).toMatchObject({ expectedExecutionFingerprint: '', quoteToken: '' });
    expect(form.crossChainRuntimeMinimum).toBe('');
    expect(form.$emit).toHaveBeenCalledWith('update:runtimeMinimum', '');
    vi.clearAllTimers();
  });
});
