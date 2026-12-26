import { describe, expect, it, vi } from 'vitest';
import fixture from '../fixtures/contracts/polkamarkt-v1.json';
import type { DemeterPoolsResponse, PoolsParamsResponse } from '@extension-base/services/pools-service/types';
import type { StakingParamsResponse } from '@extension-base/services/staking-service/types';
import type { PolkamarktSnapshot } from '@/defi/polkamarkt/types';
import { parseActivity, parseClaimable } from '@/defi/polkamarkt/contract';
import { loadPositionDashboard } from '@/defi/positionDashboard';

const emptyMarkets = {
  positions: [],
  claimable: [],
  markets: [],
  collateral: 'KUSD',
  indexerStale: false,
} as unknown as PolkamarktSnapshot;
const sources = () => ({
  staking: vi.fn<() => Promise<StakingParamsResponse>>().mockResolvedValue([]),
  stakingSymbol: () => 'XOR',
  pools: vi.fn<() => Promise<PoolsParamsResponse>>().mockResolvedValue([]),
  farming: vi
    .fn<() => Promise<DemeterPoolsResponse>>()
    .mockResolvedValue({ available: true, pools: [] } as unknown as DemeterPoolsResponse),
  markets: vi.fn<() => Promise<PolkamarktSnapshot>>().mockResolvedValue(emptyMarkets),
});

describe('position dashboard', () => {
  it('only reports an empty wallet after all providers answer successfully', async () => {
    await expect(loadPositionDashboard(sources())).resolves.toEqual({ rows: [], status: 'ready' });
    const partial = sources();
    partial.staking.mockRejectedValue(new Error('offline'));
    await expect(loadPositionDashboard(partial)).resolves.toEqual({ rows: [], status: 'partial' });
  });

  it('preserves funded rows and units when another provider fails', async () => {
    const request = sources();
    request.staking.mockResolvedValue([
      { network: 'sora mainnet', totalStake: '5.25' },
      { network: 'sora test', totalStake: '0' },
    ] as StakingParamsResponse);
    request.farming.mockRejectedValue(new Error('offline'));
    const result = await loadPositionDashboard(request);
    expect(result.status).toBe('partial');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].values).toEqual([{ label: 'ux.staking', value: '5.25 XOR' }]);
    expect(result.rows[0].route).toEqual({ name: 'MyStake', params: { network: 'sora mainnet' } });
  });

  it('keeps pool identities and distinguishes LP tokens from rewards', async () => {
    const request = sources();
    request.pools.mockResolvedValue([
      {
        network: 'sora mainnet',
        isMyPool: true,
        asset1: { name: 'XOR', pooledBalance: '12', tokenBalance: '0', assetKey: 'xor-key' },
        asset2: { name: 'VAL', pooledBalance: '3', tokenBalance: '0', assetKey: 'val-key' },
      },
    ] as PoolsParamsResponse);
    request.farming.mockResolvedValue({
      available: true,
      pools: [
        {
          key: 'farm-key',
          isFarm: true,
          pooledTokens: '0',
          earnedRewards: '0.25',
          baseAsset: { symbol: 'XOR' },
          poolAsset: { symbol: 'VAL' },
          rewardAsset: { symbol: 'PSWAP' },
        },
      ],
    } as DemeterPoolsResponse);
    const { rows } = await loadPositionDashboard(request);
    expect(rows).toHaveLength(2);
    expect(rows[0].values[0].value).toBe('12 XOR · 3 VAL');
    expect(rows[0].route.query).toEqual({ asset1Key: 'xor-key', asset2Key: 'val-key' });
    expect(rows[1].title).toBe('XOR / VAL');
    expect(rows[1].values).toEqual([
      { label: 'ux.liquidityTokens', value: '0' },
      { label: 'ux.rewards', value: '0.25 PSWAP' },
    ]);
  });

  it('shows claim-only holdings once per market and marks stale results incomplete', async () => {
    const request = sources();
    request.markets.mockResolvedValue({
      ...emptyMarkets,
      indexerStale: true,
      markets: [{ id: '7', title: 'Market seven' }],
      claimable: [
        {
          marketId: '7',
          yesShares: '8000000000000000000',
          noShares: '0',
          claimablePayout: '0',
          traderPayout: '4000000000000000000',
          creatorFees: '1000000000000000000',
          isCreator: true,
        },
      ],
    } as PolkamarktSnapshot);
    const result = await loadPositionDashboard(request);
    expect(result.status).toBe('partial');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].values.map((item) => item.value)).toEqual(['8 YES', '4 KUSD', '1 KUSD']);
    expect(result.rows[0].route.params).toEqual({ marketId: '7' });
  });

  it('uses exact human units for indexed and runtime holdings without duplicating an outcome', async () => {
    const request = sources();
    const { indexerResponse, runtimeClaimable } = fixture.accountActivity;
    const position = parseActivity(indexerResponse).positions[0];
    const claim = parseClaimable(runtimeClaimable, 'cnTrader', '7')!;
    request.markets.mockResolvedValue({
      ...emptyMarkets,
      positions: [
        { ...position, yesShares: position.shares },
        { ...position, marketId: '8', claimablePayout: '1' },
      ],
      claimable: [{ ...claim, noShares: '1' }],
    });
    const { rows, status } = await loadPositionDashboard(request);
    expect(status).toBe('ready');
    expect(rows.map((row) => row.values.map(({ value }) => value))).toEqual([
      ['1.800000000000000002 YES', '0.000000000000000001 NO', '2.2 KUSD', '0.005 KUSD'],
      ['1.800000000000000002 YES', '0.000000000000000001 KUSD'],
    ]);
  });

  it('omits stale indexed payouts and fees belonging to another creator', async () => {
    const request = sources();
    const claim = parseClaimable(fixture.accountActivity.runtimeClaimable, 'cnTrader', '7')!;
    request.markets.mockResolvedValue({
      ...emptyMarkets,
      positions: [{ id: 'p', marketId: '7', claimablePayout: '10', isCreator: false }],
      claimable: [{ ...claim, isCreator: false, traderPayout: '0', claimablePayout: '0', yesShares: '0' }],
    });
    await expect(loadPositionDashboard(request)).resolves.toEqual({ rows: [], status: 'ready' });
  });

  it('retains the other sources and skips invalid store updates after malformed responses', async () => {
    const request = sources();
    const onPools = vi.fn();
    const onStaking = vi.fn();
    request.staking.mockResolvedValue([{ network: 'sora mainnet', totalStake: '2' }] as StakingParamsResponse);
    request.pools.mockResolvedValue([null] as never);
    request.markets.mockResolvedValue(null as never);
    const result = await loadPositionDashboard({ ...request, onPools, onStaking });
    expect(result.status).toBe('partial');
    expect(result.rows.map(({ id }) => id)).toEqual(['staking:sora mainnet']);
    expect(onPools).not.toHaveBeenCalled();
    expect(onStaking).toHaveBeenCalledWith([{ network: 'sora mainnet', totalStake: '2' }]);
  });

  it('does not infer an empty wallet from malformed balances or catalogs', async () => {
    const request = sources();
    request.staking.mockResolvedValue([{ network: 'sora mainnet', totalStake: 'NaN' }] as StakingParamsResponse);
    request.pools.mockResolvedValue(undefined as never);
    request.markets.mockResolvedValue({ ...emptyMarkets, positions: null } as never);
    request.farming.mockResolvedValue({ available: true, pools: [{ earnedRewards: '-1', pooledTokens: '0' }] } as never);
    await expect(loadPositionDashboard(request)).resolves.toEqual({ rows: [], status: 'unavailable' });
  });

  it('keeps malformed market balances from becoming a confirmed zero', async () => {
    const request = sources();
    request.markets.mockResolvedValue({
      ...emptyMarkets,
      positions: [{ id: 'p', marketId: '7', shares: 'unavailable', isCreator: false }],
    });
    await expect(loadPositionDashboard(request)).resolves.toEqual({ rows: [], status: 'partial' });
  });

  it('bounds unresponsive providers and leaves an unavailable retry state', async () => {
    vi.useFakeTimers();
    try {
      const never = () => new Promise<never>(() => {});
      const pending = loadPositionDashboard({ staking: never, pools: never, farming: never, markets: never });
      await vi.advanceTimersByTimeAsync(20000);
      await expect(pending).resolves.toEqual({ rows: [], status: 'unavailable' });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
