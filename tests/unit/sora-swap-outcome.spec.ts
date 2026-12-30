import { beforeEach, describe, expect, it, vi } from 'vitest';
import Extension from '@extension-base/background/handlers/Extension';
import type State from '@extension-base/background/handlers/State';
import type { Port, RequestSwap, SwapProgress } from '@extension-base/background/types/types';
import { SoraDispatchError, SoraSubmissionUnknownError } from '@/sora/submission';
import { SORA_NETWORK_NAME } from '@/consts/sora';
import { CURRENT_WALLET_SECURITY_GENERATION } from '@/util/walletSecurity';

const mocks = vi.hoisted(() => ({ execute: vi.fn(), prepare: vi.fn(), quote: vi.fn(), fee: vi.fn(),
  build: vi.fn(), unlock: vi.fn(), asset: vi.fn(), storage: { get: vi.fn(), set: vi.fn() } }));
vi.mock('@extension-base/stores/Storage', () => ({ storage: mocks.storage }));
vi.mock('@polkadot/phishing', () => ({ checkIfDenied: vi.fn(async () => false) }));
vi.mock('@/sora/cosigner', () => ({ decryptForCosigner: vi.fn(), encryptForCosigners: vi.fn() }));
vi.mock('@extension-base/services', () => ({}));
vi.mock('@extension-base/background/handlers', () => ({ state: {}, extension: {}, handlers: vi.fn() }));
vi.mock('@extension-base/utils/crossenv', () => ({
  chrome: { runtime: { getURL: (path: string) => `chrome-extension://fixture/${path}` } },
}));
vi.mock('@extension-base/api/substrate/sora', () => ({ createSwap: mocks.quote, prepareSwapExecution: mocks.prepare }));
vi.mock('@/defi/polkaswapExecutionGuard', () => ({
  validatePolkaswapExecution: () => null,
  validateAuthoritativePolkaswapExecution: () => null,
}));
vi.mock('@/sora', async (original) => {
  const actual = await original<typeof import('@/sora')>();
  return {
    ...actual,
    api: {
      account: { pair: { address: 'public-account', meta: {} } },
      formatAddress: (address: string) => address,
      connected: true,
      chainId: '12'.repeat(32),
      answering: (_shown: unknown, operation: () => Promise<unknown>) => operation(),
      swap: { build: mocks.build, submit: mocks.execute },
      fee: mocks.fee,
      calcStaticNetworkFees: vi.fn(async () => undefined),
      NetworkFee: { [actual.Operation.Swap]: '10000000000000000' },
      assets: { getAccountAsset: mocks.asset },
    },
  };
});

const request = { walletAddress: 'public-account', approvedMaxFee: '0.01', amountA: '1', amountB: '2', slippage: 0.5, isExchangeB: false, marketType: 'SMART' } as RequestSwap;
const progress = vi.fn<(stage: SwapProgress) => void>();
const subscriptionService = { createSubscription: vi.fn(() => progress), cancelSubscription: vi.fn() };
function extension(keyring = { currentAccountRevision: 0, walletAuthenticationRevision: 0, walletResetRevision: 0 }) {
  const state = {
    subscriptionService,
    getAccountAddress: () => 'public-account',
    keyringService: {
      getAllAccounts: () => [{ address: 'public-account', meta: { walletSecurityGeneration: CURRENT_WALLET_SECURITY_GENERATION } }],
      tonKeyring: { getAccounts: () => [] },
      get currentAccountRevision() { return keyring.currentAccountRevision; },
      get walletAuthenticationRevision() { return keyring.walletAuthenticationRevision; },
      get walletResetRevision() { return keyring.walletResetRevision; },
      unlockPair: mocks.unlock,
    },
    actionCapabilityService: { isActionEnabled: () => true },
    soraDisclaimerService: { isAccepted: () => true },
    networkService: { networkValues: [{ name: SORA_NETWORK_NAME, active: true }] },
    getSubstrateApiMap: { [SORA_NETWORK_NAME]: { api: { isReady: Promise.resolve(true) } } },
    balanceService: { getAccountBalance: () => [] },
    soraFees: { value: {}, next: vi.fn() },
  };
  return new Extension(state as unknown as State);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.storage.get.mockResolvedValue({});
  mocks.execute.mockReset();
  mocks.fee.mockReset().mockResolvedValue('10000000000000000');
  mocks.asset.mockReset().mockImplementation(async (address) => ({ address, decimals: 18 }));
  mocks.unlock.mockReset().mockReturnValue(true);
  mocks.build.mockReset().mockReturnValue({ method: 'fixture' });
  mocks.quote.mockResolvedValue({ swapOptions: { ...request, assetA: { address: 'public-source', decimals: 18 }, assetB: { address: 'public-destination', decimals: 18 } } });
  mocks.prepare.mockResolvedValue({
    maximumSourceAmount: '1',
    swapOptions: { ...request, assetA: { address: 'public-source', decimals: 18 }, assetB: { address: 'public-destination', decimals: 18 } },
  });
});

describe('SORA swap response boundary', () => {
  it('prices the actual call for review instead of an unrelated static swap', async () => {
    mocks.fee.mockResolvedValueOnce('10000000000000001');
    const quote = await extension().handle('preview', 'pri(accounts.checkSwap)', request);
    expect(quote.networkFee).toBe('0.010000000000000001');
    expect(mocks.fee).toHaveBeenCalledWith(mocks.build.mock.results[0].value, { nonce: -1 });
    expect(mocks.unlock).not.toHaveBeenCalled();
  });

  it.each(['', undefined, '0', '1e-2', '-0.01', '0.0100000000000000001'])('requires an exact positive fee approval (%s)', async (approvedMaxFee) => {
    const result = await extension().handle('swap', 'pri(accounts.makeSwap)', { ...request, approvedMaxFee } as RequestSwap);
    expect(result).toMatchObject({ status: false, errors: [{ message: 'transfer_fee_approval_required' }] });
    expect(mocks.unlock).not.toHaveBeenCalled();
  });

  it('stops a one-unit network fee increase before unlocking', async () => {
    mocks.fee.mockResolvedValueOnce('10000000000000001');
    const result = await extension().handle('swap', 'pri(accounts.makeSwap)', request);
    expect(result).toMatchObject({ status: false, errors: [{ message: 'transfer_fee_changed' }] });
    expect(mocks.unlock).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('submits exactly the call it priced when the fee falls', async () => {
    const call = { method: 'swap' };
    mocks.build.mockReturnValueOnce(call);
    mocks.fee.mockResolvedValueOnce('9999999999999999');
    const result = await extension().handle('swap', 'pri(accounts.makeSwap)', request);
    expect(result.status).toBe(true);
    expect(mocks.fee).toHaveBeenCalledWith(call, { nonce: -1 });
    expect(mocks.execute.mock.calls[0][0]).toBe(call);
  });

  it('refuses a review for another wallet before reading its pending receipt', async () => {
    const result = await extension().handle('swap', 'pri(accounts.makeSwap)', { ...request, walletAddress: 'another' });
    expect(result.status).toBe(false);
    expect(mocks.storage.get).not.toHaveBeenCalled();
    expect(mocks.unlock).not.toHaveBeenCalled();
  });

  it.each(['currentAccountRevision', 'walletAuthenticationRevision', 'walletResetRevision'] as const)(
    'stops before unlocking when %s changes during preparation', async (field) => {
      const keyring = { currentAccountRevision: 1, walletAuthenticationRevision: 1, walletResetRevision: 1 };
      const prepared = await mocks.prepare();
      mocks.prepare.mockImplementationOnce(async () => { keyring[field]++; return prepared; });
      const result = await extension(keyring).handle('swap', 'pri(accounts.makeSwap)', request);
      expect(result.status).toBe(false);
      expect(mocks.unlock).not.toHaveBeenCalled();
      expect(mocks.execute).not.toHaveBeenCalled();
    }
  );

  it.each(['public-source', 'public-destination'])('refuses stale precision for %s at the runtime', async (changed) => {
    mocks.asset.mockImplementation(async (address) => ({ address, decimals: address === changed ? 6 : 18 }));
    const result = await extension().handle('swap', 'pri(accounts.makeSwap)', request);
    expect(result.status).toBe(false);
    expect(mocks.unlock).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('releases the pending slot on a stalled fee lookup without resuming a late send', async () => {
    vi.useFakeTimers();
    try {
      const handler = extension();
      let finish!: (fee: string) => void;
      mocks.fee.mockReturnValueOnce(new Promise<string>((resolve) => { finish = resolve; }));
      const first = handler.handle('stuck', 'pri(accounts.makeSwap)', request);
      await vi.advanceTimersByTimeAsync(30_001);
      expect(await first).toMatchObject({ status: false, errors: [{ message: 'transfer_fee_unavailable' }] });
      finish('10000000000000000');
      await vi.advanceTimersByTimeAsync(1);
      expect(mocks.unlock).not.toHaveBeenCalled();
      expect(mocks.execute).not.toHaveBeenCalled();
      expect(await handler.handle('retry', 'pri(accounts.makeSwap)', request)).toMatchObject({ status: true });
      expect(mocks.execute).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports each check and forwards network stages only to the requesting popup', async () => {
    const port = { onDisconnect: { addListener: vi.fn() } } as unknown as Port;
    mocks.execute.mockImplementationOnce(async (...args) => {
      const notify = args[1];
      notify('queued');
      notify('broadcast');
      notify('inBlock');
      expect(subscriptionService.cancelSubscription).not.toHaveBeenCalled();
    });
    const result = await extension().handle('swap-1', 'pri(accounts.makeSwap)', request, port);
    expect(subscriptionService.createSubscription).toHaveBeenCalledExactlyOnceWith('swap-1', port);
    expect(progress.mock.calls.flat()).toEqual(['quote', 'fee', 'balances', 'signing', 'queued', 'broadcast', 'inBlock']);
    expect(result).toEqual({ status: true, errors: [] });
    expect(subscriptionService.cancelSubscription).toHaveBeenCalledExactlyOnceWith('swap-1', port);
  });

  it('reserves the selected wallet while a swap is active and releases it after settlement', async () => {
    const handler = extension();
    let release!: () => void;
    const result = new Promise<void>((resolve) => { release = resolve; });
    mocks.execute.mockReturnValueOnce(result);
    const first = handler.handle('swap-a', 'pri(accounts.makeSwap)', request);
    await vi.waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    const other = await handler.handle('swap-b', 'pri(accounts.makeSwap)', request);
    release();
    await first;
    expect(other).toMatchObject({ status: false, errors: [{ message: 'sora_swap_in_progress' }] });
    expect(mocks.execute).toHaveBeenCalledOnce();
    expect(mocks.prepare).toHaveBeenCalledOnce();
    mocks.execute.mockResolvedValueOnce(undefined);
    expect(await handler.handle('swap-c', 'pri(accounts.makeSwap)', request)).toMatchObject({ status: true });
    expect(mocks.execute).toHaveBeenCalledTimes(2);
  });

  it('returns a checked hash on finalization and drops malformed diagnostics', async () => {
    const handler = extension();
    mocks.execute.mockResolvedValueOnce('0x' + 'AB'.repeat(32)).mockResolvedValueOnce('private diagnostic');
    expect(await handler.handle('swap-one', 'pri(accounts.makeSwap)', request)).toEqual({
      status: true, transactionHash: 'ab'.repeat(32), errors: [],
    });
    expect(await handler.handle('swap-two', 'pri(accounts.makeSwap)', request)).toEqual({ status: true, errors: [] });
  });

  it('stops reporting on a failed quote before signing', async () => {
    mocks.prepare.mockRejectedValueOnce(new Error('quote changed'));
    const result = await extension().handle('swap-2', 'pri(accounts.makeSwap)', request);
    expect(result.status).toBe(false);
    expect(progress).toHaveBeenCalledExactlyOnceWith('quote');
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(subscriptionService.cancelSubscription).toHaveBeenCalledExactlyOnceWith('swap-2', undefined);
  });

  it.each([`0x${'ab'.repeat(32)}`, undefined])('preserves uncertain submission with hash %s', async (hash) => {
    mocks.execute.mockRejectedValue(new SoraSubmissionUnknownError(hash));
    const result = await extension().handle('public-test', 'pri(accounts.makeSwap)', request);

    expect(result).toEqual({
      status: false,
      outcome: 'unknown',
      ...(hash ? { transactionHash: hash.slice(2) } : {}),
      errors: [{ message: 'sora_broadcast_ambiguous' }],
    });
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(subscriptionService.cancelSubscription).toHaveBeenCalledExactlyOnceWith('public-test', undefined);
  });

  it('distinguishes an executed failure from rejection before submission', async () => {
    mocks.execute.mockRejectedValueOnce(new SoraDispatchError('private runtime details', '0x' + 'ac'.repeat(32)));
    const result = await extension().handle('dispatch-failed', 'pri(accounts.makeSwap)', request);
    expect(result).toMatchObject({
      status: false, transactionHash: 'ac'.repeat(32), errors: [{ message: 'sora_swap_dispatch_failed' }],
    });
    expect(result).not.toHaveProperty('outcome');
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it.each(['unknown', 'succeeded', 'failed', 'rejected'] as const)('recovers %s after a lost popup response in a new worker', async outcome => {
    const hash = 'ab'.repeat(32);
    let saved = {};
    mocks.storage.get.mockImplementation(async () => saved);
    mocks.storage.set.mockImplementation(async data => { saved = structuredClone(data); });
    const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_name: string, write: () => void) => write() } });
    try {
      mocks.execute.mockImplementationOnce(async (...args) => {
        await args[2].remember({
          isConnected: true, genesisHash: { toHex: () => '0x' + '12'.repeat(32) },
          rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => 50 } }) } },
        }, {
          hash: { toHex: () => '0x' + hash }, nonce: { toNumber: () => 1 }, isSigned: true,
          era: { isMortalEra: true, asMortalEra: { period: { toNumber: () => 64 } } },
        });
        if (outcome === 'succeeded') return hash;
        if (outcome === 'failed') throw new SoraDispatchError('failed', hash);
        if (outcome === 'rejected') throw new Error('rejected');
        throw new SoraSubmissionUnknownError(hash);
      });
      // No port remains to receive or acknowledge the reply.
      const result = await extension().handle('swap-1', 'pri(accounts.makeSwap)', request);
      if (outcome === 'rejected') {
        expect(saved).toEqual({ pendingSoraSwaps: {} });
        expect(result).not.toHaveProperty('swapReceiptGenesis');
        return;
      }
      const response = await extension().handle('swap-2', 'pri(accounts.makeSwap)', request);
      expect(response).toMatchObject({ status: false, previousSwap: outcome === 'unknown' ? 'pending' : 'review', outcome: 'unknown', transactionHash: hash });
      if (outcome !== 'unknown') {
        const genesis = '12'.repeat(32);
        expect(result).toMatchObject({ transactionHash: hash, swapReceiptGenesis: genesis });
        const ack = { walletAddress: request.walletAddress, genesis, hash, acknowledge: outcome };
        expect(await extension().handle('done', 'pri(accounts.swapReceiptStatus)', ack)).toBe('cleared');
        expect(saved).toEqual({ pendingSoraSwaps: {} });
      }
      expect(mocks.prepare).toHaveBeenCalledOnce();
      expect(mocks.execute).toHaveBeenCalledOnce();
    } finally {
      if (original) Object.defineProperty(navigator, 'locks', original);
      else Reflect.deleteProperty(navigator, 'locks');
    }
  });

  it('keeps a status request separate from signing and cancels a delayed response on account change', async () => {
    const hash = 'ed'.repeat(32);
    const genesis = '12'.repeat(32);
    const key = JSON.stringify([genesis, request.walletAddress]);
    const status = { walletAddress: request.walletAddress, genesis, hash };
    const context = { currentAccountRevision: 1, walletAuthenticationRevision: 1, walletResetRevision: 1 };
    let release!: (value: unknown) => void;
    mocks.storage.get.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const worker = extension(context);
    const pending = worker.handle('check', 'pri(accounts.swapReceiptStatus)', status);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const concurrent = await worker.handle('swap', 'pri(accounts.makeSwap)', request);
    expect(concurrent).toMatchObject({ status: false, errors: [{ message: 'sora_swap_in_progress' }] });
    context.currentAccountRevision++;
    release({ pendingSoraSwaps: { [key]: { hash, nonce: 2, expiresAt: 77 } } });
    expect(await pending).toBe('unavailable');
    expect(mocks.storage.set).not.toHaveBeenCalled();
    expect(mocks.quote).not.toHaveBeenCalled();
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.unlock).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('checks a saved receipt without a quote, password, signing or submission and requires an exact acknowledgment', async () => {
    const hash = 'ed'.repeat(32);
    const genesis = '12'.repeat(32);
    const status = { walletAddress: request.walletAddress, genesis, hash };
    const key = JSON.stringify([genesis, request.walletAddress]);
    let saved: unknown = { pendingSoraSwaps: { [key]: { hash, nonce: 4, expiresAt: 55, status: 'failed', block: 36 } } };
    mocks.storage.get.mockImplementation(async () => structuredClone(saved));
    mocks.storage.set.mockImplementation(async data => { saved = structuredClone(data); });
    const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_name: string, write: () => void) => write() } });
    try {
      const worker = extension();
      const call = 'pri(accounts.swapReceiptStatus)';
      for (const change of [{ hash: 'ff'.repeat(32) }, { genesis: 'ff'.repeat(32) }, { walletAddress: 'other' }]) {
        expect(await worker.handle('read', call, { ...status, ...change })).toBe('changed');
      }
      expect(await worker.handle('stale', call, { ...status, acknowledge: 'review' })).toBe('changed');
      expect(await worker.handle('swap', 'pri(accounts.makeSwap)', request)).toMatchObject({
        status: false, previousSwap: 'review', transactionHash: hash,
      });
      expect(mocks.storage.set).not.toHaveBeenCalled();
      expect(await worker.handle('done', call, { ...status, acknowledge: 'failed' })).toBe('cleared');
      expect(await worker.handle('again', call, { ...status, acknowledge: 'failed' })).toBe('changed');
      expect(mocks.storage.set).toHaveBeenCalledOnce();
      expect(mocks.quote).not.toHaveBeenCalled();
      expect(mocks.prepare).not.toHaveBeenCalled();
      expect(mocks.unlock).not.toHaveBeenCalled();
      expect(mocks.execute).not.toHaveBeenCalled();
    } finally {
      if (original) Object.defineProperty(navigator, 'locks', original);
      else Reflect.deleteProperty(navigator, 'locks');
    }
  });

  it('stops before quoting when the journal cannot be loaded', async () => {
    mocks.storage.get.mockRejectedValueOnce(new Error('private'));
    const result = await extension().handle('swap-3', 'pri(accounts.makeSwap)', request);
    expect(result).toEqual({ status: false, errors: [{ message: 'sora_swap_recovery_unavailable' }] });
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('retains ordinary failure for a submission rejection', async () => {
    mocks.execute.mockRejectedValue(new Error('SORA transaction failed'));
    const result = await extension().handle('public-test', 'pri(accounts.makeSwap)', request);
    expect(result).toMatchObject({ status: false });
    expect(result).not.toHaveProperty('outcome');
  });
});
