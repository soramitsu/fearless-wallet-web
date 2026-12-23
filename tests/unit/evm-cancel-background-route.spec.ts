import { afterEach, describe, expect, it, vi } from 'vitest';
import Extension from '@extension-base/background/handlers/Extension';
import { EvmPreviousSendError } from '@extension-base/api/evm/inDoubtSends';
import type State from '@extension-base/background/handlers/State';
import type { UntilShown } from '@extension-base/utils/onceShown';
import { CURRENT_WALLET_SECURITY_GENERATION } from '@/util/walletSecurity';

const cancel = vi.hoisted(() => ({
  cancelEvmInDoubtSend: vi.fn(async (_params: Record<string, unknown>) => ({ accepted: true, transactionHash: '0x' + 'cd'.repeat(32) })),
  quoteEvmCancel: vi.fn(async (_params: Record<string, unknown>) => 69_300_000_000_000n),
}));
vi.mock('@/consts/global', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/consts/global')>(), IS_EXTENSION: true, IS_EXTENSION_SMOKE: false,
}));
vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: async () => ({}), set: async () => undefined } }));
vi.mock('@extension-base/background/handlers', () => ({ state: {} }));
vi.mock('@extension-base/api/evm/transfer', async (importOriginal) => ({
  ...await importOriginal<typeof import('@extension-base/api/evm/transfer')>(), ...cancel,
}));
vi.mock('@/sora', () => ({}));
vi.mock('@extension-base/api/bitcoin/transfer', () => ({ isBitcoinTransferNetwork: () => false, BitcoinTransactionStatusUnknownError: class extends Error {} }));
vi.mock('@extension-base/api/iroha/transfer', () => ({ isIrohaTransferNetwork: () => false, IrohaTransactionStatusUnknownError: class extends Error {} }));
vi.mock('@extension-base/api/iroha/productionTransferCodec', () => ({}));
vi.mock('@extension-base/api/solana/transfer', () => ({ isSolanaTransferNetwork: () => false, SolanaTransactionStatusUnknownError: class extends Error {} }));
vi.mock('@extension-base/api/substrate/transfer', () => ({}));
vi.mock('@extension-base/api/substrate/shared/sendsInDoubt', () => ({}));
vi.mock('@extension-base/api/substrate/sora', () => ({}));
vi.mock('@extension-base/api/substrate/crossChain', () => ({}));
vi.mock('@extension-base/api/substrate/typeRegistry', () => ({}));
vi.mock('@extension-base/api/ton/transfer', () => ({}));
vi.mock('@extension-base/services/wallet-connect-service/utils', () => ({}));
vi.mock('@extension-base/services/wallet-connect-service/consts', () => ({}));
vi.mock('@extension-base/services/request-service/handlers/solanaSigning', () => ({}));
vi.mock('@extension-base/services/polkamarkt-service', () => ({}));
vi.mock('@extension-base/background/helpers', () => ({}));
vi.mock('@extension-base/background/handlers/utils', () => ({ isNativeEVMNetwork: (network: string) => network === 'ethereum' }));
vi.mock('@/helpers', () => ({ isTonNetwork: () => false }));
vi.mock('@/consts/currencies', () => ({}));
vi.mock('@/consts/networks', () => ({ ALL_NETWORKS: 'all' }));
vi.mock('@/cross-chain/requestValidation', () => ({}));
vi.mock('@/defi/polkaswapExecutionGuard', () => ({}));
vi.mock('@extension-base/const', () => ({}));
vi.mock('@extension-base/background/handlers/ExtensionBase', () => ({
  default: class { constructor(protected state: State) {} },
}));

const owner = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const api = { node: 'ethereum' };

afterEach(() => {
  cancel.cancelEvmInDoubtSend.mockClear();
  cancel.quoteEvmCancel.mockClear();
});

function extensionWith(network: { chainId?: string } = { chainId: '1' }) {
  const keyringService = {
    isResetting: false, keyringIsLocked: false, walletResetRevision: 0, walletAuthenticationRevision: 0,
    unlockPair: vi.fn(() => true),
    accountExportPrivateKey: vi.fn(() => ({ privateKey: '0x' + '11'.repeat(32) })),
    getAllAccounts: () => [{ address: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY', meta: { ethereumAddress: owner, walletSecurityGeneration: CURRENT_WALLET_SECURITY_GENERATION } }],
    tonKeyring: { getAccounts: () => [] },
  };
  const state = {
    keyringService,
    networkService: { networkMap: { ethereum: network, polkadot: { chainId: '1' } } },
    getEvmApi: vi.fn((key: string) => (key === 'ethereum' ? { api } : undefined)),
  };
  const extension = new Extension(state as unknown as State);
  const handle = (type: 'pri(accounts.checkEvmCancel)' | 'pri(accounts.makeEvmCancel)', request: Record<string, unknown>) =>
    extension.handle('id', type, request as never) as Promise<Record<string, unknown>>;

  return { extension, handle, keyringService, network };
}

describe('the background request that cancels an earlier EVM send', () => {
  it('passes on only the account, the network and its chain: never a hash or a call from the page', async () => {
    const { handle, keyringService } = extensionWith();
    const request = {
      address: owner.toLowerCase(), networkKey: 'ethereum', approvedMaxFee: '0.0000693',
      transactionHash: '0x' + 'ab'.repeat(32), to: '0x' + '22'.repeat(20), data: '0xa9059cbb', nonce: 3, chainId: '5',
    };

    expect(await handle('pri(accounts.checkEvmCancel)', request)).toEqual({ fee: '0.0000693', errors: [] });
    expect(cancel.quoteEvmCancel).toHaveBeenCalledExactlyOnceWith({ owner, networkKey: 'ethereum', chainId: 1n, api, report: expect.any(Function) });

    expect(await handle('pri(accounts.makeEvmCancel)', request)).toEqual({ status: true, transactionHash: '0x' + 'cd'.repeat(32) });
    const [params] = cancel.cancelEvmInDoubtSend.mock.calls[0];

    expect(Object.keys(params).sort()).toEqual(['acquireKey', 'api', 'approvedMaxFee', 'chainId', 'finalGuard', 'networkKey', 'owner', 'report']);
    expect(params).toMatchObject({ owner, networkKey: 'ethereum', chainId: 1n, api, approvedMaxFee: '0.0000693' });
    // The key opens only for that account, and only when the cancel asks for it.
    expect(keyringService.unlockPair).not.toHaveBeenCalled();
    (params.acquireKey as () => string)();
    expect(keyringService.unlockPair).toHaveBeenCalledExactlyOnceWith(owner);
    expect(keyringService.accountExportPrivateKey).toHaveBeenCalledExactlyOnceWith({ address: owner });
  });

  it('gives the page the hash of an earlier send whose outcome the network cannot say', async () => {
    const { handle } = extensionWith();
    const hash = '0x' + 'ab'.repeat(32);
    const unverified = {
      outcome: 'unknown', transactionHash: hash, errors: [{ code: 'transferError', message: 'evm_previous_send_unverified' }],
    };
    const stop = async () => { throw new EvmPreviousSendError('evm_previous_send_unverified', hash, false); };

    cancel.quoteEvmCancel.mockImplementationOnce(stop as never);
    cancel.cancelEvmInDoubtSend.mockImplementationOnce(stop as never);
    const request = { address: owner, networkKey: 'ethereum' };

    expect(await handle('pri(accounts.checkEvmCancel)', request)).toStrictEqual(unverified);
    expect(await handle('pri(accounts.makeEvmCancel)', { ...request, approvedMaxFee: '1' })).toStrictEqual({ status: false, ...unverified });
  });

  it.each([
    ['a network without an EVM node', { address: owner, networkKey: 'polkadot' }],
    ['an address that is not an EVM address', { address: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY', networkKey: 'ethereum' }],
    ['no address', { networkKey: 'ethereum' }],
    ['an unknown network', { address: owner, networkKey: 'ethereum goerli' }],
    ['an account of no wallet here', { address: '0x' + '33'.repeat(20), networkKey: 'ethereum' }],
  ])('refuses %s, and signs nothing', async (name, request) => {
    const { handle } = extensionWith();
    const message = name === 'an account of no wallet here' ? 'transfer_failed' : 'evm_no_previous_send';
    const refused = { status: false, errors: [{ code: 'transferError', message }] };

    expect(await handle('pri(accounts.makeEvmCancel)', { ...request, approvedMaxFee: '1' })).toEqual(refused);
    expect(await handle('pri(accounts.checkEvmCancel)', request)).toEqual({ errors: refused.errors });
    expect(cancel.cancelEvmInDoubtSend).not.toHaveBeenCalled();
    expect(cancel.quoteEvmCancel).not.toHaveBeenCalled();
  });

  it.each([
    ['pri(accounts.checkEvmCancel)', cancel.quoteEvmCancel],
    ['pri(accounts.makeEvmCancel)', cancel.cancelEvmInDoubtSend],
  ] as const)('tells %s once the page that asked shows the outcome', async (type, step) => {
    const { extension } = extensionWith();
    const shown = vi.fn();
    const listeners = new Set<() => void>();
    const port = { onDisconnect: {
      addListener: (listener: () => void) => listeners.add(listener), removeListener: (listener: () => void) => listeners.delete(listener),
    } };
    const stop = async ({ report }: Record<string, unknown>) => {
      void (report as () => UntilShown)().onScreen.then(shown);
      throw new EvmPreviousSendError('evm_previous_send_confirmed', '0x' + 'ab'.repeat(32), false);
    };
    const ask = (id: string) => {
      step.mockImplementationOnce(stop as never);

      return extension.handle(id, type, { address: owner, networkKey: 'ethereum', approvedMaxFee: '1' } as never, port as never);
    };

    await ask('first');
    expect(shown).not.toHaveBeenCalled();
    await extension.handle('ack', 'pri(accounts.outcomeShown)', 'first', port as never);
    expect(shown).toHaveBeenCalledOnce();
    expect(listeners.size).toBe(0);

    await ask('second');
    listeners.forEach((close) => close());
    await extension.handle('ack', 'pri(accounts.outcomeShown)', 'second', port as never);
    expect(shown).toHaveBeenCalledOnce();
  });

  it.each([undefined, '', '0x', '-1', 'one'])('refuses a network whose chain ID is %j', async (chainId) => {
    const { handle } = extensionWith({ chainId });

    expect(await handle('pri(accounts.makeEvmCancel)', { address: owner, networkKey: 'ethereum', approvedMaxFee: '1' }))
      .toMatchObject({ status: false, errors: [{ message: 'evm_no_previous_send' }] });
    expect(cancel.cancelEvmInDoubtSend).not.toHaveBeenCalled();
  });

  it('stops before the key when the network changes its chain during the cancel', async () => {
    const { handle, keyringService, network } = extensionWith();

    cancel.cancelEvmInDoubtSend.mockImplementationOnce(async (params) => {
      (params.finalGuard as () => void)();
      network.chainId = '5';
      (params.acquireKey as () => string)();
      throw new Error('unexpected');
    });
    expect(await handle('pri(accounts.makeEvmCancel)', { address: owner, networkKey: 'ethereum', approvedMaxFee: '1' }))
      .toEqual({ status: false, errors: [{ code: 'transferError', message: 'transfer_failed' }] });
    expect(keyringService.accountExportPrivateKey).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown broadcast', async () => ({ accepted: false, transactionHash: '0x' + 'cd'.repeat(32) }), {
      status: false, outcome: 'unknown', transactionHash: '0x' + 'cd'.repeat(32),
      errors: [{ code: 'transferError', message: 'evm_broadcast_ambiguous' }],
    }],
    ['an included cancel', async () => { throw new EvmPreviousSendError('evm_previous_send_cancelled', '0x' + 'cd'.repeat(32), false); }, {
      status: false, transactionHash: '0x' + 'cd'.repeat(32), errors: [{ code: 'transferError', message: 'evm_previous_send_cancelled' }],
    }],
    ['an included earlier send', async () => { throw new EvmPreviousSendError('evm_previous_send_confirmed', '0x' + 'ee'.repeat(32), false); }, {
      status: false, transactionHash: '0x' + 'ee'.repeat(32), errors: [{ code: 'transferError', message: 'evm_previous_send_confirmed' }],
    }],
    ['a record that cannot be resolved', async () => { throw new EvmPreviousSendError('evm_previous_send_pending', '0x' + 'ee'.repeat(32), false); }, {
      status: false, errors: [{ code: 'transferError', message: 'evm_previous_send_pending' }],
    }],
    ['no record', async () => { throw new Error('evm_no_previous_send'); }, {
      status: false, errors: [{ code: 'transferError', message: 'evm_no_previous_send' }],
    }],
    ['a fee above the approval', async () => { throw new Error('transfer_fee_changed'); }, {
      status: false, errors: [{ code: 'transferError', message: 'transfer_fee_changed' }],
    }],
    ['a node diagnostic', async () => { throw new Error(`insufficient funds for ${owner}`); }, {
      status: false, errors: [{ code: 'transferError', message: 'transfer_failed' }],
    }],
  ])('reports %s with public codes only', async (_name, outcome, response) => {
    const { handle } = extensionWith();

    cancel.cancelEvmInDoubtSend.mockImplementationOnce(outcome as never);
    expect(await handle('pri(accounts.makeEvmCancel)', { address: owner, networkKey: 'ethereum', approvedMaxFee: '1' }))
      .toStrictEqual(response);
  });
});
