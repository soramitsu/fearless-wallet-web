import { afterEach, describe, expect, it, vi } from 'vitest';
import Extension from '@extension-base/background/handlers/Extension';
import { TonTransactionStatusUnknownError } from '@extension-base/api/ton/pendingSends';
import type { ReportTransfer } from '@extension-base/api/previousSend';
import type State from '@extension-base/background/handlers/State';
import type { UntilShown } from '@extension-base/utils/onceShown';
import type { BasicTxResponse, RequestTypes } from '@extension-base/background/types/types';
import { getTransactionFailurePresentation, getTransactionOutcome } from '@/helpers/transactionFailure';

vi.mock('@/consts/global', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/consts/global')>(), IS_EXTENSION: true, IS_EXTENSION_SMOKE: false,
}));
vi.mock('@/sora', () => ({}));
vi.mock('@extension-base/api/evm/transfer', () => ({}));
vi.mock('@extension-base/api/bitcoin/transfer', () => ({ isBitcoinTransferNetwork: () => false, BitcoinTransactionStatusUnknownError: class extends Error {} }));
vi.mock('@extension-base/api/iroha/transfer', () => ({ isIrohaTransferNetwork: () => false, IrohaTransactionStatusUnknownError: class extends Error {} }));
vi.mock('@extension-base/api/iroha/productionTransferCodec', () => ({}));
vi.mock('@extension-base/api/solana/transfer', () => ({ isSolanaTransferNetwork: () => false, SolanaTransactionStatusUnknownError: class extends Error {} }));
vi.mock('@extension-base/api/substrate/transfer', () => ({}));
vi.mock('@extension-base/api/substrate/sora', () => ({}));
vi.mock('@extension-base/api/substrate/crossChain', () => ({}));
vi.mock('@extension-base/api/substrate/typeRegistry', () => ({}));
const ton = vi.hoisted(() => ({
  failure: (): unknown => new Error('rpc broadcast failed'),
  report: undefined as ((callback: ReportTransfer) => void) | undefined,
}));
vi.mock('@extension-base/api/ton/transfer', () => ({
  requireTonTransferPlan: () => ({ fee: '0.02' }),
  makeTonTransfer: async ({ callback }: { callback: ReportTransfer }) => {
    if (!ton.report) throw ton.failure();
    ton.report(callback);
  },
}));
vi.mock('@extension-base/services/wallet-connect-service/utils', () => ({ getEip155MessageAddress: () => 'old-evm' }));
vi.mock('@extension-base/services/wallet-connect-service/consts', () => ({}));
vi.mock('@extension-base/services/request-service/handlers/solanaSigning', () => ({}));
vi.mock('@extension-base/services/polkamarkt-service', () => ({}));
vi.mock('@extension-base/background/helpers/balance', () => ({ getBalanceItem: () => ({}), isNativeEVMNetwork: () => false }));
vi.mock('@extension-base/background/helpers', () => ({}));
vi.mock('@extension-base/background/handlers/utils', () => ({ getBalanceItem: () => ({}), isNativeEVMNetwork: () => false }));
vi.mock('@/helpers', () => ({ isTonNetwork: () => true, isNativeEVMNetwork: () => false }));
vi.mock('@/consts/currencies', () => ({}));
vi.mock('@/consts/networks', () => ({ ALL_NETWORKS: 'all' }));
vi.mock('@/cross-chain/requestValidation', () => ({}));
vi.mock('@/defi/polkaswapExecutionGuard', () => ({}));
vi.mock('@extension-base/const', () => ({}));
vi.mock('@extension-base/background/handlers/ExtensionBase', () => ({
  default: class { constructor(protected state: State) {} },
}));

afterEach(() => {
  ton.report = undefined;
  vi.clearAllTimers();
  vi.useRealTimers();
});

function send() {
  const callback = vi.fn();
  const extension = new Extension({
    keyringService: { unlockPair: vi.fn(), getSubstrateAddress: () => 'from' },
    subscriptionService: { createSubscription: () => callback },
    networkService: { networkMap: { ton: {} } },
    balanceService: { getTokenBalance: () => ({ symbol: 'TON', balances: [] }) },
  } as unknown as State);
  const handler = extension as unknown as {
    makeTransfer(id: string, request: RequestTypes['pri(accounts.makeTransfer)']): Promise<BasicTxResponse>;
  };
  const result = handler.makeTransfer('id', {
    networkKey: 'ton', from: 'from', to: 'to', assetId: 'TON', amount: '1', approvedMaxFee: '0.02',
  } as RequestTypes['pri(accounts.makeTransfer)']);

  return { callback, result };
}

describe('transfer failure response', () => {
  it.each([
    ['ton_broadcast_ambiguous', 'assets.tonBroadcastUnconfirmed'],
    ['ton_previous_send_processed', 'assets.tonPreviousSendProcessed'],
    ['ton_previous_send_unverified', 'assets.evmPreviousSendUnverified'],
  ] as const)('reports %s as an unknown outcome with the message hash', async (code, key) => {
    const hash = 'ab'.repeat(32);
    ton.failure = () => new TonTransactionStatusUnknownError(hash, code);
    vi.useFakeTimers();
    const { callback, result } = send();
    const response = await result;
    expect(response).toEqual({
      status: false, outcome: 'unknown', transactionHash: hash, errors: [{ code: expect.any(String), message: code }],
    });
    expect(callback).toHaveBeenCalledExactlyOnceWith(response);
    // The result screen shows the hash, as a send that may still go through, with the TON message for it.
    expect(getTransactionOutcome(response)).toBe('unconfirmed');
    expect(getTransactionFailurePresentation(response)).toEqual({ key });
  });

  it('reports a refused TON send while an earlier one is in doubt as a plain failure', async () => {
    ton.failure = () => new Error('ton_previous_send_pending');
    vi.useFakeTimers();
    const response = await send().result;
    expect(response).toMatchObject({ status: false, errors: [{ message: 'ton_previous_send_pending' }] });
    expect(response).not.toHaveProperty('outcome');
    expect(getTransactionOutcome(response)).toBe('failed');
    expect(getTransactionFailurePresentation(response)).toEqual({ key: 'assets.tonPreviousSendPending' });
  });

  it('returns the TON broadcast failure instead of replacing it with success', async () => {
    ton.failure = () => new Error('rpc broadcast failed');
    const callback = vi.fn();
    const extension = new Extension({
      keyringService: { unlockPair: vi.fn(), getSubstrateAddress: () => 'from' },
      subscriptionService: { createSubscription: () => callback },
      networkService: { networkMap: { ton: {} } },
      balanceService: { getTokenBalance: () => ({ symbol: 'TON', balances: [] }) },
    } as unknown as State);
    vi.useFakeTimers();
    // Invoke the same dispatch method used by pri(accounts.makeTransfer).
    const send = extension as unknown as {
      makeTransfer(id: string, request: RequestTypes['pri(accounts.makeTransfer)']): Promise<BasicTxResponse>;
    };
    const result = await send.makeTransfer('id', {
      networkKey: 'ton', from: 'from', to: 'to', assetId: 'TON', amount: '1', approvedMaxFee: '0.02',
    } as RequestTypes['pri(accounts.makeTransfer)']);
    expect(result).toMatchObject({ status: false, errors: [{ message: 'rpc broadcast failed' }] });
    expect(callback).toHaveBeenCalledExactlyOnceWith(result);
    expect(vi.getTimerCount()).toBe(1);
  });

  it.each([['open', true], ['closed before the result', false]] as const)(
    'tells the network adapter once the page shows the result, with the page %s', async (_case, open) => {
      const notify = vi.fn();
      const listeners = new Set<() => void>();
      const onDisconnect = {
        addListener: (listener: () => void) => listeners.add(listener),
        removeListener: (listener: () => void) => listeners.delete(listener),
      };
      const extension = Object.assign(new Extension({
        keyringService: { unlockPair: vi.fn(), getSubstrateAddress: () => 'from' },
        subscriptionService: { createSubscription: () => notify },
        networkService: { networkMap: { ton: {} } },
        balanceService: { getTokenBalance: () => ({ symbol: 'TON', balances: [] }) },
      } as unknown as State), { cancelSubscription: vi.fn(() => true) }) as unknown as {
        makeTransfer(id: string, request: unknown, port: unknown): Promise<BasicTxResponse>;
        outcomeShown(id: string, port: unknown): boolean;
      };
      const shown = vi.fn();
      const port = { onDisconnect };

      ton.report = (callback) => {
        if (!open) listeners.forEach((disconnect) => disconnect());
        void (callback({ status: true }) as UntilShown).onScreen.then(shown);
      };
      vi.useFakeTimers();
      await expect(extension.makeTransfer('id', {
        networkKey: 'ton', from: 'from', to: 'to', assetId: 'TON', amount: '1', approvedMaxFee: '0.02',
      }, port)).resolves.toEqual({ status: true });
      expect(shown).not.toHaveBeenCalled();
      expect(extension.outcomeShown('id', port)).toBe(open);
      await Promise.resolve();
      expect(shown).toHaveBeenCalledTimes(open ? 1 : 0);
      expect(notify).toHaveBeenCalledTimes(open ? 1 : 0);
    });
});
