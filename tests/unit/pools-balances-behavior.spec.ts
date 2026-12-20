import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BehaviorSubject, Subject } from 'rxjs';
import { PoolsService } from '@extension-base/services/pools-service';
import type State from '@extension-base/background/handlers/State';
import type { DefaultParams } from '@extension-base/services/pools-service/types';
import { api as apiSora, FPNumber, type AccountLockedPool, type DemeterAccountPool } from '@/sora';
import { XOR, VAL } from '@/sora/runtime';
import { SORA_NETWORK_NAME } from '@/consts/sora';

const codec = (value: number) => new FPNumber(value).toCodecString();
const fp = (value: number) => new FPNumber(value);
const params: DefaultParams = { assetId1: 'xor-registry', assetId2: 'val-registry', amount1: '2', amount2: '4', networkName: SORA_NETWORK_NAME, isExchangeB: false };
let service: PoolsService, state: State;
let updated: Subject<void>, positions: BehaviorSubject<DemeterAccountPool[]>, locks: BehaviorSubject<AccountLockedPool[]>;
let userUnsubscribe: ReturnType<typeof vi.fn>, emit: ReturnType<typeof vi.fn>, cleanups: Map<string, () => void>;
const previousApi = apiSora.api;
beforeEach(() => {
  updated = new Subject(); positions = new BehaviorSubject<DemeterAccountPool[]>([]); locks = new BehaviorSubject<AccountLockedPool[]>([]);
  userUnsubscribe = vi.fn(); emit = vi.fn(); cleanups = new Map();
  vi.spyOn(apiSora.poolXyk, 'getUserPoolsSubscription').mockReturnValue({ unsubscribe: userUnsubscribe } as never);
  vi.spyOn(apiSora.poolXyk, 'updated', 'get').mockReturnValue(updated as never);
  vi.spyOn(apiSora.demeterFarming, 'getAccountPoolsObservable').mockReturnValue(positions);
  vi.spyOn(apiSora.ceresLiquidityLocker, 'getLockerDataObservable').mockReturnValue(locks);
  vi.spyOn(apiSora.poolXyk, 'getReserves').mockResolvedValue([codec(200), codec(400)]);
  vi.spyOn(apiSora.poolXyk, 'getTotalSupply').mockResolvedValue(codec(100));
  const assets = [{ id: 'xor-registry', currencyId: XOR, symbol: 'XOR', name: 'XOR', precision: 18 }, { id: 'val-registry', currencyId: VAL, symbol: 'VAL', name: 'VAL', precision: 18 }];
  state = {
    getCurrentAddress: () => 'alice',
    getSubstrateApiMap: { [SORA_NETWORK_NAME]: { api: { isReady: Promise.resolve(true) } } },
    networkService: { getNetworkJson: () => ({ assets, ecosystem: 'substrate', chainId: 'sora' }) },
    pricesService: { getTokenPrice: () => fp(3) },
    balanceService: { getTokenBalance: (_address: string, id: string) => { const asset = assets.find(asset => asset.id === id)!; return { groupId: `${id}-group`, balances: [{ ...asset, name: SORA_NETWORK_NAME }] }; } },
    subscriptionService: { createSubscription: () => emit, setUnsubscriptionHandle: (id: string, cleanup: () => void) => cleanups.set(id, cleanup), cancelSubscription: (id: string) => cleanups.get(id)?.() },
  } as unknown as State;
  service = new PoolsService(state);
  // For partial burns the runtime divides reserves by supply + 1000 LP atoms. Keep exact 2:4 outputs.
  service.accountLiquidity = [{ firstAddress: XOR, secondAddress: VAL, balance: codec(10), totalSupply: codec(100), reserveA: String(BigInt(codec(200)) + 2000n), reserveB: String(BigInt(codec(400)) + 4000n), firstBalance: codec(20), secondBalance: codec(40), poolShare: '10' }] as never;
});
afterEach(() => { service.unsubscribePools(); vi.restoreAllMocks(); apiSora.api = previousApi; });

describe('pool balances and share calculations', () => {
  it('resolves registry assets to their exact on-chain identities and decimal balances', () => {
    const info = service.getPoolInfo(params);
    expect(info.asset1).toMatchObject({ address: XOR, decimals: 18, symbol: 'XOR' }); expect(info.asset2.address).toBe(VAL);
    expect(info.firstBalance.valueFP.toString()).toBe('20'); expect(info.secondBalance.valueFP.toString()).toBe('40');
    expect(service.getLiquidityBalance(params).toString()).toBe('10');
    expect(service.getPoolAmountValue(params)).toBe('4'); expect(service.getPoolAmountValue({ ...params, isExchangeB: true })).toBe('2');
    expect(service.getRemoved(params)).toBe('1');
    const balances = service.getTokensBalance(params); expect(balances.firstTokenBalance.toString()).toBe('20'); expect(balances.secondTokenBalance.toString()).toBe('40');
  });
  it('uses the largest farm lock, sums matching Ceres locks, and clamps locks to the account balance', () => {
    service.demeterAccountPools = [
      { baseAsset: XOR, poolAsset: VAL, isFarm: true, pooledTokens: fp(3) },
      { baseAsset: XOR, poolAsset: VAL, isFarm: true, pooledTokens: fp(4) },
      { baseAsset: XOR, poolAsset: VAL, isFarm: false, pooledTokens: fp(99) },
      { baseAsset: VAL, poolAsset: XOR, isFarm: true, pooledTokens: fp(99) },
    ] as never;
    service.ceresLockedPools = [{ assetA: XOR, assetB: VAL, poolTokens: fp(2) }, { assetA: XOR, assetB: VAL, poolTokens: fp(3) }, { assetA: VAL, assetB: XOR, poolTokens: fp(99) }] as never;
    const info = service.getPoolInfo(params);
    expect(service.getDemeterLockedBalance(info).toString()).toBe('4'); expect(service.getCeresLockedBalance(info).toString()).toBe('5'); expect(service.getLiquidityBalance(params).toString()).toBe('5');
    const balances = service.getTokensBalance(params); expect(balances.firstTokenBalance.toString()).toBe('10'); expect(balances.secondTokenBalance.toString()).toBe('20');
    service.ceresLockedPools.push({ assetA: XOR, assetB: VAL, poolTokens: fp(100) } as never);
    expect(service.getLiquidityBalance(params).toString()).toBe('0');
  });
  it('converts requested underlying tokens to the same pool-token amount even when some liquidity is locked', () => {
    service.demeterAccountPools = [{ baseAsset: XOR, poolAsset: VAL, isFarm: true, pooledTokens: fp(4) }] as never;
    expect(service.getRemoved(params)).toBe('1');
    expect(service.getRemoved({ ...params, isExchangeB: true })).toBe('1');
  });
  it('returns finite zero amounts when the account has no liquidity', () => {
    service.accountLiquidity = [];
    expect(service.getPoolInfo(params).balance).toBe('0');
    expect(service.getPoolAmountValue(params)).toBe('0'); expect(service.getRemoved(params)).toBe('0');
    const balances = service.getTokensBalance(params); expect(balances.firstTokenBalance.toString()).toBe('0'); expect(balances.secondTokenBalance.toString()).toBe('0');
    expect(service.getShareOfPoolByRemoveLiquidity({ ...params, type: 'removeLiquidity' })).toBe('0');
  });
  it('keeps the sole provider at 100% after a partial withdrawal', () => {
    Object.assign(service.accountLiquidity[0], { totalSupply: codec(10), reserveA: codec(20), reserveB: codec(40) });
    expect(service.getShareOfPoolByRemoveLiquidity({ ...params, type: 'removeLiquidity' })).toBe('100');
  });
  it('quotes one pool-token atom without dropping the fractional share', () => {
    const tiny = { ...params, amount1: '0.000000000000000002', amount2: '0.000000000000000004' };
    expect(service.getPoolAmountValue(tiny)).toBe(tiny.amount2);
    expect(service.getPoolAmountValue({ ...tiny, isExchangeB: true })).toBe(tiny.amount1);
    expect(service.getRemoved(tiny)).toBe('0.000000000000000001');
  });
  it('computes an indivisible withdrawal from a fractional LP position', () => {
    state.networkService.getNetworkJson(SORA_NETWORK_NAME)!.assets[0].precision = 0;
    Object.assign(service.accountLiquidity[0], {
      balance: codec(0.1), totalSupply: codec(0.1), firstBalance: '2', reserveA: '2',
      secondBalance: codec(40), reserveB: codec(40),
    });
    expect(service.getTokensBalance(params).firstTokenBalance.toString()).toBe('2');
    expect(service.getPoolAmountValue({ ...params, isExchangeB: true, amount2: '15' })).toBe('0');
  });
  it('quotes the exact unlocked portion even for a sole provider with a lock', () => {
    Object.assign(service.accountLiquidity[0], { totalSupply: codec(10), reserveA: codec(20), reserveB: codec(40) });
    service.demeterAccountPools = [{ baseAsset: XOR, poolAsset: VAL, isFarm: true, pooledTokens: fp(5) }] as never;
    const { firstTokenBalance, secondTokenBalance } = service.getTokensBalance(params);
    expect(firstTokenBalance.toString()).toBe('9.999999999999999');
    expect(secondTokenBalance.toString()).toBe('19.999999999999998');
    expect(service.getRemoved({ ...params, amount1: firstTokenBalance.toString(), amount2: secondTokenBalance.toString() })).toBe('5');
  });
  it('does not report first-provider ownership on a failed supply read', async () => {
    vi.mocked(apiSora.poolXyk.getTotalSupply).mockRejectedValueOnce(new Error('offline'));
    await expect(service.getShareOfPoolByAddLiquidity({ ...params, type: 'addLiquidity' })).rejects.toThrow('offline');
  });
  it('calculates remaining pool share after partial and complete removal', () => {
    expect(service.getShareOfPoolByRemoveLiquidity({ ...params, type: 'removeLiquidity' })).toBe(fp(9).div(fp(99)).mul(fp(100)).toString());
    expect(service.getShareOfPoolByRemoveLiquidity({ ...params, amount1: '20', amount2: '40', type: 'removeLiquidity' })).toBe('0');
    Object.assign(service.accountLiquidity[0], { totalSupply: codec(10), reserveA: codec(20), reserveB: codec(40) });
    expect(service.getShareOfPoolByRemoveLiquidity({ ...params, amount1: '20', amount2: '40', type: 'removeLiquidity' })).toBe('0');
  });
  it('estimates new pool tokens and includes existing holdings in the resulting share', async () => {
    vi.spyOn(apiSora.poolXyk, 'estimatePoolTokensMinted').mockReturnValue([codec(2), '0', '0']);
    expect((await service.getMinted(service.getPoolInfo(params), codec(100))).toString()).toBe('2');
    expect(await service.getShareOfPoolByAddLiquidity({ ...params, type: 'addLiquidity' })).toBe(fp(12).div(fp(102)).mul(fp(100)).toLocaleString());
    expect(apiSora.poolXyk.estimatePoolTokensMinted).toHaveBeenCalledWith(expect.objectContaining({ address: XOR }), expect.objectContaining({ address: VAL }), '2', '4', codec(200), codec(400), codec(100));
  });
  it('reports 100% ownership for the first funded pool and 0% for an empty contribution', async () => {
    vi.mocked(apiSora.poolXyk.getTotalSupply).mockResolvedValue('0');
    expect(await service.getShareOfPoolByAddLiquidity({ ...params, type: 'addLiquidity' })).toBe('100');
    expect(await service.getShareOfPoolByAddLiquidity({ ...params, amount1: '0', type: 'addLiquidity' })).toBe('0');
  });
  it('provides zero display reserves and supply when unavailable', async () => {
    vi.mocked(apiSora.poolXyk.getReserves).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(apiSora.poolXyk.getTotalSupply).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('offline'));
    for (let i = 0; i < 2; i++) { expect(await service.getReserves(XOR, VAL)).toEqual(['0', '0']); expect(await service.getTotalSupply(XOR, VAL)).toBe('0'); }
  });
  it('rejects unsupported operations without invoking a transaction', async () => {
    expect(await service.makePool({ params, type: 'unknown' } as never)).toMatchObject({ status: false, errors: [expect.objectContaining({ message: '[POOLS] unknown operation' })] });
  });
});

describe('pool subscription and catalog lifecycle', () => {
  const earn = { networks: [SORA_NETWORK_NAME], requirePositions: true };
  function prepareCatalog() {
    vi.spyOn(apiSora, 'address', 'get').mockReturnValue('alice');
    vi.spyOn(apiSora, 'connected', 'get').mockReturnValue(true);
    vi.spyOn(apiSora.dex, 'baseAssetsIds', 'get').mockReturnValue([XOR]);
    vi.spyOn(apiSora.poolXyk, 'accountLiquidity', 'get').mockReturnValue(service.accountLiquidity);
    return vi.spyOn(service, 'getAllReserves').mockResolvedValue([]);
  }
  it('waits for the first account pool snapshot and reuses a live subscription', async () => {
    const catalog = prepareCatalog();
    const pending = service.getPoolsParams(earn);
    await Promise.resolve();
    expect(catalog).not.toHaveBeenCalled();
    updated.next();
    await expect(pending).resolves.toEqual([]);
    await expect(service.getPoolsParams(earn)).resolves.toEqual([]);
    expect(catalog).toHaveBeenCalledTimes(2);
  });
  it('rejects a failed subscription and requests a new snapshot on retry', async () => {
    const catalog = prepareCatalog();
    const sub = { unsubscribe: userUnsubscribe, closed: false };
    vi.mocked(apiSora.poolXyk.getUserPoolsSubscription).mockReturnValueOnce(sub as never);
    const pending = service.getPoolsParams(earn);
    sub.closed = true;
    updated.next();
    await expect(pending).rejects.toThrow();
    expect(catalog).not.toHaveBeenCalled();
    const retry = service.getPoolsParams(earn);
    updated.next();
    await expect(retry).resolves.toEqual([]);
    expect(apiSora.poolXyk.getUserPoolsSubscription).toHaveBeenCalledTimes(2);
  });
  it('rejects late pool catalogs after an account subscription is replaced', async () => {
    const catalog = prepareCatalog();
    const response = Promise.withResolvers<never[]>();
    catalog.mockReturnValueOnce(response.promise);
    const pending = service.getPoolsParams(earn);
    updated.next();
    await vi.waitFor(() => expect(catalog).toHaveBeenCalledOnce());
    service.unsubscribePools();
    response.resolve([]);
    await expect(pending).rejects.toThrow();
  });
  it('does not infer an empty pool account from unavailable SORA data', async () => {
    prepareCatalog();
    await expect(service.getPoolsParams({ networks: ['unknown'], requirePositions: true })).rejects.toThrow();
    vi.spyOn(apiSora.dex, 'baseAssetsIds', 'get').mockReturnValue([]);
    await expect(service.getPoolsParams(earn)).rejects.toThrow();
  });
  it('starts each shared subscription once, propagates updates, and cleans all sources', async () => {
    vi.spyOn(service, 'getAllReserves').mockResolvedValue([]);
    await service.getPoolsParams({ networks: [SORA_NETWORK_NAME, 'unknown'] });
    await service.getPoolsParams({ networks: [SORA_NETWORK_NAME] });
    expect(apiSora.poolXyk.getUserPoolsSubscription).toHaveBeenCalledOnce(); expect(apiSora.demeterFarming.getAccountPoolsObservable).toHaveBeenCalledOnce();
    expect(service.getAllReserves).toHaveBeenCalledTimes(2);
    const listeners: (() => void)[] = [];
    await service.accountLiquiditySubscribe('page', { onDisconnect: { addListener: (fn: () => void) => listeners.push(fn) } } as never);
    expect(emit).toHaveBeenCalledWith([]);
    vi.spyOn(apiSora.poolXyk, 'accountLiquidity', 'get').mockReturnValue(service.accountLiquidity);
    updated.next(); expect(emit).toHaveBeenLastCalledWith(service.accountLiquidity);
    positions.next([{ baseAsset: XOR, poolAsset: VAL, isFarm: true, pooledTokens: fp(3), rewardAsset: XOR, rewards: fp(0) }]);
    locks.next([{ assetA: XOR, assetB: VAL, poolTokens: fp(1), unlockingTimestamp: 100 }]);
    expect(service.demeterAccountPools[0].pooledTokens.toString()).toBe('3'); expect(service.ceresLockedPools[0].poolTokens.toString()).toBe('1');
    listeners.forEach(fn => fn()); emit.mockClear(); updated.next(); expect(emit).not.toHaveBeenCalled();
    service.unsubscribePools(); expect(userUnsubscribe).toHaveBeenCalledOnce(); expect(updated.observed).toBe(false); expect(positions.observed).toBe(false); expect(locks.observed).toBe(false);
    expect(service.userPoolsSubscription).toBeNull();
  });
  // pool-privacy supplement: positions are account data and stay out of the log.
  it('does not log liquidity, farming or lock positions as they arrive', async () => {
    const logs = (['info', 'warn', 'error'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => undefined));
    vi.spyOn(service, 'getAllReserves').mockResolvedValue([]);
    vi.spyOn(apiSora.poolXyk, 'accountLiquidity', 'get').mockReturnValue(service.accountLiquidity);
    await service.getPoolsParams({ networks: [SORA_NETWORK_NAME] });
    updated.next();
    positions.next([{ baseAsset: XOR, poolAsset: VAL, isFarm: true, pooledTokens: fp(3), rewardAsset: XOR, rewards: fp(0) }]);
    locks.next([{ assetA: XOR, assetB: VAL, poolTokens: fp(1), unlockingTimestamp: 100 }]);
    expect(service.demeterAccountPools).toHaveLength(1);
    expect(logs.flatMap(log => log.mock.calls)).toEqual([]);
  });
  it('drops cached positions when disconnecting so another account never sees stale liquidity', async () => {
    await service.accountLiquiditySubscribe('page');
    service.unsubscribePools();
    expect(service.accountLiquidity).toEqual([]); expect(service.demeterAccountPools).toEqual([]); expect(service.ceresLockedPools).toEqual([]);
    expect(emit).toHaveBeenLastCalledWith([]);
  });
  it.each([5, 10])('keeps the total deposited amounts visible with %i locked LP tokens', async (locked) => {
    service.demeterAccountPools = [{ baseAsset: XOR, poolAsset: VAL, isFarm: true, pooledTokens: fp(locked) }] as never;
    const entries = async () => [[{ args: [{ code: XOR }, { code: VAL }] }, [codec(200), codec(400)]]];
    apiSora.api = { query: { poolXYK: { reserves: { entries } } } } as never;
    vi.spyOn(apiSora.dex, 'baseAssetsIds', 'get').mockReturnValue([XOR]);
    const [pool] = await service.getAllReserves(SORA_NETWORK_NAME, 'alice');
    expect(pool).toMatchObject({
      position: { available: codec(10 - locked) },
      asset1: { pooledBalance: '20', tokenBalance: String(20 - 2 * locked) },
      asset2: { pooledBalance: '40', tokenBalance: String(40 - 4 * locked) },
    });
  });
  it('decodes both catalog reserves and the TVL at the registered asset scales', async () => {
    const [first, second] = state.networkService.getNetworkJson(SORA_NETWORK_NAME)!.assets;
    first.precision = 0;
    second.precision = 6;
    const key = (code: string) => ({ code });
    const reserves = [{ toString: () => '20' }, { toString: () => '35123456' }];
    const entries = async () => [[{ args: [key(XOR), key(VAL)] }, reserves]];
    apiSora.api = { query: { poolXYK: { reserves: { entries } } } } as never;
    vi.spyOn(apiSora.dex, 'baseAssetsIds', 'get').mockReturnValue([XOR]);
    const [pool] = await service.getAllReserves(SORA_NETWORK_NAME, 'alice');
    expect(pool).toMatchObject({ tvl: '120', asset1: { reserve: '20' }, asset2: { reserve: '35.123456' } });
  });
  it('reports an incomplete Earn catalog when an owned pair is missing a wallet balance', async () => {
    vi.spyOn(apiSora, 'address', 'get').mockReturnValue('alice');
    vi.spyOn(apiSora, 'connected', 'get').mockReturnValue(true);
    vi.spyOn(apiSora.dex, 'baseAssetsIds', 'get').mockReturnValue([XOR]);
    vi.spyOn(apiSora.poolXyk, 'accountLiquidity', 'get').mockReturnValue(service.accountLiquidity);
    vi.spyOn(state.balanceService, 'getTokenBalance').mockReturnValue(undefined as never);
    const entries = async () => [[{ args: [{ code: XOR }, { code: VAL }] }, [codec(200), codec(400)]]];
    apiSora.api = { query: { poolXYK: { reserves: { entries } } } } as never;
    const pending = service.getPoolsParams(earn);
    updated.next();
    await expect(pending).rejects.toThrow('Incomplete pool catalog');
    await expect(service.getPoolsParams({ networks: [SORA_NETWORK_NAME] })).resolves.toEqual([]);
  });
  it('keeps the other pools when a registered asset has no wallet balance yet', async () => {
    const assets = state.networkService.getNetworkJson(SORA_NETWORK_NAME)!.assets;
    assets.push({ ...assets[1], id: 'missing', currencyId: 'missing-id' });
    const original = state.balanceService.getTokenBalance;
    vi.spyOn(state.balanceService, 'getTokenBalance').mockImplementation((address, id) =>
      id === 'missing' ? undefined as never : original(address, id));
    const entry = (code: string) => [{ args: [{ code: XOR }, { code }] }, [codec(200), codec(400)]];
    const entries = async () => [entry('missing-id'), entry(VAL)];
    apiSora.api = { query: { poolXYK: { reserves: { entries } } } } as never;
    vi.spyOn(apiSora.dex, 'baseAssetsIds', 'get').mockReturnValue([XOR]);
    const pools = await service.getAllReserves(SORA_NETWORK_NAME, 'alice');
    expect(pools).toHaveLength(1);
    expect(pools[0].asset2).toMatchObject({ id: 'val-registry-group', registryId: 'val-registry' });
  });
  it('omits malformed and unknown-asset reserves but preserves exact pool identities', async () => {
    const key = (asset: string) => ({ code: { toString: () => asset } });
    const entry = (first: string, second: string, reserves: unknown[]) => [{ args: [key(first), key(second)] }, reserves];
    // u128 codec objects carry decimals in their type metadata; use the installed registry to match RPC data.
    const { TypeRegistry } = await import('@polkadot/types'); const registry = new TypeRegistry();
    const reserves = [registry.createType('Balance', codec(200)), registry.createType('Balance', codec(400))];
    apiSora.api = { query: { poolXYK: { reserves: { entries: vi.fn(async () => [entry(XOR, VAL, reserves), entry(XOR, VAL, []), entry(XOR, 'unknown', reserves)]) } } } } as never;
    vi.spyOn(apiSora.dex, 'baseAssetsIds', 'get').mockReturnValue([XOR]);
    const result = await service.getAllReserves(SORA_NETWORK_NAME, 'alice');
    expect(result).toHaveLength(1); expect(result[0]).toMatchObject({ isMyPool: true, yourShare: '10', asset1: { id: 'xor-registry-group', name: 'XOR', tokenBalance: '20' }, asset2: { id: 'val-registry-group', name: 'VAL', tokenBalance: '40' } });
    expect(result[0].asset1.assetKey).not.toBe(result[0].asset2.assetKey);
  });
});
