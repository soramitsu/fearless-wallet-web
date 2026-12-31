import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentEvmAsset } from '@extension-base/api/evm/assetReview';
import Extension from '@extension-base/background/handlers/Extension';
import { TransferErrorCode, type BasicTxResponse, type RequestTypes } from '@extension-base/background/types/types';
import registry from '../../remote-config/production/chains/v13/chains.json';
import type State from '@extension-base/background/handlers/State';
import { CrossChainPreviousSendUnresolvedError } from '@/cross-chain/sendLedger';
import { getTransactionFailurePresentation, getUnknownTransactionHash } from '@/helpers/transactionFailure';
import { getTransferErrorLocaleKey } from '@/helpers/transferErrors';

const evm = vi.hoisted(() => ({
  makeEVMTransfer: vi.fn(async (params: Record<string, unknown>, _state: unknown) => {
    (params.acquireKey as () => string)();
  }),
  quoteEVMTransfer: vi.fn(async (_params: Record<string, unknown>, _state: unknown) => ({ fee: 210000000000000n, tx: {} })),
}));
const substrate = vi.hoisted(() => ({ estimateFee: vi.fn(), makeTransfer: vi.fn() }));
const sendsInDoubt = vi.hoisted(() => ({ assertSubstrateSendAvailable: vi.fn(async () => undefined) }));
vi.mock('@/consts/global', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/consts/global')>(), IS_EXTENSION: true, IS_EXTENSION_SMOKE: false,
}));
vi.mock('@/sora', () => ({}));
vi.mock('@extension-base/api/evm/transfer', () => ({ makeEVMTransfer: evm.makeEVMTransfer, quoteEVMTransfer: evm.quoteEVMTransfer }));
vi.mock('@extension-base/api/bitcoin/transfer', () => ({ isBitcoinTransferNetwork: () => false, BitcoinTransactionStatusUnknownError: class extends Error {} }));
vi.mock('@extension-base/api/iroha/transfer', () => ({ isIrohaTransferNetwork: () => false, IrohaTransactionStatusUnknownError: class extends Error {} }));
vi.mock('@extension-base/api/iroha/productionTransferCodec', () => ({}));
vi.mock('@extension-base/api/solana/transfer', () => ({ isSolanaTransferNetwork: () => false, SolanaTransactionStatusUnknownError: class extends Error {} }));
vi.mock('@extension-base/api/substrate/transfer', () => substrate);
vi.mock('@extension-base/api/substrate/shared/sendsInDoubt', () => sendsInDoubt);
vi.mock('@extension-base/api/substrate/sora', () => ({}));
vi.mock('@extension-base/api/substrate/crossChain', () => ({}));
vi.mock('@extension-base/api/substrate/typeRegistry', () => ({}));
vi.mock('@extension-base/api/ton/transfer', () => ({}));
vi.mock('@extension-base/services/wallet-connect-service/utils', () => ({}));
vi.mock('@extension-base/services/wallet-connect-service/consts', () => ({}));
vi.mock('@extension-base/services/request-service/handlers/solanaSigning', () => ({}));
vi.mock('@extension-base/services/polkamarkt-service', () => ({}));
vi.mock('@extension-base/background/helpers', () => ({}));
vi.mock('@extension-base/background/handlers/utils', () => ({
  getBalanceItem: () => ({ isUtility: true, id: 'ETH', precision: 18, transferable: '7' }),
  isNativeEVMNetwork: (network: string) => network === 'ethereum',
}));
vi.mock('@/helpers', () => ({ isTonNetwork: () => false }));
vi.mock('@/consts/currencies', () => ({}));
vi.mock('@/consts/networks', () => ({ ALL_NETWORKS: 'all' }));
vi.mock('@/cross-chain/requestValidation', () => ({}));
vi.mock('@/defi/polkaswapExecutionGuard', () => ({}));
vi.mock('@extension-base/const', () => ({}));
vi.mock('@extension-base/background/handlers/ExtensionBase', () => ({
  default: class { constructor(protected state: State) {} },
}));

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  evm.makeEVMTransfer.mockClear();
  evm.quoteEVMTransfer.mockClear();
});

function extensionWith(
  exportKey: ReturnType<typeof vi.fn>,
  callback: ReturnType<typeof vi.fn>,
  cancelSubscription = vi.fn(),
  options: { unlockPair?: () => void; createSubscription?: () => unknown; getTokenBalance?: () => unknown;
    session?: { walletAuthenticationRevision: number };
    network?: { chainId: string; ecosystem: string; assets: unknown[] } } = {}
) {
  const extension = new Extension({
    keyringService: {
      unlockPair: options.unlockPair ?? vi.fn(() => true), getSubstrateAddress: () => 'from', accountExportPrivateKey: exportKey,
      get walletAuthenticationRevision() { return options.session?.walletAuthenticationRevision ?? 0; },
    },
    subscriptionService: { createSubscription: options.createSubscription ?? (() => callback), cancelSubscription },
    networkService: { networkMap: { ethereum: options.network ?? { chainId: '1', ecosystem: 'ethereum', assets: [{ id: 'ETH', precision: 18, isUtility: true }] } } },
    balanceService: { getTokenBalance: options.getTokenBalance ?? (() => ({ symbol: 'ETH', balances: [] })) },
  } as unknown as State);

  return extension as unknown as {
    makeTransfer(id: string, request: RequestTypes['pri(accounts.makeTransfer)'], port?: unknown): Promise<BasicTxResponse>;
    checkTransfer(request: RequestTypes['pri(accounts.checkTransfer)']): Promise<{ estimateFee: string }>;
  };
}

const from = '0x' + '11'.repeat(20);
const to = '0x' + '22'.repeat(20);
const request = (extra: Record<string, unknown> = {}) =>
  ({ networkKey: 'ethereum', from, to, assetId: 'ETH', amount: '1',
    approvedEvmAsset: { chainId: '1', id: 'ETH', precision: 18, isUtility: true }, ...extra }) as RequestTypes['pri(accounts.makeTransfer)'];

describe('background transfer results and fee approval', () => {
  it('refuses to pay native value for a wrapped contract marked as a second utility asset', () => {
    const network = registry.find((chain) => chain.name === 'X Layer Mainnet')!;
    const native = network.assets.find((asset) => asset.symbol === 'okb')!;
    const wrapped = network.assets.find((asset) => asset.symbol === 'wokb')!;
    const allowed = (assets: unknown[], row: { id: string }) =>
      currentEvmAsset({ ...network, assets } as unknown as Parameters<typeof currentEvmAsset>[0],
        row.id, row as Parameters<typeof currentEvmAsset>[2]);

    expect(allowed(network.assets, native)).toBe(true);
    expect(allowed(network.assets, wrapped)).toBe(false);
    expect(allowed([wrapped], wrapped)).toBe(false);
    const second = { ...wrapped, ethereumType: 'normal' };

    expect(allowed([native, second], second)).toBe(false);
    const token = { ...wrapped, isUtility: false };

    expect(allowed([native, token], token)).toBe(true);
    expect(allowed([native], token)).toBe(false);
    const discovered = { ...token, type: 'erc20', assetMetadataSource: 'tokenList' };

    expect(allowed([native], discovered)).toBe(true);
  });

  it('rechecks a detached review if the registry changes while preparing to sign', async () => {
    const network = { chainId: '1', ecosystem: 'ethereum', assets: [{ id: 'ETH', precision: 18, isUtility: true }] };
    const transfer = request({ approvedMaxFee: '1' });
    const exportKey = vi.fn(() => ({ privateKey: 'test' }));
    const unlockPair = vi.fn(() => true);
    const extension = extensionWith(exportKey, vi.fn(), vi.fn(), { network, unlockPair });

    evm.makeEVMTransfer.mockImplementationOnce(async (params) => {
      const check = params.finalGuard as () => void;

      check();
      network.chainId = '2';
      transfer.approvedEvmAsset!.chainId = '2';
      check();
      throw new Error('unexpected approval');
    });
    expect(await extension.makeTransfer('id', transfer)).toMatchObject({ status: false, errors: [{ message: 'transfer_failed' }] });
    expect(unlockPair).not.toHaveBeenCalled();
    expect(exportKey).not.toHaveBeenCalled();
    const check = evm.makeEVMTransfer.mock.calls[0][0].finalGuard as () => void;

    expect(check).toThrow('transfer_failed');
    network.chainId = '1';
    expect(check).not.toThrow();
    network.assets[0].precision = 6;
    expect(check).toThrow('transfer_failed');
  });

  it.each(['0', '0x0', '-1', '1.5', '  ', '1x0'])('rejects a registry chain ID of %j before unlocking', async chainId => {
    const network = { chainId, ecosystem: 'ethereum', assets: [{ id: 'ETH', precision: 18, isUtility: true }] };
    const unlockPair = vi.fn();
    const exportKey = vi.fn();
    const extension = extensionWith(exportKey, vi.fn(), vi.fn(), { network, unlockPair });
    const transfer = request({ approvedMaxFee: '1' });
    transfer.approvedEvmAsset!.chainId = chainId;

    expect(await extension.makeTransfer('id', transfer)).toMatchObject({ status: false });
    expect(unlockPair).not.toHaveBeenCalled();
    expect(exportKey).not.toHaveBeenCalled();
  });

  it('opens a Substrate key only after the adapter checked the fee, and stops when it does not open', async () => {
    vi.useFakeTimers();
    const unlockPair = vi.fn(() => false);
    const extension = extensionWith(vi.fn(), vi.fn(), vi.fn(), { unlockPair });
    const substrateRequest = (extra: Record<string, unknown> = {}) => request({ networkKey: 'relay', approvedMaxFee: '1', ...extra });

    substrate.makeTransfer.mockImplementationOnce(async () => { throw new Error('transfer_fee_changed'); });
    expect(await extension.makeTransfer('id', substrateRequest())).toMatchObject({ status: false, errors: [{ message: 'transfer_fee_changed' }] });
    expect(unlockPair).not.toHaveBeenCalled();

    substrate.makeTransfer.mockImplementationOnce(async (params: { unlockKey: () => void }) => { params.unlockKey(); });
    expect(await extension.makeTransfer('id', substrateRequest())).toMatchObject({ status: false, errors: [{ message: 'transfer_failed' }] });
    expect(unlockPair).toHaveBeenCalledExactlyOnceWith(from);

    // Mobile signing does not open the local key.
    substrate.makeTransfer.mockImplementationOnce(async (params: { unlockKey: () => void; callback: (response: BasicTxResponse) => void }) => {
      params.unlockKey();
      params.callback({ status: true });
    });
    expect(await extension.makeTransfer('id', substrateRequest({ isMobile: true }))).toEqual({ status: true });
    expect(unlockPair).toHaveBeenCalledOnce();
  });

  it('reports a failed unlock once to the subscriber and stops before export', async () => {
    vi.useFakeTimers();
    const exportKey = vi.fn();
    const callback = vi.fn();
    const createSubscription = vi.fn(() => callback);
    const unlockPair = vi.fn(() => false);
    const extension = extensionWith(exportKey, callback, vi.fn(), { unlockPair, createSubscription });
    const result = await extension.makeTransfer('id', request({ approvedMaxFee: '1' }));

    expect(result).toStrictEqual({ status: false, errors: [{ code: 'transferError', message: 'transfer_failed' }] });
    expect(callback).toHaveBeenCalledExactlyOnceWith(result);
    expect(createSubscription).toHaveBeenCalledBefore(evm.makeEVMTransfer);
    expect(evm.makeEVMTransfer).toHaveBeenCalledBefore(unlockPair);
    expect(unlockPair).toHaveBeenCalledExactlyOnceWith(from);
    expect(exportKey).not.toHaveBeenCalled();
  });

  it.each(['preparation', 'unlock'])('stops before export on a session change during %s', async stage => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const exportKey = vi.fn(() => ({ privateKey: 'test' }));
    const session = { walletAuthenticationRevision: 1 };
    const unlockPair = vi.fn(() => {
      if (stage === 'unlock') session.walletAuthenticationRevision++;
      return true;
    });
    evm.makeEVMTransfer.mockImplementationOnce(async params => {
      if (stage === 'preparation') session.walletAuthenticationRevision++;
      (params.acquireKey as () => string)();
    });
    const extension = extensionWith(exportKey, callback, vi.fn(), { unlockPair, session });
    const result = await extension.makeTransfer('id', request({ approvedMaxFee: '1' }));
    expect(result).toMatchObject({ status: false, errors: [{ message: 'Wallet changed during transfer. Start again after unlocking.' }] });
    expect(callback).toHaveBeenCalledExactlyOnceWith(result);
    expect(evm.makeEVMTransfer).toHaveBeenCalledOnce();
    expect(unlockPair).toHaveBeenCalledTimes(stage === 'unlock' ? 1 : 0);
    expect(exportKey).not.toHaveBeenCalled();
  });

  it.each([
    { approvedEvmAsset: undefined },
    { approvedEvmAsset: { chainId: '1', id: 'ETH', precision: 6, isUtility: true } },
    { approvedEvmAsset: { chainId: '1', id: 'ETH', precision: 18, isUtility: false } },
    { approvedEvmAsset: { chainId: '2', id: 'ETH', precision: 18, isUtility: true } },
    { assetId: 'different' },
    { approvedMaxFee: undefined },
    { approvedMaxFee: 'invalid' },
    { approvedMaxFee: '-1' },
  ])('denies an unreviewed request before unlock and key export %#', async (change) => {
    vi.useFakeTimers();
    const unlockPair = vi.fn(() => true);
    const exportKey = vi.fn();
    const extension = extensionWith(exportKey, vi.fn(), vi.fn(), { unlockPair });
    const result = await extension.makeTransfer('id', request({ approvedMaxFee: '1', ...change }));

    expect(result.status).toBe(false);
    expect(unlockPair).not.toHaveBeenCalled();
    expect(exportKey).not.toHaveBeenCalled();
    expect(evm.makeEVMTransfer).not.toHaveBeenCalled();
  });

  it.each([
    ['previous_password_required', 'previous_password_required'],
    ['synthetic unlock detail', 'transfer_failed'],
  ])('reports only the public message for %s during deferred unlock', async (message, expected) => {
    vi.useFakeTimers();
    const original = new Error(message, { cause: new Error('synthetic private cause') });
    const callback = vi.fn();
    const createSubscription = vi.fn(() => callback);
    const exportKey = vi.fn();
    const unlockPair = vi.fn(() => { throw original; });
    const extension = extensionWith(exportKey, callback, vi.fn(), { unlockPair, createSubscription });
    const result = await extension.makeTransfer('id', request({ approvedMaxFee: '1' }));

    expect(result).toStrictEqual({ status: false, errors: [{ code: 'transferError', message: expected }] });
    expect(callback).toHaveBeenCalledExactlyOnceWith(result);
    expect(createSubscription).toHaveBeenCalledBefore(unlockPair);
    expect(unlockPair).toHaveBeenCalledExactlyOnceWith(from);
    expect(exportKey).not.toHaveBeenCalled();
  });

  it.each(['balance lookup', 'key export', 'preparation'])('keeps %s diagnostics out of both the subscriber and final reply', async (stage) => {
    vi.useFakeTimers();
    const error = new Error('synthetic private detail', { cause: 'synthetic private cause' });
    const exportKey = vi.fn(() => ({ privateKey: 'test' }));
    const unlockPair = vi.fn(() => true);
    if (stage === 'key export') exportKey.mockImplementationOnce(() => { throw error; });
    if (stage === 'preparation') evm.makeEVMTransfer.mockRejectedValueOnce(error);
    const callback = vi.fn();
    const extension = extensionWith(exportKey, callback, vi.fn(), {
      unlockPair, getTokenBalance: stage === 'balance lookup' ? () => { throw error; } : undefined,
    });
    const result = await extension.makeTransfer('id', request({ approvedMaxFee: '1' }));

    expect(result).toStrictEqual({ status: false, errors: [{ code: 'transferError', message: 'transfer_failed' }] });
    expect(callback).toHaveBeenCalledExactlyOnceWith(result);
    expect(exportKey).toHaveBeenCalledTimes(stage === 'key export' ? 1 : 0);
    expect(unlockPair).toHaveBeenCalledTimes(stage === 'key export' ? 1 : 0);
    expect(evm.makeEVMTransfer).toHaveBeenCalledTimes(stage === 'balance lookup' ? 0 : 1);
  });

  it('stops notifying a disconnected popup without losing the result or cancelling twice', async () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const cancel = vi.fn();
    const extension = extensionWith(vi.fn(() => ({ privateKey: 'test' })), callback, cancel);
    const listeners: (() => void)[] = [];
    const port = { onDisconnect: { addListener: (fn: () => void) => { listeners.push(fn); }, removeListener: vi.fn() } };
    evm.makeEVMTransfer.mockImplementationOnce(async (params) => {
      listeners.forEach((disconnect) => disconnect());
      (params.acquireKey as () => string)();
      (params.callback as (value: BasicTxResponse) => void)({ status: true });
    });

    const result = await extension.makeTransfer('id', request({ approvedMaxFee: '0.01' }), port);
    expect(result).toEqual({ status: true });
    expect(callback).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(cancel).toHaveBeenCalledExactlyOnceWith('id', port);
    expect(port.onDisconnect.removeListener.mock.calls.every(([listener]) => listeners.includes(listener))).toBe(true);
    expect(port.onDisconnect.removeListener).toHaveBeenCalled();
  });

  it('reports a failed Substrate estimate as retryable and passes the native fee cap through to submission', async () => {
    vi.useFakeTimers();
    substrate.estimateFee.mockRejectedValueOnce(new Error('transfer_fee_unavailable'));
    // It returns the page's answer from an async function: the send must not wait until the page shows the outcome.
    substrate.makeTransfer.mockImplementationOnce(async ({ callback }) => callback({ status: true }));
    const extension = extensionWith(vi.fn(), vi.fn());
    const transfer = request({ from: 'sender', networkKey: 'Relay', approvedMaxFee: '0.01' });
    await expect(extension.checkTransfer(transfer)).resolves.toMatchObject({ errors: [{ message: 'common.estimateFeeError' }] });
    // The asset id selects the requested asset's row in its symbol group.
    expect(substrate.estimateFee).toHaveBeenCalledWith(
      'Relay', transfer.to, transfer.amount, expect.anything(), expect.anything(), 'from', transfer.assetId
    );
    await expect(extension.makeTransfer('id', transfer)).resolves.toEqual({ status: true });
    expect(substrate.makeTransfer).toHaveBeenCalledWith(expect.objectContaining({ approvedMaxFee: '0.01' }));
  });

  it('quotes no Substrate send while an earlier one from the account on that network may still be included', async () => {
    sendsInDoubt.assertSubstrateSendAvailable.mockRejectedValueOnce(new Error('substrate_previous_send_unresolved'));
    substrate.estimateFee.mockClear();
    const extension = extensionWith(vi.fn(), vi.fn());

    await expect(extension.checkTransfer(request({ from: 'sender', networkKey: 'Relay' }))).resolves.toMatchObject({
      errors: [{ message: 'substrate_previous_send_unresolved' }],
    });
    // The network's name too: a cross-chain send from it is recorded under it, and holds this send back as well.
    expect(sendsInDoubt.assertSubstrateSendAvailable).toHaveBeenLastCalledWith('sender', undefined, undefined, 'Relay');
    expect(substrate.estimateFee).not.toHaveBeenCalled();
    expect(getTransferErrorLocaleKey('substrate_previous_send_unresolved')).toBe('assets.transactionStatusUnknown');
  });

  it('answers a refused Substrate resend with the earlier send\'s hash, as an unknown outcome', async () => {
    vi.useFakeTimers();
    const hash = 'cd'.repeat(32);
    substrate.makeTransfer.mockRejectedValueOnce(new CrossChainPreviousSendUnresolvedError(hash, 'substrate_previous_send_unresolved'));
    const callback = vi.fn();
    const extension = extensionWith(vi.fn(), callback);

    const response = await extension.makeTransfer('id', request({ from: 'sender', networkKey: 'Relay', approvedMaxFee: '0.01' }));

    expect(response).toEqual({
      status: false,
      outcome: 'unknown',
      transactionHash: hash,
      errors: [{ code: TransferErrorCode.TRANSFER_ERROR, message: 'substrate_previous_send_unresolved' }],
    });
    expect(callback).toHaveBeenCalledExactlyOnceWith(response);
    // The result screen shows the earlier hash and says the funds may already have moved.
    expect(getUnknownTransactionHash(response)).toBe(hash);
    expect(getTransactionFailurePresentation(response)).toEqual({ key: 'assets.transactionStatusUnknownDetails' });
  });

  it('returns the actual callback outcome and releases the one-shot subscription after settlement', async () => {
    vi.useFakeTimers();
    const outcome = { status: false, errors: [{ message: 'transfer_fee_changed' }] };
    const callback = vi.fn();
    const cancel = vi.fn();
    const unlockPair = vi.fn(() => true);
    const exportKey = vi.fn(() => ({ privateKey: 'test' }));
    evm.makeEVMTransfer.mockImplementationOnce(async (params) => {
      (params.callback as (value: BasicTxResponse) => void)(outcome);
    });

    const extension = extensionWith(exportKey, callback, cancel, { unlockPair });
    const response = await extension.makeTransfer('id', request({ approvedMaxFee: '0.01' }));

    expect(response).toEqual(outcome);
    expect(unlockPair).not.toHaveBeenCalled();
    expect(exportKey).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledExactlyOnceWith(outcome);
    await vi.advanceTimersByTimeAsync(500);
    expect(cancel).toHaveBeenCalledExactlyOnceWith('id', undefined);
  });

  it('does not turn an adapter with no outcome into a successful payment', async () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const extension = extensionWith(vi.fn(() => ({ privateKey: 'test' })), callback);
    const response = await extension.makeTransfer('id', request({ approvedMaxFee: '0.01' }));
    expect(response).toMatchObject({ status: false, outcome: 'unknown' });
    expect(callback).toHaveBeenCalledExactlyOnceWith(response);
  });

  it('is refused before the key is opened', async () => {
    vi.useFakeTimers();
    const exportKey = vi.fn(() => ({ privateKey: '0x' + '11'.repeat(32) }));
    const callback = vi.fn();

    const result = await extensionWith(exportKey, callback).makeTransfer('id', request());

    expect(result).toMatchObject({ status: false, errors: [{ message: 'transfer_fee_approval_required' }] });
    expect(callback).toHaveBeenCalledExactlyOnceWith(result);
    expect(exportKey).not.toHaveBeenCalled();
    expect(evm.makeEVMTransfer).not.toHaveBeenCalled();
  });

  it('passes the reviewed fee and defers unlock and export until the adapter asks', async () => {
    vi.useFakeTimers();
    const exportKey = vi.fn(() => ({ privateKey: 'synthetic marker' }));
    const unlockPair = vi.fn(() => true);
    const extension = extensionWith(exportKey, vi.fn(), vi.fn(), { unlockPair });
    const ready = Promise.withResolvers<void>();
    evm.makeEVMTransfer.mockImplementationOnce(async (params) => {
      await ready.promise;
      const key = (params.acquireKey as () => string)();
      (params.callback as (value: BasicTxResponse) => void)({ status: key === 'synthetic marker' });
    });
    const pending = extension.makeTransfer('id', request({ approvedMaxFee: '0.00021' }));
    expect(evm.makeEVMTransfer).toHaveBeenCalledOnce();
    const params = evm.makeEVMTransfer.mock.calls[0][0];
    expect(params).toMatchObject({ approvedMaxFee: '0.00021', approvedChainId: 1n, amount: '1', from, to, acquireKey: expect.any(Function) });
    expect(params).not.toHaveProperty('privateKey');
    expect(unlockPair).not.toHaveBeenCalled();
    expect(exportKey).not.toHaveBeenCalled();
    ready.resolve();
    await expect(pending).resolves.toEqual({ status: true });
    expect(unlockPair).toHaveBeenCalledExactlyOnceWith(from);
    expect(unlockPair).toHaveBeenCalledBefore(exportKey);
    expect(exportKey).toHaveBeenCalledExactlyOnceWith({ address: from });
  });
});

describe('the EVM fee quote', () => {
  it.each([
    ['2.5', '2.5'],
    ['', '7'],
    ['0', '7'],
    ['abc', '7'],
  ])('prices an entered amount of %j as %s, the amount the capped send will estimate', async (amount, priced) => {
    const quote = await extensionWith(vi.fn(), vi.fn()).checkTransfer({
      networkKey: 'ethereum', from, to, assetId: 'ETH', amount,
    } as RequestTypes['pri(accounts.checkTransfer)']);

    expect(evm.quoteEVMTransfer.mock.calls[0][0]).toMatchObject({ amount: priced });
    expect(quote.estimateFee).toBe('0.00021');
  });

  it('answers a transfer the node cannot estimate with the Send screen’s fee estimate error', async () => {
    evm.quoteEVMTransfer.mockRejectedValueOnce(new Error('execution reverted'));
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const quote = await extensionWith(vi.fn(), vi.fn()).checkTransfer({
      networkKey: 'ethereum', from, to, assetId: 'ETH', amount: '1',
    } as RequestTypes['pri(accounts.checkTransfer)']);

    expect(quote).toMatchObject({ errors: [{ message: 'common.estimateFeeError' }] });
    info.mockRestore();
  });
});
