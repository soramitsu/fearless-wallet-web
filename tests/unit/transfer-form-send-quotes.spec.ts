import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  checkTransfer: vi.fn(),
  network: {
    active: true,
    assets: [{ id: 'BTC', isUtility: true, precision: 8, symbol: 'BTC' }] as Array<Record<string, unknown>>,
    chainId: 'bitcoin:mainnet',
    ecosystem: 'bitcoin',
    favorite: [],
    name: 'Bitcoin',
  },
}));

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
vi.mock('@/stores/networks', () => ({
  useNetworksStore: () => ({
    getAssetPrice: () => ({ price: 60_000 }),
    getNetwork: () => mocks.network,
    networks: [mocks.network],
  }),
}));
vi.mock('@/stores/accounts', () => ({
  useAccountsStore: () => ({
    accounts: [],
    acountsEcosystem: [],
    balances: [
      {
        balances: [{ id: 'BTC', isUtility: true, name: 'Bitcoin', precision: 8, transferable: '0.5', total: '0.6' }],
        groupId: 'BTC',
        priceId: 'bitcoin',
        relayChain: 'bitcoin',
        symbol: 'BTC',
      },
      {
        balances: [{ id: 'SOL', isUtility: true, name: 'Solana', precision: 9, transferable: '20', total: '20' }],
        groupId: 'SOL',
        priceId: 'solana',
        relayChain: 'solana',
        symbol: 'SOL',
      },
    ],
    fiatSymbol: '$',
    selectedNetwork: 'Bitcoin',
    selectedWallet: { address: 'wallet', bitcoinAddress: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', name: 'Wallet' },
  }),
}));
vi.mock('@/util/BaseApi', () => ({
  default: {
    formatAddress: (_wallet: unknown, network: string) =>
      network === 'Solana' ? 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk' : 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
    isBitcoinAddress: (address: string) => address.startsWith('bc1'),
    isBitcoinNetwork: (network: string) => network === 'Bitcoin',
    isEthereumNetwork: () => false,
    isSameAddress: () => false,
    isSolanaNetwork: (network: string) => network === 'Solana',
    validateAddress: (address: string) => address.startsWith('bc1') || address.startsWith('1'),
    validateAddressByNetwork: () => true,
  },
}));

import { APIItemState } from '@extension-base/api/types/networks';
import TransferForm from '@/screens/wallet&asset/TransferForm.vue';

const bitcoinQuote = {
  awaitingConfirmation: '0.1',
  fee: '0.00000564',
  feeRateSatPerVbyte: 4,
  maxSendable: '0.49999436',
  pendingPreviousSend: false,
  recipientType: 'p2tr',
  spendable: '0.5',
};

const mountForm = (
  props: Record<string, string> = {
    assetId: 'BTC',
    recipient: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
    selectedNetwork: 'Bitcoin',
  }
) =>
  mount(TransferForm, {
    props: {
      amount: '',
      extrinsicType: 'transfer',
      partialFee: '',
      ...props,
    },
    global: {
      mocks: { $n: (value: number) => String(value), $router: { push: vi.fn() }, $t: (key: string, props?: Record<string, string>) => (props ? `${key}:${JSON.stringify(props)}` : key) },
      stubs: {
        AboveForm: { template: '<main><slot /></main>' },
        Alert: true,
        BadgeButton: true,
        ConfirmationPasswordPopup: true,
        EditAddressBook: true,
        ExistentialPopup: true,
        FButton: true,
        FInput: true,
        HistoryBook: true,
        InfoRow: { props: ['text', 'value', 'price'], template: '<div class="info-row" :data-text="text">{{ value }}</div>' },
        InputWithIcon: true,
        Scroll: { template: '<div><slot /></div>' },
        SelectInput: { props: ['totalAmount'], template: '<div data-testid="selectInput" :data-total="totalAmount" />' },
        SelectPopup: true,
        Tooltip: true,
        WalletInfo: true,
        WarningAddressPopup: true,
      },
    },
  });

describe('Send screen Bitcoin quote', () => {
  const originalFlag = process.env.VUE_APP_ENABLE_BITCOIN_TRANSFERS;

  beforeEach(() => {
    vi.useFakeTimers();
    setActivePinia(createPinia());
    process.env.VUE_APP_ENABLE_BITCOIN_TRANSFERS = 'true';
    mocks.checkTransfer.mockReset();
    mocks.checkTransfer.mockResolvedValue({ bitcoin: bitcoinQuote, destEstimateFee: '0', errors: [], estimateFee: bitcoinQuote.fee });
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalFlag === undefined) delete process.env.VUE_APP_ENABLE_BITCOIN_TRANSFERS;
    else process.env.VUE_APP_ENABLE_BITCOIN_TRANSFERS = originalFlag;
  });

  it('only offers wallets with a usable Bitcoin destination and ignores stale choices', async () => {
    const wrapper = mountForm();
    const bitcoinAddress = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
    const wallets = [
      { address: 'first', name: 'First', bitcoinAddress }, { address: 'second', name: 'Second' },
      { ...wrapper.vm.accountsStore.selectedWallet, active: true },
    ];
    Object.assign(wrapper.vm.accountsStore, { accounts: wallets });
    await wrapper.setData({ showMyWallets: true });
    expect(wrapper.findAll('.wallet')).toHaveLength(1);
    const [first, second] = wrapper.vm.accountsStore.accounts;
    wrapper.vm.setWallet(second);
    expect(wrapper.emitted('update:recipient')).toBeUndefined();
    expect(wrapper.vm.showMyWallets).toBe(true);
    wrapper.vm.setWallet(first);
    expect(wrapper.emitted('update:recipient')).toEqual([[bitcoinAddress]]);
    expect(wrapper.vm.showMyWallets).toBe(false);
    wrapper.vm.toggleMyWalletsVisibility();
    Object.assign(wrapper.vm.accountsStore, { accounts: [second] });
    await flushPromises();
    expect(wrapper.vm.showMyWalletsButton).toBe(false);
    expect(wrapper.vm.showMyWallets).toBe(false);
    wrapper.vm.setWallet(first);
    expect(wrapper.emitted('update:recipient')).toHaveLength(1);
    wrapper.unmount();
  });

  describe('pasting a recipient', () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    it.each(['recipient', 'network', 'review'])('ignores a delayed paste after a %s change', async (change) => {
      let finish!: (text: string) => void;
      const readText = () => new Promise<string>((resolve) => { finish = resolve; });
      vi.stubGlobal('navigator', { clipboard: { readText } });
      const wrapper = mountForm();
      const pending = wrapper.vm.paste();
      if (change === 'recipient') await wrapper.setProps({ recipient: 'another-recipient' });
      if (change === 'network') await wrapper.setProps({ selectedNetwork: 'Solana' });
      if (change === 'review') await wrapper.setData({ step: 2 });
      finish('older-address');
      await pending;
      expect(wrapper.emitted('update:recipient')).toBeUndefined();
      wrapper.unmount();
    });

    it('applies only the most recent paste even if the earlier read finishes last', async () => {
      let finish!: (text: string) => void;
      const readText = vi.fn().mockReturnValueOnce(new Promise<string>((resolve) => { finish = resolve; }))
        .mockResolvedValueOnce(' new-address\n');
      vi.stubGlobal('navigator', { clipboard: { readText } });
      const wrapper = mountForm();
      const pending = wrapper.vm.paste();
      await wrapper.vm.paste();
      finish('older-address');
      await pending;
      expect(wrapper.emitted('update:recipient')).toEqual([['new-address']]);
      wrapper.unmount();
    });

    it('keeps the entered recipient and explains an empty clipboard', async () => {
      vi.stubGlobal('navigator', { clipboard: { readText: async () => '  ' } });
      const wrapper = mountForm();
      await wrapper.vm.paste();
      await flushPromises();
      expect(wrapper.emitted('update:recipient')).toBeUndefined();
      expect(wrapper.get('[data-testid="pasteFailed"]').text()).toBe('assets.pasteFailed');
      wrapper.unmount();
    });
  });

  it('quotes against the entered recipient and shows fee rate, spendable and pending coins', async () => {
    const wrapper = mountForm();

    await flushPromises();

    expect(mocks.checkTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ amount: '0', to: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr' })
    );
    expect(wrapper.get('[data-text="assets.bitcoinFeeRate"]').text()).toBe('assets.bitcoinFeeRateValue:{"rate":"4"}');
    expect(wrapper.get('[data-testid="selectInput"]').attributes('data-total')).toBe('0.5');
    expect(wrapper.get('[data-testid="bitcoinAwaitingConfirmation"]').text()).toContain('0.1 BTC');
    expect(wrapper.get('[data-testid="bitcoinRecipientTypes"]').text()).toContain('1, 3, bc1q, bc1p');
  });

  it('fills Max with the quoted maximum and sends at the reviewed fee rate', async () => {
    const wrapper = mountForm();

    await flushPromises();
    await (wrapper.vm as unknown as { setMax: () => Promise<void> }).setMax();

    expect(wrapper.emitted('update:amount')?.at(-1)).toEqual(['0.49999436']);
    expect((wrapper.vm as unknown as { tx: Record<string, unknown> }).tx).toMatchObject({ bitcoinFeeRateSatPerVbyte: 4 });
  });

  it('refreshes an active Max for a recipient with a different output size', async () => {
    const wrapper = mountForm({ assetId: 'BTC', recipient: '', selectedNetwork: 'Bitcoin' });
    await flushPromises();
    await (wrapper.vm as unknown as { setMax: () => Promise<void> }).setMax();
    await wrapper.setProps({ amount: bitcoinQuote.maxSendable });
    await vi.advanceTimersByTimeAsync(2100);
    const recipient = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
    const smallerMax = '0.49999388';
    mocks.checkTransfer.mockResolvedValue({
      bitcoin: { ...bitcoinQuote, maxSendable: smallerMax }, destEstimateFee: '0', estimateFee: '0',
    });
    await wrapper.setProps({ recipient });
    await vi.advanceTimersByTimeAsync(2100);
    expect(mocks.checkTransfer).toHaveBeenLastCalledWith(expect.objectContaining({ amount: '0', sendMax: true, to: recipient }));
    expect(wrapper.emitted('update:amount')?.at(-1)).toEqual([smallerMax]);
    wrapper.unmount();
  });

  it('names an earlier send waiting in the mempool and keeps Continue blocked until it confirms', async () => {
    const previousSend = {
      amount: '0.0004',
      inMempool: true,
      recipient: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
      txid: 'ab'.repeat(32),
    };

    mocks.checkTransfer.mockResolvedValue({
      bitcoin: { ...bitcoinQuote, previousSend, unavailableReason: 'bitcoin_previous_send_unconfirmed' },
      destEstimateFee: '0',
      errors: [{ message: 'bitcoin_previous_send_unconfirmed' }],
      estimateFee: bitcoinQuote.fee,
    });

    const wrapper = mountForm();

    await flushPromises();

    expect(wrapper.get('[data-testid="bitcoinPreviousSend"]').text()).toBe(
      `assets.bitcoinPreviousSendOnNetwork:${JSON.stringify({
        amount: '0.0004 BTC',
        recipient: 'bc1p5cyx…kedrcr',
        txid: 'abababab…abababab',
      })}`
    );
    expect((wrapper.vm as unknown as { buttonText: string }).buttonText).toBe('assets.bitcoinPreviousSendUnconfirmed');
  });

  it('says an earlier send of unknown outcome has its coins reused', async () => {
    mocks.checkTransfer.mockResolvedValue({
      bitcoin: {
        ...bitcoinQuote,
        pendingPreviousSend: true,
        previousSend: { amount: '0.0004', inMempool: false, recipient: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', txid: 'cd'.repeat(32) },
      },
      destEstimateFee: '0',
      errors: [],
      estimateFee: bitcoinQuote.fee,
    });

    const wrapper = mountForm();

    await flushPromises();

    expect(wrapper.get('[data-testid="bitcoinPreviousSend"]').text()).toContain('assets.bitcoinPreviousSendReused:');
    expect(wrapper.get('[data-testid="bitcoinPreviousSend"]').text()).toContain('"recipient":"1BvBMSEY…JaNVN2"');
  });

  it('hides the Bitcoin network from the Send pickers while a remote veto is remembered', async () => {
    const { useSendKillSwitchStore } = await import('@/stores/sendKillSwitch');

    useSendKillSwitchStore().killSwitch.vetoes.bitcoinSend = true;

    const wrapper = mountForm();

    await flushPromises();

    expect((wrapper.vm as unknown as { optionsNetworks: unknown[] }).optionsNetworks).toEqual([]);
    expect((wrapper.vm as unknown as { buttonText: string }).buttonText).toBe('assets.bitcoinTransfersDisabled');
  });
});

describe('Send screen Solana quote', () => {
  const originalFlag = process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS;

  beforeEach(() => {
    vi.useFakeTimers();
    setActivePinia(createPinia());
    process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS = 'true';
    Object.assign(mocks.network, {
      assets: [{ id: 'SOL', isUtility: true, precision: 9, symbol: 'SOL' }],
      chainId: 'solana:mainnet',
      ecosystem: 'solana',
      name: 'Solana',
    });
    mocks.checkTransfer.mockReset();
    mocks.checkTransfer.mockResolvedValue({
      destEstimateFee: '0',
      errors: [],
      estimateFee: '0.00204428',
      solana: {
        accountCreationDeposit: '0.00203928',
        baseFee: '0.000005',
        computeUnitLimit: 60_000,
        computeUnitPriceMicroLamports: 50_000,
        maxSendable: '12',
        priorityFee: '0.000003',
        recipientIsTokenAccount: false,
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.assign(mocks.network, {
      assets: [{ id: 'BTC', isUtility: true, precision: 8, symbol: 'BTC' }],
      chainId: 'bitcoin:mainnet',
      ecosystem: 'bitcoin',
      name: 'Bitcoin',
    });
    if (originalFlag === undefined) delete process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS;
    else process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS = originalFlag;
  });

  it('prices against the wallet’s own Solana address until a recipient is entered and shows the account deposit', async () => {
    const wrapper = mountForm({ assetId: 'SOL', recipient: '', selectedNetwork: 'Solana' });

    await flushPromises();

    expect(mocks.checkTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ amount: '0', to: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk' })
    );
    expect(wrapper.get('[data-text="assets.solanaAccountCreation"]').text()).toBe('0.00203928 SOL');
    expect((wrapper.vm as unknown as { tx: Record<string, unknown> }).tx).toMatchObject({
      solanaComputeUnitPriceMicroLamports: 50_000,
    });
  });

  it('shows the exact source addresses and amounts on both steps and clears them after an edit', async () => {
    const wrapper = mountForm({ assetId: 'SOL', amount: '12.5', recipient: '', selectedNetwork: 'Solana' });
    await flushPromises();
    const debits = [
      { address: '5N3f1tj9v1vc5TUZ8S7mCAnVmjVKrfnzXWhxLaxyZAgt', amount: '8' },
      { address: 'GSpMV7g3LwYkMTXbaDKfX7H26kwFGS5qcA9pEGD9TbFa', amount: '4.5' },
    ];
    expect(wrapper.find('[data-testid="solanaTokenSources"]').exists()).toBe(false);
    await wrapper.setData({ solanaQuote: { tokenPlan: { debits } } });
    for (const step of [1, 2]) {
      await wrapper.setData({ step });
      const review = wrapper.get('[data-testid="solanaTokenSources"]');
      expect(review.get('summary').text()).toContain('assets.solanaSplitPayment');
      expect(review.findAll('bdi').map(item => item.text())).toEqual(debits.map(item => item.address));
      for (const [index, item] of review.findAll('strong').entries()) expect(item.text()).toContain(debits[index].amount);
    }
    await wrapper.setProps({ amount: '3' });
    expect(wrapper.find('[data-testid="solanaTokenSources"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('prices the amount Max filled in at the priority fee Max quoted, and any other amount afresh', async () => {
    const wrapper = mountForm({ assetId: 'SOL', recipient: '', selectedNetwork: 'Solana' });
    const vm = wrapper.vm as unknown as { setMax: () => Promise<void>; verifyTx: () => Promise<unknown> };
    const lastRequest = () => mocks.checkTransfer.mock.lastCall?.[0] as Record<string, unknown>;

    await flushPromises();
    mocks.checkTransfer.mockResolvedValue({
      destEstimateFee: '0',
      errors: [],
      estimateFee: '0.00204428',
      solana: {
        accountCreationDeposit: '0',
        baseFee: '0.000005',
        computeUnitLimit: 20_000,
        computeUnitPriceMicroLamports: 1_000,
        maxSendable: '12',
        priorityFee: '0.000001',
        recipientIsTokenAccount: false,
      },
    });
    await vm.setMax();

    // The parent applies the amount Max emitted; setting it quotes it again, and the market may have moved meanwhile.
    await wrapper.setProps({ amount: '12' });
    await vm.verifyTx();
    expect(lastRequest()).toMatchObject({ amount: '12', solanaComputeUnitPriceMicroLamports: 1_000 });

    await wrapper.setProps({ amount: '3' });
    await vm.verifyTx();
    expect(lastRequest().solanaComputeUnitPriceMicroLamports).toBeUndefined();
  });
});

describe('Send screen balance that no provider could load', () => {
  const balanceUnavailable = (currencyBalance: Record<string, unknown> | undefined): boolean =>
    (TransferForm as unknown as { computed: { balanceUnavailable: (this: unknown) => boolean } }).computed.balanceUnavailable.call({
      currencyBalance,
    });

  it('is unknown, not 0, only when the last update failed and nothing was confirmed before', () => {
    // As TonBalance leaves the TON item when neither TI nor the registry node proves TON mainnet.
    expect(balanceUnavailable({ id: 'TON', name: 'ton mainnet', state: APIItemState.ERROR })).toBe(true);
    // The last confirmed amount is still what can be sent.
    expect(balanceUnavailable({ id: 'TON', name: 'ton mainnet', state: APIItemState.ERROR, transferable: '3.5', total: '3.5' })).toBe(false);
    expect(balanceUnavailable({ id: 'TON', name: 'ton mainnet', state: APIItemState.PENDING })).toBe(false);
    expect(balanceUnavailable({ id: 'TON', name: 'ton mainnet', state: APIItemState.READY, transferable: '0' })).toBe(false);
    expect(balanceUnavailable(undefined)).toBe(false);
  });

  it('says the balance could not be loaded instead of "Insufficient balance", and keeps Continue disabled', () => {
    const computed = (TransferForm as unknown as { computed: Record<string, (this: unknown) => unknown> }).computed;
    // The TON quote has no client-side failure (fee = MAX_TON_FEE), so the amount check is what the user would meet.
    const form = {
      currency: { symbol: 'ton' },
      step: 1,
      estimateFeeError: false,
      isSameAddress: false,
      isValidRecipientAddress: true,
      syncedRecipient: 'UQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqEBI',
      isBitcoinTransferDisabled: false,
      isValidSendAsset: false,
      isValidTransferByUtility: true,
      sendAssetName: 'ton',
      utilityAssetName: 'ton',
      isDisableBtn: false,
      isFetchingFees: false,
      isAllFieldsCorrect: false,
      syncedAmount: '1',
      syncedFee: '0.02',
      balanceUnavailable: true,
    };

    expect(computed.buttonText.call(form)).toBe('assets.balanceNotLoaded');
    expect(computed.buttonDisabled.call(form)).toBe(true);
    // A loaded balance that is too small still says so.
    expect(computed.buttonText.call({ ...form, balanceUnavailable: false })).toEqual({
      text: 'assets.insufficientBalance',
      localeProps: { asset: 'TON' },
    });
    // Even with no amount typed yet, the button never reads as if the wallet were empty.
    expect(computed.buttonDisabled.call({ ...form, syncedAmount: '', isValidSendAsset: true, isAllFieldsCorrect: true })).toBe(true);
  });
});

describe('Send screen cross-chain quote token', () => {
  type Form = Record<string, unknown>;
  const { computed, methods } = TransferForm as unknown as {
    computed: Record<string, (this: Form) => unknown>;
    methods: Record<string, (this: Form, ...args: unknown[]) => unknown>;
  };
  const crossChainForm = (overrides: Form = {}): Form => ({
    isTransfer: false,
    syncedRecipient: 'recipient',
    transactionAddress: 'sender',
    currency: { relayChain: 'polkadot' },
    transferAssetId: 'DOT',
    syncedAmount: '1',
    syncedNetwork: 'Polkadot',
    syncedDestNet: 'Polkadot Asset Hub',
    canonicalAssetKey: 'DOT',
    reviewedRouteId: 'route',
    reviewedRouteProviderId: 'provider',
    syncedFee: '0.01',
    syncedDestNetFee: '0',
    crossChainExecutionFingerprint: 'fingerprint',
    crossChainQuoteToken: '',
    feeQuoteRevision: 0,
    feeQuoteRequestKey: methods.feeQuoteRequestKey,
    resetReview: methods.resetReview,
    ...overrides,
  });

  afterEach(() => vi.useRealTimers());

  it('sends the token the background issued with the quote being confirmed', async () => {
    const form = crossChainForm({
      isBitcoinTransferDisabled: false,
      $emit: vi.fn(),
      verifyTx: async () => ({
        destEstimateFee: '0',
        errors: [],
        estimateFee: '0.01',
        executionFingerprint: 'fingerprint',
        minimum: '0',
        quoteToken: 'token-1',
      }),
    });

    await methods.calculateEstimates.call(form);

    expect(form.crossChainQuoteToken).toBe('token-1');
    expect(computed.tx.call(form)).toMatchObject({ expectedExecutionFingerprint: 'fingerprint', quoteToken: 'token-1' });
  });

  it('drops the token as soon as the form asks for a new quote', () => {
    vi.useFakeTimers();
    const form = crossChainForm({ crossChainQuoteToken: 'token-1', isBitcoinTransferDisabled: false, calculateEstimates: vi.fn() });

    methods.calculateFee.call(form);

    expect(computed.tx.call(form)).toMatchObject({ quoteToken: '' });
  });
});
