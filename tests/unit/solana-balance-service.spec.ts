import { APIItemState } from '@extension-base/api/types/networks';
import SolanaBalanceService from '@extension-base/services/balance-service/SolanaBalanceService';
import { createSolanaRpcBalanceClient } from '@extension-base/services/balance-service/solanaRpcBalances';
import type {
  SolanaTokenBalance,
  SolanaTokenMetadata,
  SolanaWalletBalancesResponse,
} from '@extension-base/services/solana-indexer-service';
import type State from '@extension-base/background/handlers/State';
import type { NetworkJson } from '@extension-base/types';

const WALLET = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const SUBSTRATE_ADDRESS = 'substrate-address';
const SPL_MINT = 'So11111111111111111111111111111111111111112';
const TOKEN_2022_MINT = '5Pobwp6d9ihN9Nz38f87gVCEBFMgipFiSM2VtUhVit6w';

const solanaNetwork = {
  active: true,
  addressPrefix: 0,
  assets: [
    {
      color: '#14f195',
      icon: 'solana',
      id: 'SOL',
      isNative: true,
      isUtility: true,
      name: 'Solana',
      precision: 9,
      providers: [],
      staking: '',
      symbol: 'SOL',
      tonType: 'normal',
      type: 'solana',
    },
  ],
  chain: 'Solana',
  chainId: 'solana-mainnet',
  currentProvider: 'rpc',
  customNodes: [],
  disabled: false,
  ecosystem: 'solana',
  favorite: [],
  genesisHash: '0xsolana-mainnet',
  icon: 'solana',
  key: 'Solana',
  name: 'Solana',
  nodes: [],
  providers: {},
  ss58Format: 0,
  types: { name: 'Solana', url: '' },
} as unknown as NetworkJson;

const balancesResponse = (
  lamports: string,
  uiAmountString: string,
  tokens: SolanaTokenBalance[] = []
): SolanaWalletBalancesResponse => ({
  native: {
    decimals: 9,
    lamports,
    type: 'native',
    mint: 'SOL',
    uiAmountString,
  },
  syncedAt: 1,
  tokens,
  total: 1,
  wallet: WALLET,
});

const tokenBalance = (
  mint: string,
  uiAmountString: string,
  decimals: number,
  program: SolanaTokenBalance['program']
): SolanaTokenBalance => {
  const [whole, fraction = ''] = uiAmountString.split('.');
  const amount = `${whole}${fraction.padEnd(decimals, '0')}`.replace(/^0+(?=\d)/, '');

  return {
  accountAddress: `${mint.slice(0, 8)}TokenAccount111111111111111111111`,
  amount,
  decimals,
  delegatedAmount: null,
  isNative: false,
  mint,
  owner: WALLET,
  program,
  programId: program === 'token-2022' ? 'TokenzQdY00000000000000000000000000000000000' : 'Tokenkeg000000000000000000000000000000000000',
  rentExemptReserve: null,
  state: 'initialized',
  type: 'token',
  uiAmountString,
  };
};

const tokenMetadata = (
  mint: string,
  symbol: string,
  name: string,
  program: SolanaTokenMetadata['program'],
  overrides: Partial<SolanaTokenMetadata> = {}
): SolanaTokenMetadata => ({
  decimals: 6,
  exists: true,
  extensions: [],
  freezeAuthority: null,
  isInitialized: true,
  mint,
  mintAuthority: null,
  name,
  program,
  programId: null,
  supply: '100000000',
  syncedAt: 1,
  symbol,
  transferFeeConfig: null,
  transferHook: null,
  uiSupplyString: '100',
  uri: null,
  ...overrides,
});

const createState = () => {
  const updateBalanceStore = vi.fn();
  const publishBalance = vi.fn();
  const state = {
    balanceService: {
      balanceMap: {},
      publishBalance,
      updateBalanceStore,
    },
    networkService: {
      activeNetworkByEcosystem: {
        solana: [solanaNetwork],
      },
      networkMap: {
        Solana: solanaNetwork,
      },
    },
    timeoutService: {
      lazyNext: (_key: string, callback: () => void) => callback(),
    },
  } as unknown as State;

  return { publishBalance, state, updateBalanceStore };
};

describe('SolanaBalanceService', () => {
  it('fetches SOL from SI and updates the local balance map', async () => {
    const { publishBalance, state, updateBalanceStore } = createState();
    const client = {
      getBalances: vi.fn().mockResolvedValue(balancesResponse('1234567890', '1.23456789')),
      verifyServiceInfo: vi.fn().mockResolvedValue({
        schemaVersion: 1,
        serviceId: 'si.soramitsu.io',
      }),
    };
    const service = new SolanaBalanceService(state, client);

    await expect(
      service.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        solanaAddress: WALLET,
        networks: ['solana'],
      })
    ).resolves.toEqual([{ assetId: 'SOL', balance: '1.23456789', network: 'Solana' }]);

    expect(client.verifyServiceInfo).toHaveBeenCalledTimes(1);
    expect(client.getBalances).toHaveBeenCalledWith(WALLET);
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0]).toMatchObject({
      free: '1.23456789',
      state: APIItemState.READY,
      symbol: 'SOL',
      type: 'solana',
    });
    expect(updateBalanceStore).toHaveBeenCalledWith(
      'Solana',
      expect.objectContaining({ total: '1.23456789' }),
      SUBSTRATE_ADDRESS
    );
    expect(publishBalance).toHaveBeenCalled();

    await service.fetchBalance({
      address: SUBSTRATE_ADDRESS,
      solanaAddress: WALLET,
      networks: ['solana'],
    });

    expect(client.verifyServiceInfo).toHaveBeenCalledTimes(1);
  });

  it('marks Solana balance errored when SI service identity verification fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { state, updateBalanceStore } = createState();
    const client = {
      getBalances: vi.fn(),
      verifyServiceInfo: vi.fn().mockRejectedValue(new Error('unexpected_service_info')),
    };
    const service = new SolanaBalanceService(state, client);

    await expect(
      service.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        solanaAddress: WALLET,
        networks: ['Solana'],
      })
    ).resolves.toEqual([]);

    expect(client.getBalances).not.toHaveBeenCalled();
    // Nothing was loaded before: the balance is unknown, not 0.
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0]).toMatchObject({
      state: APIItemState.ERROR,
      total: undefined,
    });
    expect(updateBalanceStore).toHaveBeenCalledWith(
      'Solana',
      expect.objectContaining({ state: APIItemState.ERROR, total: undefined }),
      SUBSTRATE_ADDRESS
    );

    warn.mockRestore();
  });

  it('normalizes SPL and Token-2022 balances into token groups with SI metadata', async () => {
    const { state, updateBalanceStore } = createState();
    const spl = tokenBalance(SPL_MINT, '12.5', 6, 'spl-token');
    const token2022 = tokenBalance(TOKEN_2022_MINT, '3.000000001', 9, 'token-2022');
    const client = {
      getBalances: vi.fn().mockResolvedValue(balancesResponse('2500000000', '2.5', [spl, token2022])),
      getTokenMetadataBatch: vi.fn().mockResolvedValue({
        syncedAt: 1,
        tokens: [
          tokenMetadata(SPL_MINT, 'USDC', 'USD Coin', 'spl-token'),
          tokenMetadata(TOKEN_2022_MINT, 'T22', 'Token 2022 Asset', 'token-2022', {
            extensions: ['transferFeeConfig', 'transferHook'],
            transferFeeConfig: {
              newerTransferFee: {
                epoch: '42',
                maximumFee: '1000',
                transferFeeBasisPoints: 25,
              },
              olderTransferFee: null,
              transferFeeConfigAuthority: null,
              withheldAmount: '0',
              withdrawWithheldAuthority: null,
            },
            transferHook: {
              authority: null,
              extraAccountMetasAddress: 'ExtraMeta111111111111111111111111111111',
              programId: 'Hook1111111111111111111111111111111111111',
            },
          }),
        ],
        total: 2,
      }),
    };
    const service = new SolanaBalanceService(state, client);

    await expect(
      service.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        solanaAddress: WALLET,
        networks: ['Solana'],
      })
    ).resolves.toEqual([
      { assetId: 'SOL', balance: '2.5', network: 'Solana' },
      { assetId: SPL_MINT, balance: '12.5', network: 'Solana' },
      { assetId: TOKEN_2022_MINT, balance: '3.000000001', network: 'Solana' },
    ]);

    expect(client.getTokenMetadataBatch).toHaveBeenCalledWith([SPL_MINT, TOKEN_2022_MINT]);
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          groupId: SPL_MINT,
          symbol: 'USDC',
          tokenName: 'USD Coin',
          balances: [
            expect.objectContaining({
              precision: 6,
              solanaTokenAccountAddress: spl.accountAddress,
              solanaTokenExtensions: [],
              solanaTokenMint: SPL_MINT,
              solanaTokenProgram: 'spl-token',
              solanaTokenProgramId: spl.programId,
              solanaTokenState: 'initialized',
              solanaTokenTransferFeeConfig: null,
              solanaTokenTransferHook: null,
              symbol: 'USDC',
              transferable: '12.5',
            }),
          ],
        }),
        expect.objectContaining({
          groupId: TOKEN_2022_MINT,
          symbol: 'T22',
          tokenName: 'Token 2022 Asset',
          balances: [
            expect.objectContaining({
              precision: 9,
              solanaTokenAccountAddress: token2022.accountAddress,
              solanaTokenExtensions: ['transferFeeConfig', 'transferHook'],
              solanaTokenMint: TOKEN_2022_MINT,
              solanaTokenProgram: 'token-2022',
              solanaTokenProgramId: token2022.programId,
              solanaTokenState: 'initialized',
              solanaTokenTransferFeeConfig: expect.objectContaining({
                newerTransferFee: expect.objectContaining({ transferFeeBasisPoints: 25 }),
              }),
              solanaTokenTransferHook: expect.objectContaining({
                extraAccountMetasAddress: 'ExtraMeta111111111111111111111111111111',
              }),
              symbol: 'T22',
              transferable: '3.000000001',
            }),
          ],
        }),
      ])
    );
    expect(updateBalanceStore).toHaveBeenCalledWith(
      'Solana',
      expect.objectContaining({ id: SPL_MINT, total: '12.5' }),
      SUBSTRATE_ADDRESS
    );
    expect(updateBalanceStore).toHaveBeenCalledWith(
      'Solana',
      expect.objectContaining({ id: TOKEN_2022_MINT, total: '3.000000001' }),
      SUBSTRATE_ADDRESS
    );
  });

  it('aggregates multiple token accounts by canonical mint without losing precision', async () => {
    const { state } = createState();
    const first = {
      // Beyond 2^53 raw units, within u64.
      ...tokenBalance(SPL_MINT, '9007199254740.993001', 6, 'spl-token'),
      accountAddress: 'FirstTokenAccount111111111111111111111111111',
      amount: '9007199254740993001',
    };
    const second = {
      ...tokenBalance(SPL_MINT, '0.999999', 6, 'spl-token'),
      accountAddress: 'SecondTokenAccount11111111111111111111111111',
      amount: '999999',
    };
    const client = {
      getBalances: vi.fn().mockResolvedValue(balancesResponse('0', '0', [first, second])),
      getTokenMetadataBatch: vi.fn().mockResolvedValue({
        syncedAt: 1,
        tokens: [tokenMetadata(SPL_MINT, 'USDC', 'USD Coin', 'spl-token')],
        total: 1,
      }),
    };
    const service = new SolanaBalanceService(state, client);

    await expect(
      service.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        solanaAddress: WALLET,
        networks: ['Solana'],
      })
    ).resolves.toEqual([
      { assetId: 'SOL', balance: '0', network: 'Solana' },
      { assetId: SPL_MINT, balance: '9007199254741.993', network: 'Solana' },
    ]);

    const token = state.balanceService.balanceMap[SUBSTRATE_ADDRESS].find(({ groupId }) => groupId === SPL_MINT)
      ?.balances[0];

    expect(token).toMatchObject({
      id: SPL_MINT,
      solanaTokenAccountAddress: first.accountAddress,
      solanaTokenAccountAddresses: [first.accountAddress, second.accountAddress],
      solanaTokenSourceAmount: first.amount,
      total: '9007199254741.993',
    });
    expect(client.getTokenMetadataBatch).toHaveBeenCalledWith([SPL_MINT]);
  });

  it('refuses a mint total beyond u64 instead of showing an amount no transfer can carry', async () => {
    const { state } = createState();
    const max = ((1n << 64n) - 1n).toString();
    const first = { ...tokenBalance(SPL_MINT, '1', 0, 'spl-token'), accountAddress: 'FirstTokenAccount111111111111111111111111111', amount: max, uiAmountString: max };
    const second = { ...first, accountAddress: 'SecondTokenAccount11111111111111111111111111' };
    const service = new SolanaBalanceService(state, { getBalances: vi.fn().mockResolvedValue(balancesResponse('0', '0', [first, second])) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(service.fetchBalance({ address: SUBSTRATE_ADDRESS, solanaAddress: WALLET, networks: ['Solana'] })).resolves.toEqual([]);
    warn.mockRestore();
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS].find(({ groupId }) => groupId === SPL_MINT)).toBeUndefined();
  });

  it('holds tokens in a frozen account without counting them as transferable', async () => {
    const { state } = createState();
    const open = { ...tokenBalance(SPL_MINT, '2', 6, 'spl-token'), accountAddress: 'OpenTokenAccount1111111111111111111111111111' };
    const frozen = { ...tokenBalance(SPL_MINT, '5', 6, 'spl-token'), accountAddress: 'FrozenTokenAccount11111111111111111111111111', state: 'frozen' };
    const service = new SolanaBalanceService(state, { getBalances: vi.fn().mockResolvedValue(balancesResponse('0', '0', [open, frozen])) });

    await service.fetchBalance({ address: SUBSTRATE_ADDRESS, solanaAddress: WALLET, networks: ['Solana'] });

    const token = state.balanceService.balanceMap[SUBSTRATE_ADDRESS].find(({ groupId }) => groupId === SPL_MINT)?.balances[0];
    expect(token).toMatchObject({ total: '7', free: '7', frozen: '5', transferable: '2' });
  });

  it('never double-counts a source repeated by the balance provider', async () => {
    const { state } = createState();
    const token = tokenBalance(SPL_MINT, '8', 6, 'spl-token');
    const client = { getBalances: vi.fn().mockResolvedValue(balancesResponse('0', '0', [token, token])) };
    const service = new SolanaBalanceService(state, client);
    await expect(service.fetchBalance({ address: SUBSTRATE_ADDRESS, solanaAddress: WALLET, networks: ['Solana'] }))
      .resolves.toEqual([]);
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS]).toHaveLength(1);
  });

  it('rejects conflicting program identity for the same mint instead of overwriting it', async () => {
    const { state } = createState();
    const first = tokenBalance(SPL_MINT, '1', 6, 'spl-token');
    const second = {
      ...tokenBalance(SPL_MINT, '2', 6, 'token-2022'),
      accountAddress: 'ConflictingTokenAccount1111111111111111111111',
    };
    const client = {
      getBalances: vi.fn().mockResolvedValue(balancesResponse('0', '0', [first, second])),
    };
    const service = new SolanaBalanceService(state, client);

    await expect(
      service.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        solanaAddress: WALLET,
        networks: ['Solana'],
      })
    ).resolves.toEqual([]);

    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS]).toHaveLength(1);
  });

  it('keeps token balances available when SI metadata lookup fails', async () => {
    const { state } = createState();
    const client = {
      getBalances: vi
        .fn()
        .mockResolvedValue(balancesResponse('1', '0.000000001', [tokenBalance(SPL_MINT, '7', 6, 'spl-token')])),
      getTokenMetadataBatch: vi.fn().mockRejectedValue(new Error('metadata unavailable')),
    };
    const service = new SolanaBalanceService(state, client);

    await expect(
      service.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        solanaAddress: WALLET,
        networks: ['Solana'],
      })
    ).resolves.toEqual([
      { assetId: 'SOL', balance: '0.000000001', network: 'Solana' },
      { assetId: SPL_MINT, balance: '7', network: 'Solana' },
    ]);

    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          groupId: SPL_MINT,
          symbol: 'So11...1112',
          tokenName: SPL_MINT,
          balances: [
            expect.objectContaining({
              solanaTokenAccountAddress: expect.any(String),
              solanaTokenExtensions: [],
              solanaTokenMint: SPL_MINT,
              solanaTokenProgram: 'spl-token',
              state: APIItemState.READY,
              total: '7',
            }),
          ],
        }),
      ])
    );
  });

  it('does not merge a token that uses the SOL display symbol into the native SOL group', async () => {
    const { state } = createState();
    const client = {
      getBalances: vi.fn().mockResolvedValue(balancesResponse('1000000000', '1', [tokenBalance(SPL_MINT, '4', 9, 'spl-token')])),
      getTokenMetadataBatch: vi.fn().mockResolvedValue({
        syncedAt: 1,
        tokens: [tokenMetadata(SPL_MINT, 'SOL', 'Wrapped SOL', 'spl-token')],
        total: 1,
      }),
    };
    const service = new SolanaBalanceService(state, client);

    await service.fetchBalance({
      address: SUBSTRATE_ADDRESS,
      solanaAddress: WALLET,
      networks: ['Solana'],
    });

    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          groupId: 'SOL',
          balances: [expect.objectContaining({ id: 'SOL', isNative: true, total: '1' })],
        }),
        expect.objectContaining({
          groupId: SPL_MINT,
          tokenName: 'Wrapped SOL',
          balances: [
            expect.objectContaining({
              id: SPL_MINT,
              isNative: false,
              solanaTokenMint: SPL_MINT,
              solanaTokenProgram: 'spl-token',
              total: '4',
            }),
          ],
        }),
      ])
    );
  });

  it('marks native SOL errored when SI balance lookup fails', async () => {
    const { state } = createState();
    const client = {
      getBalances: vi.fn().mockRejectedValue(new Error('SI unavailable')),
    };
    const service = new SolanaBalanceService(state, client);

    await expect(
      service.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        solanaAddress: WALLET,
        networks: ['Solana'],
      })
    ).resolves.toEqual([]);

    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0]).toMatchObject({
      state: APIItemState.ERROR,
      symbol: 'SOL',
      total: undefined,
    });
  });

  it('keeps cached Solana native and token balances visible when SI balance lookup fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { state, updateBalanceStore } = createState();
    const spl = tokenBalance(SPL_MINT, '12.5', 6, 'spl-token');
    const client = {
      getBalances: vi
        .fn()
        .mockResolvedValueOnce(balancesResponse('2500000000', '2.5', [spl]))
        .mockRejectedValueOnce(new Error('SI unavailable')),
      getTokenMetadataBatch: vi.fn().mockResolvedValue({
        syncedAt: 1,
        tokens: [tokenMetadata(SPL_MINT, 'USDC', 'USD Coin', 'spl-token')],
        total: 1,
      }),
      verifyServiceInfo: vi.fn().mockResolvedValue({
        schemaVersion: 1,
        serviceId: 'si.soramitsu.io',
      }),
    };
    const service = new SolanaBalanceService(state, client);

    await service.fetchBalance({
      address: SUBSTRATE_ADDRESS,
      solanaAddress: WALLET,
      networks: ['Solana'],
    });

    await expect(
      service.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        solanaAddress: WALLET,
        networks: ['Solana'],
      })
    ).resolves.toEqual([
      { assetId: 'SOL', balance: '2.5', network: 'Solana' },
      { assetId: SPL_MINT, balance: '12.5', network: 'Solana' },
    ]);

    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          groupId: 'SOL',
          balances: [expect.objectContaining({ state: APIItemState.ERROR, total: '2.5' })],
        }),
        expect.objectContaining({
          groupId: SPL_MINT,
          balances: [expect.objectContaining({ state: APIItemState.ERROR, total: '12.5' })],
        }),
      ])
    );
    expect(updateBalanceStore).toHaveBeenCalledWith(
      'Solana',
      expect.objectContaining({ id: 'SOL', state: APIItemState.ERROR, total: '2.5' }),
      SUBSTRATE_ADDRESS
    );
    expect(updateBalanceStore).toHaveBeenCalledWith(
      'Solana',
      expect.objectContaining({ id: SPL_MINT, state: APIItemState.ERROR, total: '12.5' }),
      SUBSTRATE_ADDRESS
    );

    warn.mockRestore();
  });

  it('zeros a formerly held SPL mint when a later successful scan omits it', async () => {
    const { state, updateBalanceStore } = createState();
    const spl = tokenBalance(SPL_MINT, '12.5', 6, 'spl-token');
    const client = {
      getBalances: vi
        .fn()
        .mockResolvedValueOnce(balancesResponse('2500000000', '2.5', [spl]))
        .mockResolvedValueOnce(balancesResponse('2500000000', '2.5', [])),
      getTokenMetadataBatch: vi.fn().mockResolvedValue({
        syncedAt: 1,
        tokens: [tokenMetadata(SPL_MINT, 'USDC', 'USD Coin', 'spl-token')],
        total: 1,
      }),
      // The account read again is closed, which confirms the omission.
      getTokenAccounts: vi.fn(async (addresses: string[]) => addresses.map(() => null)),
    };
    const service = new SolanaBalanceService(state, client);

    await service.fetchBalance({ address: SUBSTRATE_ADDRESS, solanaAddress: WALLET, networks: ['Solana'] });
    await service.fetchBalance({ address: SUBSTRATE_ADDRESS, solanaAddress: WALLET, networks: ['Solana'] });
    expect(client.getTokenAccounts).toHaveBeenCalledWith([spl.accountAddress]);

    const token = state.balanceService.balanceMap[SUBSTRATE_ADDRESS]
      .find(({ groupId }) => groupId === SPL_MINT)?.balances[0];
    expect(token).toMatchObject({
      id: SPL_MINT,
      state: APIItemState.READY,
      total: '0',
      transferable: '0',
      solanaTokenSourceAmount: '0',
    });
    expect(token?.solanaTokenAccountAddress).toBeUndefined();
    expect(updateBalanceStore).toHaveBeenCalledWith(
      'Solana',
      expect.objectContaining({ id: SPL_MINT, state: APIItemState.READY, total: '0' }),
      SUBSTRATE_ADDRESS
    );
  });
});

describe('SolanaBalanceService while no service lists the token accounts', () => {
  const OTHER_MINT = '3AQTZ1Y3eoV1mR48VgAigMPKiiZUb3syXTqarCP6ACsD';
  const unlisted = (lamports = '2500000000', sol = '2.5') => ({ ...balancesResponse(lamports, sol), tokensUnavailable: true });
  const params = { address: SUBSTRATE_ADDRESS, solanaAddress: WALLET, networks: ['Solana'] };
  const rows = (state: State) => Object.fromEntries((state.balanceService.balanceMap[SUBSTRATE_ADDRESS] ?? [])
    .flatMap(({ balances }) => balances.map(({ id, scanCoverage, state: status, total }) => [id, { scanCoverage, state: status, total }])));
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('reads the tokens held before from their own accounts, and marks only the unread ones as not updated', async () => {
    const { state } = createState();
    const held = tokenBalance(SPL_MINT, '12.5', 6, 'spl-token');
    const unread = tokenBalance(OTHER_MINT, '7', 0, 'token-2022');
    const getTokenAccounts = vi.fn(async (addresses: string[]) => addresses.map((address) =>
      address === held.accountAddress ? { ...tokenBalance(SPL_MINT, '9.25', 6, 'spl-token') } : null));
    const service = new SolanaBalanceService(state, {
      getBalances: vi.fn().mockResolvedValueOnce(balancesResponse('1000000000', '1', [held, unread])).mockResolvedValue(unlisted()),
      getTokenAccounts,
    });
    await service.fetchBalance(params);

    const result = await service.fetchBalance(params);

    expect(getTokenAccounts.mock.calls.at(-1)?.[0]).toEqual(expect.arrayContaining([held.accountAddress, unread.accountAddress]));
    // An account that reads as closed never proves that the token is gone, so the last amount stays.
    expect(rows(state)).toMatchObject({
      SOL: { state: APIItemState.READY, total: '2.5', scanCoverage: 'limited' },
      [SPL_MINT]: { state: APIItemState.READY, total: '9.25', scanCoverage: 'limited' },
      [OTHER_MINT]: { state: APIItemState.ERROR, total: '7' },
    });
    expect(result).toContainEqual({ assetId: SPL_MINT, balance: '9.25', network: 'Solana' });
  });

  it('shows a registry token on the first read, without any listing', async () => {
    const { state } = createState();
    const network = { ...solanaNetwork, assets: [...solanaNetwork.assets, { ...solanaNetwork.assets[0], id: SPL_MINT, currencyId: SPL_MINT, isNative: false, isUtility: false, precision: 6, symbol: 'USDC' }] };
    Object.assign(state.networkService, { activeNetworkByEcosystem: { solana: [network] }, networkMap: { Solana: network } });
    const service = new SolanaBalanceService(state, {
      getBalances: vi.fn().mockResolvedValue(unlisted()),
      getTokenAccounts: vi.fn(async (addresses: string[]) => addresses.map((_address, index) =>
        index ? null : tokenBalance(SPL_MINT, '4.5', 6, 'spl-token'))),
    });

    await service.fetchBalance(params);

    expect(rows(state)[SPL_MINT]).toEqual({ state: APIItemState.READY, total: '4.5', scanCoverage: 'limited' });
  });

  it.each([
    ['reads as empty', async () => [tokenBalance(SPL_MINT, '0', 6, 'spl-token')]],
    ['belongs to another wallet', async () => [{ ...tokenBalance(SPL_MINT, '99', 6, 'spl-token'), owner: 'someone-else' }]],
    ['cannot be read', async () => { throw new Error('rpc unavailable'); }],
    ['cannot be asked for', undefined],
  ])('never turns a held token into zero when its account %s', async (_case, getTokenAccounts) => {
    const { state } = createState();
    const service = new SolanaBalanceService(state, {
      getBalances: vi.fn().mockResolvedValueOnce(balancesResponse('1000000000', '1', [tokenBalance(SPL_MINT, '12.5', 6, 'spl-token')])).mockResolvedValue(unlisted()),
      ...(getTokenAccounts ? { getTokenAccounts: vi.fn(getTokenAccounts) } : {}),
    });
    await service.fetchBalance(params);
    await service.fetchBalance(params);

    expect(rows(state)).toMatchObject({
      SOL: { state: APIItemState.READY, total: '2.5' },
      [SPL_MINT]: { state: APIItemState.ERROR, total: '12.5' },
    });
  });
});

describe('SolanaBalanceService omitted holdings', () => {
  const scanTwice = async (getTokenAccounts?: (addresses: string[]) => Promise<Array<SolanaTokenBalance | null>>) => {
    const { state } = createState();
    const spl = tokenBalance(SPL_MINT, '12.5', 6, 'spl-token');
    const client = {
      getBalances: vi
        .fn()
        .mockResolvedValueOnce(balancesResponse('2500000000', '2.5', [spl]))
        .mockResolvedValueOnce(balancesResponse('2500000000', '2.5', [])),
      ...(getTokenAccounts ? { getTokenAccounts: vi.fn(getTokenAccounts) } : {}),
    };
    const service = new SolanaBalanceService(state, client);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await service.fetchBalance({ address: SUBSTRATE_ADDRESS, solanaAddress: WALLET, networks: ['Solana'] });
    const result = await service.fetchBalance({ address: SUBSTRATE_ADDRESS, solanaAddress: WALLET, networks: ['Solana'] });
    warn.mockRestore();
    const token = state.balanceService.balanceMap[SUBSTRATE_ADDRESS]
      .find(({ groupId }) => groupId === SPL_MINT)?.balances[0];

    return { client, result, spl, token };
  };

  it('keeps a token a listing left out while its account still holds it', async () => {
    const { client, result, spl, token } = await scanTwice(async (addresses) => addresses.map(() => tokenBalance(SPL_MINT, '12.5', 6, 'spl-token')));

    expect(client.getTokenAccounts).toHaveBeenCalledWith([spl.accountAddress]);
    expect(token).toMatchObject({ state: APIItemState.ERROR, total: '12.5', transferable: '12.5', solanaTokenSourceAmount: spl.amount });
    expect(result).toContainEqual({ assetId: SPL_MINT, balance: '12.5', network: 'Solana' });
  });

  it.each([
    ['cannot be read again', async () => { throw new Error('rpc unavailable'); }],
    ['cannot be checked by the client', undefined],
  ])('keeps a left-out token marked as not updated when its account %s', async (_case, getTokenAccounts) => {
    const { token } = await scanTwice(getTokenAccounts);

    expect(token).toMatchObject({ state: APIItemState.ERROR, total: '12.5' });
  });

  it('keeps a left-out token marked as not updated when it has no account to read again', async () => {
    // Not base58, so no associated account can be derived for it.
    const mint = 'NotAMint0OIl';
    const { state } = createState();
    const client = {
      getBalances: vi
        .fn()
        .mockResolvedValueOnce(balancesResponse('2500000000', '2.5', [tokenBalance(mint, '3', 0, 'spl-token')]))
        .mockResolvedValueOnce(balancesResponse('2500000000', '2.5', [])),
      getTokenAccounts: vi.fn(async (addresses: string[]) => addresses.map(() => null)),
    };
    const service = new SolanaBalanceService(state, client);
    await service.fetchBalance({ address: SUBSTRATE_ADDRESS, solanaAddress: WALLET, networks: ['Solana'] });
    const find = () => state.balanceService.balanceMap[SUBSTRATE_ADDRESS].find(({ groupId }) => groupId === mint)?.balances[0];
    // An entry cached before its token accounts were recorded.
    const cached = find();
    expect(cached).toMatchObject({ total: '3' });
    delete cached!.solanaTokenAccountAddress;
    delete cached!.solanaTokenAccountAddresses;

    await service.fetchBalance({ address: SUBSTRATE_ADDRESS, solanaAddress: WALLET, networks: ['Solana'] });

    expect(client.getTokenAccounts).not.toHaveBeenCalled();
    expect(find()).toMatchObject({ state: APIItemState.ERROR, total: '3' });
  });

  it('zeros a left-out token whose account now holds none or belongs to someone else', async () => {
    const elsewhere = { ...tokenBalance(SPL_MINT, '12.5', 6, 'spl-token'), owner: 'AnotherOwner1111111111111111111111111111111' };
    const { token } = await scanTwice(async (addresses) => addresses.map(() => elsewhere));

    expect(token).toMatchObject({ state: APIItemState.READY, total: '0', transferable: '0' });
  });
});

describe('Solana token account reread', () => {
  it('reads accounts by address in batches of ten and returns only token accounts', async () => {
    const program = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
    const account = (owner = program) => ({
      data: { parsed: { info: { mint: SPL_MINT, owner: WALLET, state: 'frozen', tokenAmount: { amount: '5', decimals: 6, uiAmountString: '0.000005' } }, type: 'account' } },
      executable: false,
      lamports: 1,
      owner,
    });
    const getMultipleAccounts = vi.fn(async (addresses: string[]) => addresses.map((address) =>
      address === 'closed' ? null : address === 'foreign' ? account('11111111111111111111111111111111') : account()));
    const client = createSolanaRpcBalanceClient({ getBalance: vi.fn(), getMultipleAccounts, getTokenAccountsByOwner: vi.fn() } as never);
    const addresses = [...Array.from({ length: 10 }, (_, index) => `account${index}`), 'closed', 'foreign'];

    const tokens = await client.getTokenAccounts(addresses);

    expect(getMultipleAccounts.mock.calls.map(([batch]) => batch.length)).toEqual([10, 2]);
    expect(tokens.slice(10)).toEqual([null, null]);
    expect(tokens[0]).toMatchObject({ accountAddress: 'account0', amount: '5', mint: SPL_MINT, owner: WALLET, programId: program, state: 'frozen' });
  });
});

describe('SolanaBalanceService funds probe (Universal Wallet password)', () => {
  it('counts SOL or any token as funded, and an unread token list or failure as unchecked', async () => {
    const { state, updateBalanceStore } = createState();
    const client = { getBalances: vi.fn(), verifyServiceInfo: vi.fn().mockResolvedValue({ schemaVersion: 1, serviceId: 'si.soramitsu.io' }) };
    const service = new SolanaBalanceService(state, client);

    client.getBalances.mockResolvedValueOnce(balancesResponse('1', '0.000000001'));
    await expect(service.probeAddressFunds(WALLET)).resolves.toBe('funded');
    client.getBalances.mockResolvedValueOnce(balancesResponse('0', '0', [tokenBalance('Mint1111111111111111111111111111111111111111', '5', 0, 'spl-token')]));
    await expect(service.probeAddressFunds(WALLET)).resolves.toBe('funded');
    client.getBalances.mockResolvedValueOnce(balancesResponse('0', '0'));
    await expect(service.probeAddressFunds(WALLET)).resolves.toBe('empty');
    client.getBalances.mockResolvedValueOnce({ ...balancesResponse('0', '0'), tokensUnavailable: true });
    await expect(service.probeAddressFunds(WALLET)).resolves.toBe('unknown');
    client.getBalances.mockRejectedValueOnce(new Error('rpc unavailable'));
    await expect(service.probeAddressFunds(WALLET)).resolves.toBe('unknown');
    expect(client.getBalances).toHaveBeenCalledWith(WALLET);
    expect(updateBalanceStore).not.toHaveBeenCalled();
  });

  // The provider lists no accounts, while the owner's USDC account holds 900 raw units.
  it('reads known token accounts again before reporting an empty listing as empty', async () => {
    const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
    const { state } = createState();
    solanaNetwork.assets.push({ id: USDC, currencyId: USDC, type: 'solana', symbol: 'USDC', precision: 6 } as never);
    const held = { ...tokenBalance(USDC, '0.0009', 6, 'spl-token'), owner: WALLET };
    const cachedAccount = 'CachedTokenAccount1111111111111111111111111';
    const otherAccount = 'OtherWalletTokenAccount11111111111111111111';
    const cached = (address: string, account: string) => [{
      groupId: 'cached-mint', relayChain: 'solana',
      balances: [{ id: 'cached-mint', name: 'Solana', type: 'solana', isNative: false, isUtility: false, solanaTokenAccountAddresses: [account] }],
    }];
    Object.assign(state.balanceService.balanceMap, {
      'universal-wallet': cached('universal-wallet', cachedAccount),
      'other-wallet': cached('other-wallet', otherAccount),
    });
    Object.assign(state, { keyringService: { getAllMainAccounts: () => [
      { address: 'universal-wallet', meta: { universalWallet: { publicAccounts: [{ ecosystem: 'solana', address: WALLET }] } } },
      { address: 'other-wallet', meta: { universalWallet: { publicAccounts: [{ ecosystem: 'solana', address: 'AnotherOwner1111111111111111111111111111111' }] } } },
    ] } });
    const getTokenAccounts = vi.fn(async (addresses: string[]) => addresses.map(() => null as SolanaTokenBalance | null));
    const client = { getBalances: vi.fn(async () => balancesResponse('0', '0')), getTokenAccounts };
    const service = new SolanaBalanceService(state, client);

    try {
      getTokenAccounts.mockImplementationOnce(async (addresses) => addresses.map((_, index) => index === 0 ? held : null));
      await expect(service.probeAddressFunds(WALLET)).resolves.toBe('funded');
      const read = getTokenAccounts.mock.calls[0][0];
      expect(read).toContain(cachedAccount);
      expect(read).not.toContain(otherAccount);
      // The associated USDC accounts under both token programs.
      expect(read.length).toBeGreaterThanOrEqual(3);

      await expect(service.probeAddressFunds(WALLET)).resolves.toBe('empty');
      getTokenAccounts.mockImplementationOnce(async (addresses) => addresses.map(() => ({ ...held, owner: 'AnotherOwner1111111111111111111111111111111' })));
      await expect(service.probeAddressFunds(WALLET)).resolves.toBe('empty');
      getTokenAccounts.mockRejectedValueOnce(new Error('rpc unavailable'));
      await expect(service.probeAddressFunds(WALLET)).resolves.toBe('unknown');
      await expect(new SolanaBalanceService(state, { getBalances: client.getBalances }).probeAddressFunds(WALLET)).resolves.toBe('unknown');
    } finally {
      solanaNetwork.assets.pop();
    }
  });
});
