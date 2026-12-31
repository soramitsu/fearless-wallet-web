import { describe, expect, it, vi } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import Extension from '@extension-base/background/handlers/Extension';
import type State from '@extension-base/background/handlers/State';
import type { AccountAuthType, AuthType, RequestTypes } from '@extension-base/background/types/types';

vi.mock('@/consts/global', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/consts/global')>(), IS_EXTENSION: true, IS_EXTENSION_SMOKE: false,
}));
vi.mock('@/sora', () => ({ api: { answering: (_shown: unknown, operation: () => Promise<unknown>) => operation() } }));
vi.mock('@extension-base/api/evm/transfer', () => ({}));
vi.mock('@extension-base/api/bitcoin/transfer', () => ({}));
vi.mock('@extension-base/api/iroha/transfer', () => ({}));
vi.mock('@extension-base/api/iroha/productionTransferCodec', () => ({}));
vi.mock('@extension-base/api/solana/transfer', () => ({}));
vi.mock('@extension-base/api/substrate/transfer', () => ({}));
vi.mock('@extension-base/api/substrate/sora', () => ({}));
vi.mock('@extension-base/api/substrate/crossChain', () => ({}));
vi.mock('@extension-base/api/substrate/typeRegistry', () => ({}));
vi.mock('@extension-base/api/ton/transfer', () => ({}));
vi.mock('@extension-base/services/wallet-connect-service/utils', () => ({ getEip155MessageAddress: () => 'old-evm' }));
vi.mock('@extension-base/services/wallet-connect-service/consts', () => ({}));
vi.mock('@extension-base/services/request-service/handlers/solanaSigning', () => ({}));
vi.mock('@extension-base/services/polkamarkt-service', () => ({}));
vi.mock('@extension-base/background/helpers/balance', () => ({}));
vi.mock('@extension-base/background/helpers', () => ({}));
vi.mock('@extension-base/background/handlers/utils', () => ({}));
vi.mock('@/helpers', () => ({}));
vi.mock('@/consts/currencies', () => ({}));
vi.mock('@/consts/networks', () => ({ ALL_NETWORKS: 'all' }));
vi.mock('@/cross-chain/requestValidation', () => ({}));
vi.mock('@/defi/polkaswapExecutionGuard', () => ({}));
vi.mock('@extension-base/const', () => ({}));
vi.mock('@extension-base/background/handlers/ExtensionBase', () => ({
  default: class { constructor(protected state: State) {} },
}));

function setup() {
  const old = { address: 'old-root', meta: { ethereumAddress: 'old-evm', solanaAddress: 'old-solana' } };
  const fresh = { address: 'fresh-root', meta: { walletSecurityGeneration: 1 } };
  const imported = { address: 'imported-root', meta: { walletSecurityGeneration: 0 } };
  const unlockPair = vi.fn();
  const makeStaking = vi.fn().mockResolvedValue({ status: true });
  const sign = vi.fn();
  const resolve = vi.fn().mockResolvedValue(undefined);
  const authRequest = {
    request: { accountAuthType: 'substrate' as AccountAuthType | undefined }, accountAuthType: 'substrate' as AccountAuthType,
    url: 'https://polkaswap.io/#/migration', resolve,
  };
  const ton = { address: 'ton-root', meta: { walletSecurityGeneration: 1 } };
  const getAuthRequest = vi.fn(() => authRequest);
  const updateAuthorizedAccounts = vi.fn().mockResolvedValue(undefined);
  const queued = { account: { address: old.address, publicKey: 'old-solana' }, method: 'personal_sign', data: [], request: { sign } };
  const state = {
    getAccountAddress: () => old.address,
    keyringService: { getAllAccounts: () => [old, fresh, imported], tonKeyring: { getAccounts: () => [ton] }, unlockPair },
    requestService: { getSignRequest: () => queued, getAuthRequest, updateAuthorizedAccounts },
    stakingService: { makeStaking },
  } as unknown as State;
  return { extension: new Extension(state), state, old, fresh, imported, ton, unlockPair, makeStaking, sign, authRequest, resolve, getAuthRequest, updateAuthorizedAccounts };
}

describe('background recovery-only enforcement', () => {
  it.each([
    ['pri(accounts.makeSwap)', {}],
    ['pri(accounts.makeCrossChain)', { from: 'old-root' }],
    ['pri(staking.makeStaking)', { params: { from: 'old-root' }, type: 'bond' }],
    ['pri(pools.makePool)', {}],
    ['pri(pools.demeter.mutate)', {}],
    ['pri(defi.polkamarkt.mutate)', {}],
    ['pri(walletConnect.request.approve)', { address: 'old-root' }],
    ['pri(walletConnect.session.approve)', { accounts: ['old-evm'] }],
  ] as const)('rejects %s before accessing signing or network services', async (type, request) => {
    const { extension, unlockPair, sign } = setup();
    await expect(extension.handle('test', type, request as never)).rejects.toThrow('recovery-only');
    expect(unlockPair).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
  });

  it('connects existing and imported Substrate wallets without unlocking or changing their security metadata', async () => {
    const { extension, old, imported, resolve, unlockPair, sign } = setup();
    const before = JSON.stringify([old, imported]);
    const authorizedAccounts = [old.address, imported.address];
    await expect(extension.authorizeApprove({ id: 'polkaswap', authorizedAccounts })).resolves.toBe(true);
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ authorizedAccounts });
    expect(JSON.stringify([old, imported])).toBe(before);
    expect(unlockPair).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
  });

  it('allows Manage dapps to add existing and imported Substrate wallets', async () => {
    const { extension, old, imported, updateAuthorizedAccounts } = setup();
    const authorizedAccounts = [old.address, imported.address];
    await extension.authorizeUpdate({ url: 'https://polkaswap.io', authType: 'substrate', authorizedAccounts });
    expect(updateAuthorizedAccounts).toHaveBeenCalledExactlyOnceWith([
      ['https://polkaswap.io', authorizedAccounts, 'substrate'],
    ]);
  });

  it('shows existing and imported wallets to no site but Polkaswap, whatever the page calls itself', async () => {
    const { extension, authRequest, old, fresh, imported, resolve, updateAuthorizedAccounts } = setup();
    for (const url of ['https://polkaswap.io.phish.example/#/migration', 'http://polkaswap.io', 'https://dapp.example']) {
      authRequest.url = url;
      for (const address of [old.address, imported.address]) {
        await expect(extension.authorizeApprove({ id: 'phish', authorizedAccounts: [fresh.address, address] })).rejects.toThrow('recovery-only');
        await expect(extension.authorizeUpdate({ url, authType: 'substrate', authorizedAccounts: [address] })).rejects.toThrow('recovery-only');
      }
    }
    expect(resolve).not.toHaveBeenCalled();
    expect(updateAuthorizedAccounts).not.toHaveBeenCalled();
    authRequest.url = 'https://dapp.example';
    await expect(extension.authorizeApprove({ id: 'other-site', authorizedAccounts: [fresh.address] })).resolves.toBe(true);
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ authorizedAccounts: [fresh.address] });
  });

  it('lets Manage dapps keep granting a TON account Substrate access, as before', async () => {
    const { extension, fresh, ton, updateAuthorizedAccounts } = setup();
    await extension.authorizeUpdate({ url: 'https://dapp.example', authType: 'substrate', authorizedAccounts: [fresh.address, ton.address] });
    expect(updateAuthorizedAccounts).toHaveBeenCalledExactlyOnceWith([
      ['https://dapp.example', [fresh.address, ton.address], 'substrate'],
    ]);
  });

  it.each(['', 'deleted-or-unknown'])('rejects an unavailable account %s before approving or updating a connection', async (address) => {
    const { extension, resolve, updateAuthorizedAccounts } = setup();
    await expect(extension.authorizeApprove({ id: 'polkaswap', authorizedAccounts: [address] })).rejects.toThrow('not available');
    await expect(extension.authorizeUpdate({ url: 'https://polkaswap.io', authType: 'substrate', authorizedAccounts: [address] })).rejects.toThrow('not available');
    expect(resolve).not.toHaveBeenCalled();
    expect(updateAuthorizedAccounts).not.toHaveBeenCalled();
  });

  it('uses the requested Substrate protocol even when a previous grant covers both protocols', async () => {
    const { extension, authRequest, old, resolve } = setup();
    authRequest.accountAuthType = 'both';
    authRequest.request.accountAuthType = undefined;
    await extension.authorizeApprove({ id: 'polkaswap', authorizedAccounts: [old.address] });
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ authorizedAccounts: [old.address] });
  });

  it.each(['evm', 'solana', 'iroha'] as AuthType[])('retains the existing %s connection policy', async (authType) => {
    const { extension, authRequest, old, resolve, updateAuthorizedAccounts } = setup();
    authRequest.request.accountAuthType = authType;
    authRequest.accountAuthType = 'all';
    await expect(extension.authorizeApprove({ id: 'other-protocol', authorizedAccounts: [old.address] })).rejects.toThrow('recovery-only');
    await expect(extension.authorizeUpdate({ url: 'https://dapp.example', authType, authorizedAccounts: [old.address] })).rejects.toThrow('recovery-only');
    expect(resolve).not.toHaveBeenCalled();
    expect(updateAuthorizedAccounts).not.toHaveBeenCalled();
  });

  it('still requires an existing authorization request', async () => {
    const { extension, getAuthRequest, old, resolve } = setup();
    getAuthRequest.mockReturnValue(undefined as never);
    await expect(extension.authorizeApprove({ id: 'missing', authorizedAccounts: [old.address] })).rejects.toThrow('Unable to find request');
    expect(resolve).not.toHaveBeenCalled();
  });

  it('rejects direct EVM and Solana dApp approvals for old roots', async () => {
    const { extension } = setup();
    await expect(extension.signEvmApprove({ id: 'test' })).rejects.toThrow('recovery-only');
    await expect(extension.signSolanaApprove({ id: 'test' })).rejects.toThrow('recovery-only');
  });

  it('permits normal signing from a fresh root without upgrading other accounts', async () => {
    const { extension, state, fresh, unlockPair, makeStaking } = setup();
    state.getAccountAddress = () => fresh.address;
    const request = { type: 'bond', params: { from: fresh.address } } as RequestTypes['pri(staking.makeStaking)'];
    await expect(extension.makeStaking(request)).resolves.toEqual({ status: true });
    expect(unlockPair).toHaveBeenCalledExactlyOnceWith(fresh.address);
    expect(makeStaking).toHaveBeenCalledExactlyOnceWith(request);
  });

  it('cannot use a fresh request address to authorize staking by a selected old wallet', async () => {
    const { extension, fresh, unlockPair, makeStaking } = setup();
    const request = { type: 'bondExtra', params: { from: fresh.address } } as RequestTypes['pri(staking.makeStaking)'];
    await expect(extension.makeStaking(request)).rejects.toThrow('recovery-only');
    expect(unlockPair).not.toHaveBeenCalled();
    expect(makeStaking).not.toHaveBeenCalled();
  });

  it('checks the resolved EVM signer before approving WalletConnect with a fresh parent', async () => {
    const { extension, state, fresh } = setup();
    const accountExportPrivateKey = vi.fn();
    Object.assign(state.keyringService, {
      getSubstrateAddress: () => fresh.address,
      getEthereumAddress: () => 'old-evm',
      accountExportPrivateKey,
    });
    await expect(extension.wcRequestApprove({ address: fresh.address, approvalId: 'test' })).rejects.toThrow('recovery-only');
    expect(accountExportPrivateKey).not.toHaveBeenCalled();
  });

  it('keeps explicit transfer and NFT transfer dispatch available for recovery', async () => {
    const { extension, state } = setup();
    const transfer = vi.fn().mockResolvedValue({ status: true });
    Object.assign(extension, { makeTransfer: transfer });
    Object.assign(state, { nftService: { sendNft: transfer } });
    await extension.handle('transfer', 'pri(accounts.makeTransfer)', { from: 'old-root' } as RequestTypes['pri(accounts.makeTransfer)']);
    await extension.handle('nft', 'pri(nft.send)', {} as RequestTypes['pri(nft.send)']);
    expect(transfer).toHaveBeenCalledTimes(2);
  });

  it.each(['unbond', 'redeem', 'payoutRewards'])('permits staking recovery action %s', async (type) => {
    const { extension, old, makeStaking } = setup();
    const request = { type, params: { from: old.address } } as RequestTypes['pri(staking.makeStaking)'];
    await expect(extension.makeStaking(request)).resolves.toEqual({ status: true });
    expect(makeStaking).toHaveBeenCalledExactlyOnceWith(request);
  });

  it.each(['bond', 'bondExtra', 'rebond', 'nominate', 'setController', 'setPayee'])('continues to reject staking action %s', async (type) => {
    const { extension, old, makeStaking } = setup();
    const request = { type, params: { from: old.address } } as RequestTypes['pri(staking.makeStaking)'];
    await expect(extension.makeStaking(request)).rejects.toThrow('recovery-only');
    expect(makeStaking).not.toHaveBeenCalled();
  });

  it.each([
    ['pri(pools.makePool)', { type: 'removeLiquidity' }],
    ['pri(pools.demeter.mutate)', { operation: 'withdraw' }],
    ['pri(pools.demeter.mutate)', { operation: 'claim' }],
    ['pri(defi.polkamarkt.mutate)', { action: 'sell' }],
    ['pri(defi.polkamarkt.mutate)', { action: 'claimMarket' }],
    ['pri(defi.polkamarkt.mutate)', { action: 'claimCreatorFees' }],
  ] as const)('dispatches a specific DeFi recovery operation through %s', async (type, request) => {
    const { extension, state } = setup();
    const mutate = vi.fn().mockResolvedValue({ status: true });
    Object.assign(state, {
      actionCapabilityService: { isActionEnabled: () => true },
      soraDisclaimerService: { isAccepted: () => true },
      poolsService: {
        makePool: mutate, mutateDemeter: mutate,
        getLiquiditySigningCapability: () => ({ available: true }),
        getDemeterSigningCapability: () => ({ available: true }),
      },
    });
    Object.assign(extension, { createPolkamarktService: () => ({ mutate }) });
    await expect(extension.handle('recovery', type, request as never)).resolves.toEqual({ status: true });
    expect(mutate).toHaveBeenCalledExactlyOnceWith(request);
  });

  it.each([
    ['pri(pools.makePool)', { type: 'addLiquidity' }],
    ['pri(pools.demeter.mutate)', { operation: 'deposit' }],
    ['pri(defi.polkamarkt.mutate)', { action: 'buy' }],
  ] as const)('continues to block new DeFi exposure through %s', async (type, request) => {
    await expect(setup().extension.handle('blocked', type, request as never)).rejects.toThrow('recovery-only');
  });

  it('does not bypass the liquidity kill switch for a recovery withdrawal', async () => {
    const { extension, state } = setup();
    Object.assign(state, { actionCapabilityService: { isActionEnabled: () => false } });
    await expect(extension.makePool({ type: 'removeLiquidity' } as never)).resolves.toMatchObject({
      status: false, errors: [expect.objectContaining({ message: expect.stringContaining('temporarily unavailable') })],
    });
  });

  it('includes standalone pre-update EVM accounts in the UI subscription', () => {
    const { extension, state } = setup();
    Object.assign(state.keyringService, { getPair: () => undefined });
    Object.assign(state, { networkService: { selectedNetworks: {} } });
    const address = `0x${'ab'.repeat(20)}`;
    const account = { json: { address, meta: { name: 'Existing EVM' } }, type: 'ethereum' };
    expect(extension.convertAccounts({ [address]: account } as never)).toEqual([
      expect.objectContaining({ address, ethereumAddress: address, walletEcosystem: 'evm' }),
    ]);
  });

  it('identifies imported TON accounts in the initial snapshot so Substrate approval excludes them', async () => {
    const { extension, state } = setup();
    const address = 'imported-ton';
    const account = { json: { address, meta: { name: 'Imported TON' } } };
    const publish = vi.fn();
    let cleanup = () => {};
    Object.assign(state.keyringService, {
      getPair: () => undefined,
      addressSubject: new BehaviorSubject({}),
      accountSubject: new BehaviorSubject({}),
      currentAccountSubject: new BehaviorSubject(undefined),
      tonKeyring: { accountSubject: new BehaviorSubject({ [address]: account }) },
    });
    Object.assign(state, {
      networkService: { selectedNetworks: {} },
      subscriptionService: {
        createSubscription: () => publish,
        setUnsubscriptionHandle: (_id: string, handle: () => void) => { cleanup = handle; },
      },
    });
    const initial = await extension.accountsSubscribe('authorization-accounts');
    expect(initial).toEqual([expect.objectContaining({ address, walletEcosystem: 'ton' })]);
    for (const [snapshot] of publish.mock.calls) {
      expect(snapshot).toEqual([expect.objectContaining({ address, walletEcosystem: 'ton' })]);
    }
    cleanup();
  });
});
