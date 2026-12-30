import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY, Observable, of, throwError } from 'rxjs';
import { PoolsService } from '@extension-base/services/pools-service';
import type State from '@extension-base/background/handlers/State';
import type { RequestAddLiquidity, RequestRemoveLiquidity, DemeterMutationRequest } from '@extension-base/services/pools-service/types';
import { api as apiSora, FPNumber, Operation } from '@/sora';
import { SoraSubmissionUnknownError } from '@/sora/submission';
import { XOR, VAL } from '@/sora/runtime';
import { SORA_NETWORK_NAME, SORA_XOR_ASSET_ID } from '@/consts/sora';

// Load the actual shipped network/asset constants; do not replace registry IDs with runtime IDs in fixtures.
vi.mock('@/consts/global', async (original) => ({
  ...await original<typeof import('@/consts/global')>(), IS_PRODUCTION: true,
}));

const OTHER = `0x${'03'.repeat(32)}`;
const ADDRESS = `0x${'01'.repeat(32)}`;
const UNIT = 10n ** 18n;
const originalApi = apiSora.api;
const originalAccount = apiSora.account;
const originalFees = apiSora.NetworkFee;

afterEach(() => {
  vi.restoreAllMocks();
  apiSora.api = originalApi;
  apiSora.account = originalAccount;
  apiSora.NetworkFee = originalFees;
});

function fixture({ first = VAL, second = OTHER, xorBalance = 10n * UNIT, networkName = SORA_NETWORK_NAME, poolPrecision = 18, rewardPrecision = 18 } = {}) {
  const assets = [XOR, VAL, OTHER].map((address, index) => ({
    address, currencyId: address, id: index === 0 ? SORA_XOR_ASSET_ID : `registry-${index}`,
    symbol: ['XOR', 'VAL', 'OTHER'][index], name: ['XOR', 'VAL', 'OTHER'][index],
    precision: address === VAL ? poolPrecision : address === OTHER ? rewardPrecision : 18,
    decimals: address === VAL ? poolPrecision : address === OTHER ? rewardPrecision : 18,
    isMintable: false, priceId: `price-${index}`,
  }));
  const runtime = {
    isConnected: true,
    isReady: Promise.resolve(true),
    query: {
      assets: { assetInfos: vi.fn(async (address: string) => ({ toHuman: () => {
        const asset = assets.find((item) => item.address === address)!;
        return [asset.symbol, asset.name, asset.precision, false];
      } })) },
      system: { account: vi.fn(async () => ({ data: { free: String(xorBalance), reserved: '0', frozen: '0' } })) },
      tokens: { accounts: vi.fn(async () => ({ free: String(10n * UNIT), reserved: '0', frozen: '0' })) },
    },
  };
  apiSora.api = runtime;
  apiSora.account = { json: null, pair: { address: ADDRESS, meta: {}, isLocked: false } as never };
  const fee = '10000000000000000';
  apiSora.NetworkFee = Object.fromEntries(Object.values(Operation).map((operation) => [operation, fee]));
  vi.spyOn(apiSora, 'calcStaticNetworkFees').mockResolvedValue();
  vi.spyOn(apiSora.poolXyk, 'getReserves').mockResolvedValue([String(100n * UNIT), String(100n * 10n ** BigInt(poolPrecision))]);
  vi.spyOn(apiSora.poolXyk, 'getTotalSupply').mockResolvedValue(String(10n * UNIT));
  vi.spyOn(apiSora.poolXyk, 'getAccountPoolBalanceObservable').mockReturnValue(of(String(5n * UNIT)));
  const accountAsset = vi.spyOn(apiSora.assets, 'getAccountAsset');
  const add = vi.spyOn(apiSora.poolXyk, 'add').mockResolvedValue();
  const remove = vi.spyOn(apiSora.poolXyk, 'remove').mockResolvedValue();
  const state = {
    getAccountAddress: () => ADDRESS,
    keyringService: {
      getAllAccounts: () => [{ address: ADDRESS, meta: { walletSecurityGeneration: 1 } }],
      unlockPair: () => true,
    },
    actionCapabilityService: { isActionEnabled: () => true },
    soraDisclaimerService: { isAccepted: () => true },
    networkService: { networkValues: [{ name: networkName, active: true, assets }] },
    getSubstrateApiMap: { [SORA_NETWORK_NAME]: { api: runtime } },
    soraFees: { value: {}, next: vi.fn() },
    pricesService: { prices: { json: { tokenPriceMap: { 'price-0': 1, 'price-1': 2, 'price-2': 3 } } } },
  } as unknown as State;
  const service = new PoolsService(state);
  vi.spyOn(service, 'getPoolInfo').mockReturnValue({
    asset1: assets.find((asset) => asset.address === first),
    asset2: assets.find((asset) => asset.address === second),
  } as never);
  const request: RequestAddLiquidity & RequestRemoveLiquidity = {
    walletAddress: ADDRESS,
    position: {
      reserveA: String(100n * UNIT), reserveB: String(100n * UNIT),
      supply: String(10n * UNIT), available: String(5n * UNIT),
    },
    amount1: '1', amount2: '1', assetId1: 'first-registry', assetId2: 'second-registry',
    expectedFee: '0.01', networkName: SORA_NETWORK_NAME, slippage: 0.5, isExchangeB: false, isMobile: false,
  };
  return { service, state, request, accountAsset, add, remove };
}

describe('SORA pool operations distinguish registry identifiers from runtime asset IDs', () => {
  it.each(['add', 'remove'] as const)('rejects %s when another wallet reviewed the request', async operation => {
    const { service, request, add, remove } = fixture();
    const changed = { ...request, walletAddress: OTHER };
    const result = await (operation === 'add' ? service.addLiquidity(changed) : service.removeLiquidity(changed));
    expect(result.status).toBe(false);
    expect(add).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
  it('rejects unrepresentable inputs instead of truncating a six-decimal deposit', async () => {
    const { service, request, add } = fixture({ poolPrecision: 6 });
    expect((await service.addLiquidity({ ...request, amount1: '1.0000001' })).status).toBe(false);
    expect(add).not.toHaveBeenCalled();
  });
  it.each([false, true])('does not discard the second reviewed output on refresh (reverse %s)', async isExchangeB => {
    const { service, request, remove } = fixture();
    const amounts = isExchangeB ? { amount1: '2' } : { amount2: '2' };
    expect((await service.removeLiquidity({ ...request, ...amounts, isExchangeB })).status).toBe(false);
    expect(remove).not.toHaveBeenCalled();
  });
  it('rejects an account change and return while refreshing fees', async () => {
    const { service, state, request, add } = fixture();
    const unlock = vi.spyOn(state.keyringService, 'unlockPair');
    vi.mocked(apiSora.calcStaticNetworkFees).mockImplementationOnce(async () => {
      Object.assign(state.keyringService, { currentAccountRevision: 2 });
    });
    expect((await service.addLiquidity(request)).status).toBe(false);
    expect(unlock).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });
  it('uses the reviewed slider burn for both rounded token outputs', async () => {
    const { service, request, remove } = fixture({ poolPrecision: 0, rewardPrecision: 6 });
    vi.mocked(apiSora.poolXyk.getReserves).mockResolvedValue(['3', '1000001']);
    vi.mocked(apiSora.poolXyk.getTotalSupply).mockResolvedValue('10000');
    vi.mocked(apiSora.poolXyk.getAccountPoolBalanceObservable).mockReturnValue(of('10000'));
    const position = { reserveA: '3', reserveB: '1000001', available: '10000', supply: '10000' };
    const withdrawal = { ...request, position, amount1: '1', amount2: '0.454545', withdrawalPercent: 50 };
    expect((await service.removeLiquidity(withdrawal)).status).toBe(true);
    expect(remove.mock.calls[0][2]).toBe('0.000000000000005');
    expect((await service.removeLiquidity({ ...withdrawal, withdrawalPercent: 60 })).status).toBe(false);
    expect(remove).toHaveBeenCalledOnce();
  });
  it('never spends extra LP after a reserve change within tolerance', async () => {
    const { service, request, remove } = fixture();
    vi.mocked(apiSora.poolXyk.getReserves).mockResolvedValueOnce([String(998n * UNIT / 10n), String(100n * UNIT)]);
    await expect(service.removeLiquidity(request)).resolves.toEqual({ status: true });
    expect(remove.mock.calls[0][2]).toBe('0.10000000000000001');
    expect(remove.mock.calls[0][7]).toEqual([String(UNIT), String(UNIT)]);
  });
  it('rejects a wallet lock and unlock while refreshing balances', async () => {
    const { service, state, request, remove } = fixture();
    vi.mocked(apiSora.calcStaticNetworkFees).mockImplementationOnce(async () => {
      Object.assign(state.keyringService, { walletAuthenticationRevision: 1 });
    });
    expect((await service.removeLiquidity(request)).status).toBe(false);
    expect(remove).not.toHaveBeenCalled();
  });
  it('preserves the real client boundary between a registry UUID and an on-chain asset ID', async () => {
    fixture();
    expect(SORA_NETWORK_NAME).toBe('sora mainnet');
    await expect(apiSora.assets.getAccountAsset(SORA_XOR_ASSET_ID)).rejects.toThrow('Invalid SORA asset');
    await expect(apiSora.assets.getAccountAsset(XOR)).resolves.toMatchObject({ address: XOR, symbol: 'XOR' });
  });

  it.each(['add', 'remove'] as const)('reads the on-chain XOR balance for a non-XOR pool %s', async (operation) => {
    const { service, request, accountAsset, add, remove } = fixture();
    expect(SORA_XOR_ASSET_ID).not.toBe(XOR);

    await expect(operation === 'add' ? service.addLiquidity(request) : service.removeLiquidity(request))
      .resolves.toEqual({ status: true });
    expect(accountAsset).toHaveBeenCalledWith(XOR);
    expect(accountAsset).not.toHaveBeenCalledWith(SORA_XOR_ASSET_ID);
    expect(operation === 'add' ? add : remove).toHaveBeenCalledOnce();
  });

  it.each(['first', 'second'] as const)('includes the fee when XOR is the %s pool asset', async (side) => {
    const { service, request, add } = fixture({
      first: side === 'first' ? XOR : VAL,
      second: side === 'second' ? XOR : VAL,
      xorBalance: UNIT,
    });
    await expect(service.addLiquidity(request)).resolves.toMatchObject({
      status: false,
      errors: [expect.objectContaining({ message: 'The selected SORA asset balance is insufficient.' })],
    });
    expect(add).not.toHaveBeenCalled();
  });
});

function demeterFixture(networkName = SORA_NETWORK_NAME, poolPrecision = 18, isFarm = true, rewardPrecision = 18) {
  const result = fixture({ networkName, poolPrecision, rewardPrecision });
  const pool = {
    baseAsset: XOR, poolAsset: VAL, rewardAsset: OTHER, isFarm, isCore: false, isRemoved: false,
    multiplier: 1, depositFee: '0', totalTokensInPool: new FPNumber(2), rewards: new FPNumber(1),
    rewardsToBeDistributed: new FPNumber(1),
  };
  vi.spyOn(apiSora.demeterFarming, 'getPoolsObservable').mockResolvedValue(of([pool]));
  vi.spyOn(apiSora.demeterFarming, 'getTokenInfosObservable').mockResolvedValue(of([]));
  vi.spyOn(apiSora.demeterFarming, 'getAccountPoolsObservable').mockReturnValue(of([{
    ...pool, pooledTokens: new FPNumber(2, isFarm ? 18 : poolPrecision),
  }]));
  const withdraw = vi.spyOn(apiSora.demeterFarming, 'withdrawLiquidity').mockResolvedValue();
  const request: DemeterMutationRequest = {
    operation: 'withdraw', amount: '1', expectedFee: '0.01', walletAddress: ADDRESS,
    pool: { key: [XOR, VAL, OTHER, isFarm ? 'farm' : 'stake'].join(':'), isFarm, baseAssetId: XOR, poolAssetId: VAL, rewardAssetId: OTHER },
  };
  return { ...result, pool, withdraw, demeterRequest: request };
}

describe('Demeter position availability and valuation', () => {
  it('keeps a read-only wallet’s positions visible without enabling actions', async () => {
    const { service } = demeterFixture();
    Object.assign(apiSora.account!.pair.meta, { isExternal: true });
    const catalog = await service.getDemeterPools();
    expect(catalog.canSign).toBe(false);
    expect(catalog.pools[0]).toMatchObject({ pooledTokens: '2', earnedRewards: '1' });
  });

  it('does not present a failed position lookup as a wallet with zero deposited', async () => {
    const { service } = demeterFixture();
    vi.mocked(apiSora.demeterFarming.getAccountPoolsObservable).mockReturnValue(throwError(() => new Error('offline')));
    expect(await service.getDemeterPools()).toMatchObject({ available: false, pools: [] });
  });

  it.each(['keys', 'subscription'] as const)('keeps positions without an APR on reward %s failure', async stage => {
    const { service } = demeterFixture();
    const info = vi.mocked(apiSora.demeterFarming.getTokenInfosObservable);
    if (stage === 'keys') info.mockRejectedValue(new Error('missing token data'));
    else info.mockResolvedValue(throwError(() => new Error('missing token data')));
    const catalog = await service.getDemeterPools();
    expect(catalog.available).toBe(true);
    expect(catalog.pools[0]).toMatchObject({ tvl: '80', pooledTokens: '2', apr: null, tokenPerBlock: null });
  });

  it('does not present missing liquidity data as zero TVL', async () => {
    const { service } = demeterFixture();
    vi.mocked(apiSora.poolXyk.getReserves).mockRejectedValueOnce(new Error('offline'));
    expect((await service.getDemeterPools()).pools[0]).toMatchObject({ tvl: null, apr: null, pooledTokens: '2' });
  });

  it('does not let an earlier catalog pin the previous farm lock in the cache', async () => {
    const { service, pool } = demeterFixture();
    const read = vi.mocked(apiSora.demeterFarming.getAccountPoolsObservable);
    read.mockReturnValueOnce(of([{ ...pool, pooledTokens: new FPNumber(5) }])).mockReturnValueOnce(of([]));
    const first = service.getDemeterPools();
    const second = service.getDemeterPools();
    expect((await first).pools[0].pooledTokens).toBe('5');
    expect((await second).pools[0].pooledTokens).toBe('0');
    expect(service.demeterAccountPools).toEqual([]);
  });

  it('keeps a newer subscription update received during catalog valuation', async () => {
    const { service, pool } = demeterFixture();
    vi.mocked(apiSora.poolXyk.getReserves).mockImplementationOnce(async () => {
      service.demeterAccountPools = [{ ...pool, pooledTokens: new FPNumber(9) }];
      return [String(UNIT), String(UNIT)];
    });
    await service.getDemeterPools();
    expect(service.demeterAccountPools[0].pooledTokens.toString()).toBe('9');
  });

  it('refreshes missing network fees for an enabled wallet and preserves positions on failure', async () => {
    const { service } = demeterFixture();
    vi.mocked(apiSora.calcStaticNetworkFees).mockRejectedValueOnce(new Error('offline'));
    const first = await service.getDemeterPools();
    expect(first.pools[0].pooledTokens).toBe('2');
    expect(first.fees.withdraw).toBe('0');
    const retry = await service.getDemeterPools();
    expect(retry.fees).toEqual({ deposit: '0.01', withdraw: '0.01', claim: '0.01' });
  });

  it('does not request fees for a paused catalog', async () => {
    const { service, state } = demeterFixture();
    vi.spyOn(state.actionCapabilityService, 'isActionEnabled').mockReturnValue(false);
    expect((await service.getDemeterPools()).actionsPaused).toBe(true);
    expect(apiSora.calcStaticNetworkFees).not.toHaveBeenCalled();
  });

  it('reports the current capability after an action pauses during the read', async () => {
    const { service, state } = demeterFixture();
    const pending = service.getDemeterPools();
    vi.spyOn(state.actionCapabilityService, 'isActionEnabled').mockReturnValue(false);
    expect((await pending).actionsPaused).toBe(true);
  });

  it('never publishes or caches positions after switching the selected wallet', async () => {
    const { service, state } = demeterFixture();
    vi.mocked(apiSora.demeterFarming.getAccountPoolsObservable).mockImplementationOnce(() => {
      vi.spyOn(state, 'getAccountAddress').mockReturnValue(OTHER);
      return of([{ baseAsset: XOR, poolAsset: VAL, rewardAsset: OTHER, isFarm: true,
        pooledTokens: new FPNumber('42'), rewards: new FPNumber('3') }]);
    });
    expect(await service.getDemeterPools()).toMatchObject({ available: false, pools: [] });
    expect(service.demeterAccountPools).toEqual([]);
  });

  it.each(['silent', 'empty'])('finishes a stalled or completed (%s) position read and detaches the subscription', async mode => {
    vi.useFakeTimers();
    try {
      const { service } = demeterFixture();
      const stop = vi.fn();
      const positions = vi.mocked(apiSora.demeterFarming.getAccountPoolsObservable);
      positions.mockReturnValue(mode === 'empty' ? EMPTY : new Observable(() => stop));
      const ready = vi.fn();
      void service.getDemeterPools().then(ready);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(ready).toHaveBeenCalledWith(expect.objectContaining({ available: false }));
      if (mode === 'silent') expect(stop).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('multiplies before dividing even when one LP token is worth less than an asset atom', async () => {
    const { service } = demeterFixture();
    vi.mocked(apiSora.poolXyk.getReserves).mockResolvedValueOnce([String(UNIT), '5']);
    // 5 reserve atoms × 2/10 of the pool × price 2 × both sides.
    expect((await service.getDemeterPools()).pools[0].tvl).toBe('0.000000000000000004');
  });

  it('annualizes fractional emissions before rounding', async () => {
    const { service } = demeterFixture();
    vi.mocked(apiSora.demeterFarming.getTokenInfosObservable).mockResolvedValueOnce(of([{
      assetId: OTHER, tokenPerBlock: FPNumber.fromCodecValue('1'), farmsTotalMultiplier: 1,
      stakingTotalMultiplier: 1, farmsAllocation: new FPNumber('0.5'),
      stakingAllocation: new FPNumber('0.5'), teamAllocation: FPNumber.ZERO,
    }]));
    expect((await service.getDemeterPools()).pools[0].apr).toBe('0.000000000009855');
  });
});

describe('Demeter action review', () => {
  it.each(['deposit', 'withdraw'] as const)('encodes the selected base and token separately for a staking %s', async operation => {
    const { service, demeterRequest } = demeterFixture(SORA_NETWORK_NAME, 6, false);
    const encode = vi.fn(() => ({}));
    apiSora.api.tx = { demeterFarmingPlatform: { [operation]: encode } };
    const submit = vi.spyOn(apiSora, 'submit').mockResolvedValue();
    const request = { ...demeterRequest, operation, expectedDepositFee: '0' };
    expect((await service.mutateDemeter(request)).status).toBe(true);
    const args = operation === 'deposit' ? [false, '1000000'] : ['1000000', false];
    expect(encode).toHaveBeenCalledWith(XOR, VAL, OTHER, ...args);
    expect(submit).toHaveBeenCalledOnce();
  });

  it('rejects a mismatch between the live stake precision and the registered asset', async () => {
    const { service, demeterRequest, pool } = demeterFixture(SORA_NETWORK_NAME, 6, false);
    vi.mocked(apiSora.demeterFarming.getAccountPoolsObservable).mockReturnValue(of([{
      ...pool, pooledTokens: new FPNumber(2, 8),
    }]));
    const unstake = vi.spyOn(apiSora.demeterFarming, 'unstake').mockResolvedValue();
    expect((await service.mutateDemeter(demeterRequest)).status).toBe(false);
    expect(unstake).not.toHaveBeenCalled();
  });

  it('supports a stake withdrawal of one atom beyond the default 18 places', async () => {
    const { service, demeterRequest } = demeterFixture(SORA_NETWORK_NAME, 20, false);
    const unstake = vi.spyOn(apiSora.demeterFarming, 'unstake').mockResolvedValue();
    const amount = '0.00000000000000000001';
    expect((await service.mutateDemeter({ ...demeterRequest, amount })).status).toBe(true);
    expect(unstake).toHaveBeenCalledOnce();
  });

  it('does not unlock or submit after a stalled fee check eventually resolves', async () => {
    vi.useFakeTimers();
    try {
      const { service, state, demeterRequest, withdraw } = demeterFixture();
      const unlock = vi.spyOn(state.keyringService, 'unlockPair');
      let respond!: () => void;
      vi.mocked(apiSora.calcStaticNetworkFees).mockReturnValueOnce(new Promise<void>(resolve => { respond = resolve; }));
      const ready = vi.fn();
      void service.mutateDemeter(demeterRequest).then(ready);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(ready).toHaveBeenCalledWith(expect.objectContaining({ status: false }));
      respond();
      await vi.advanceTimersByTimeAsync(1);
      expect(unlock).not.toHaveBeenCalled();
      expect(withdraw).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not unlock a deposit exceeding the maximum number of raw LP atoms', async () => {
    const { service, state, demeterRequest } = demeterFixture();
    const unlock = vi.spyOn(state.keyringService, 'unlockPair');
    vi.mocked(apiSora.poolXyk.getAccountPoolBalanceObservable).mockReturnValue(of(String(1n << 129n)));
    const deposit = vi.spyOn(apiSora.demeterFarming, 'depositLiquidity').mockResolvedValue();
    const amount = FPNumber.fromCodecValue(1n << 128n).toString();
    const response = await service.mutateDemeter({ ...demeterRequest, amount, operation: 'deposit', expectedDepositFee: '0' });
    expect(response.status).toBe(false);
    expect(unlock).not.toHaveBeenCalled();
    expect(deposit).not.toHaveBeenCalled();
  });

  it.each(['withdraw', 'claim'] as const)('rejects %s from another wallet before unlocking', async operation => {
    const { service, state, demeterRequest } = demeterFixture();
    const unlock = vi.spyOn(state.keyringService, 'unlockPair');
    const rewards = vi.spyOn(apiSora.demeterFarming, 'getRewards').mockResolvedValue();
    const result = await service.mutateDemeter({ ...demeterRequest, walletAddress: OTHER, operation });
    expect(result.status).toBe(false);
    expect(unlock).not.toHaveBeenCalled();
    expect(rewards).not.toHaveBeenCalled();
  });

  it.each(['currentAccountRevision', 'walletAuthenticationRevision', 'walletResetRevision', 'runtime'])(
    'rejects a change of %s during position refresh', async field => {
      const { service, state, demeterRequest, withdraw } = demeterFixture();
      const unlock = vi.spyOn(state.keyringService, 'unlockPair');
      vi.mocked(apiSora.calcStaticNetworkFees).mockImplementationOnce(async () => {
        if (field === 'runtime') apiSora.api = { ...apiSora.api };
        else Object.assign(state.keyringService, { [field]: 1 });
      });
      expect((await service.mutateDemeter(demeterRequest)).status).toBe(false);
      expect(unlock).not.toHaveBeenCalled();
      expect(withdraw).not.toHaveBeenCalled();
    }
  );

  it.each([['1.0000000000000000001', true], ['1.0000001', false]] as const)(
    'rejects %s when the withdrawal would be rounded down', async (amount, farm) => {
      const { service, state, demeterRequest, withdraw } = demeterFixture(SORA_NETWORK_NAME, 6, farm);
      const unlock = vi.spyOn(state.keyringService, 'unlockPair');
      const unstake = vi.spyOn(apiSora.demeterFarming, 'unstake').mockResolvedValue();
      expect((await service.mutateDemeter({ ...demeterRequest, amount })).status).toBe(false);
      expect(unlock).not.toHaveBeenCalled();
      expect(withdraw).not.toHaveBeenCalled();
      expect(unstake).not.toHaveBeenCalled();
    }
  );

  it('requires the exact deposit rate that was reviewed', async () => {
    const { service, state, demeterRequest } = demeterFixture();
    const unlock = vi.spyOn(state.keyringService, 'unlockPair');
    const deposit = vi.spyOn(apiSora.demeterFarming, 'depositLiquidity').mockResolvedValue();
    const request = { ...demeterRequest, operation: 'deposit' as const, expectedDepositFee: '0.000000000000000001' };
    expect((await service.mutateDemeter(request)).status).toBe(false);
    expect(unlock).not.toHaveBeenCalled();
    expect(deposit).not.toHaveBeenCalled();
    expect((await service.mutateDemeter({ ...request, expectedDepositFee: '0' })).status).toBe(true);
    expect(deposit).toHaveBeenCalledOnce();
  });

  it('checks the unstaking fee rather than the LP withdrawal fee for a token stake', async () => {
    const { service, demeterRequest } = demeterFixture(SORA_NETWORK_NAME, 6, false);
    apiSora.NetworkFee[Operation.DemeterFarmingUnstakeToken] = '20000000000000000';
    const unstake = vi.spyOn(apiSora.demeterFarming, 'unstake').mockResolvedValue();
    expect((await service.mutateDemeter(demeterRequest)).status).toBe(false);
    expect(unstake).not.toHaveBeenCalled();
    expect((await service.mutateDemeter({ ...demeterRequest, expectedFee: '0.02' })).status).toBe(true);
  });
});

describe('Demeter catalog and exits use the configured SORA network', () => {
  it.each([0, 6, 18])('values a farm using the %i-decimal pool asset reserve and 18-decimal LP supply', async (precision) => {
    const { service } = demeterFixture(SORA_NETWORK_NAME, precision);
    const result = await service.getDemeterPools();
    expect(result.pools[0].tvl).toBe('80');
  });

  it('preserves fractional LP shares when the reserve asset is indivisible', async () => {
    const { service } = demeterFixture(SORA_NETWORK_NAME, 0);
    vi.mocked(apiSora.poolXyk.getReserves).mockResolvedValue([String(100n * UNIT), '5']);
    const result = await service.getDemeterPools();
    expect(result.pools[0].tvl).toBe('4');
  });

  it('preserves fractional fiat values when valuing an indivisible staking asset', () => {
    const { service, state, pool } = demeterFixture(SORA_NETWORK_NAME, 0, false);
    state.pricesService.prices.json.tokenPriceMap['price-1'] = 0.25;
    pool.totalTokensInPool = new FPNumber(2, 0);
    // The catalog currently filters to farms; exercise the shared non-farm valuation directly.
    expect(Reflect.get(service, 'getDemeterTvl').call(service, pool, VAL, null)).toBe('0.5');
  });

  it.each([0, 6, 18])('preserves weighted fractional emissions in the visible APR for %i-decimal rewards', async (precision) => {
    const { service } = demeterFixture(SORA_NETWORK_NAME, 18, true, precision);
    vi.mocked(apiSora.demeterFarming.getTokenInfosObservable).mockRestore();
    const tokenInfos = Object.assign(async (_asset: string, cb: (value: unknown) => void) => {
      cb({ unwrapOr: () => ({
        tokenPerBlock: String(10n ** BigInt(precision)), farmsTotalMultiplier: 4, stakingTotalMultiplier: 4,
        farmsAllocation: '500000000000000000', stakingAllocation: '250000000000000000',
        teamAllocation: '250000000000000000',
      }) });
      return () => undefined;
    }, { keys: async () => [{ args: [OTHER] }] });
    apiSora.api.query.demeterFarmingPlatform = { tokenInfos };
    const result = await service.getDemeterPools();
    expect(result.pools[0]).toMatchObject({ tokenPerBlock: '1', tvl: '80', apr: '2463750' });
  });

  it('withdraws a non-18-decimal stake using the actual observed position', async () => {
    const { service, demeterRequest } = demeterFixture(SORA_NETWORK_NAME, 6, false);
    vi.mocked(apiSora.demeterFarming.getAccountPoolsObservable).mockRestore();
    apiSora.api.query.demeterFarmingPlatform = {
      userInfos: async (_address: string, cb: (value: unknown) => void) => {
        cb([{ baseAsset: XOR, poolAsset: VAL, rewardAsset: OTHER, isFarm: false, pooledTokens: '2000000', rewards: '0' }]);
        return () => undefined;
      },
    };
    const unstake = vi.spyOn(apiSora.demeterFarming, 'unstake').mockResolvedValue();
    await expect(service.mutateDemeter({ ...demeterRequest, amount: '2' })).resolves.toEqual({ status: true });
    expect(unstake).toHaveBeenCalledWith(expect.objectContaining({ address: VAL, decimals: 6 }),
      expect.objectContaining({ address: OTHER }), '2', expect.objectContaining({ address: XOR }));
  });

  it.each([SORA_NETWORK_NAME, SORA_NETWORK_NAME.toUpperCase()])('finds assets and prices on %s', async (name) => {
    const { service } = demeterFixture(name);
    const result = await service.getDemeterPools();
    expect(result.available).toBe(true);
    expect(result.pools).toHaveLength(1);
    expect(result.pools[0]).toMatchObject({
      baseAsset: { id: XOR, symbol: 'XOR' }, poolAsset: { id: VAL, symbol: 'VAL' },
      rewardAsset: { id: OTHER, symbol: 'OTHER' }, tvl: '80', pooledTokens: '2',
    });
  });

  it('withdraws an existing position using real asset identities and XOR fee balance', async () => {
    const { service, demeterRequest, withdraw, accountAsset } = demeterFixture();
    await expect(service.mutateDemeter(demeterRequest)).resolves.toEqual({ status: true });
    expect(accountAsset).toHaveBeenCalledWith(XOR);
    expect(accountAsset).not.toHaveBeenCalledWith(SORA_XOR_ASSET_ID);
    expect(withdraw).toHaveBeenCalledWith('1', expect.objectContaining({ address: VAL }),
      expect.objectContaining({ address: OTHER }), expect.objectContaining({ address: XOR }));
  });
});


describe('SORA pool mutation uncertainty reaches the confirmation UI', () => {
  const hash = 'ab'.repeat(32);
  it.each(['add', 'remove'] as const)('preserves the hash and unknown outcome for %s', async (operation) => {
    const { service, request, add, remove } = fixture();
    (operation === 'add' ? add : remove).mockRejectedValue(new SoraSubmissionUnknownError(hash));
    await expect(operation === 'add' ? service.addLiquidity(request) : service.removeLiquidity(request))
      .resolves.toEqual({ status: false, outcome: 'unknown', transactionHash: hash, errors: [{ message: 'sora_broadcast_ambiguous' }] });
    expect(operation === 'add' ? add : remove).toHaveBeenCalledOnce();
  });

  it('preserves the hash and unknown outcome of a Demeter withdrawal', async () => {
    const { service, demeterRequest, withdraw } = demeterFixture();
    withdraw.mockRejectedValue(new SoraSubmissionUnknownError(hash));
    await expect(service.mutateDemeter(demeterRequest)).resolves.toEqual({
      status: false, outcome: 'unknown', transactionHash: hash, errors: [{ message: 'sora_broadcast_ambiguous' }],
    });
    expect(withdraw).toHaveBeenCalledOnce();
  });
});
