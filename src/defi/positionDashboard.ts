import type { StakingParamsResponse } from '@extension-base/services/staking-service/types';
import type { DemeterPoolsResponse, PoolsParamsResponse } from '@extension-base/services/pools-service/types';
import type { PolkamarktSnapshot } from '@/defi/polkamarkt/types';
import { fromCodecAmount, maxCodecAmount, positionShares } from '@/defi/polkamarkt/contract';

export type PositionRow = {
  id: string;
  title: string;
  network: string;
  values: { label: string; value: string }[];
  route: { name: string; params?: Record<string, string>; query?: Record<string, string> };
};
export type PositionDashboard = {
  rows: PositionRow[];
  status: 'ready' | 'partial' | 'unavailable';
};
type Sources = {
  staking: () => Promise<StakingParamsResponse>;
  pools: () => Promise<PoolsParamsResponse>;
  farming: () => Promise<DemeterPoolsResponse>;
  markets: () => Promise<PolkamarktSnapshot>;
  onStaking?: (value: StakingParamsResponse) => void;
  onPools?: (value: PoolsParamsResponse) => void;
  stakingSymbol?: (network: string) => string;
};

function amount(value: string): string {
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value)) throw new Error('Invalid position amount');
  return value;
}

function positive(value: string): boolean {
  return /[1-9]/.test(amount(value));
}

function requireFields(...fields: string[]) {
  if (fields.some((value) => typeof value !== 'string' || !value.trim())) throw new Error('Missing position details');
}

// Bound provider waits so a failed connection always leaves the user a retry path.
async function bounded<T>(request: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(request),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Position request timed out')), 20000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function stakingRows(staking: StakingParamsResponse, symbol?: Sources['stakingSymbol']): PositionRow[] {
  const rows: PositionRow[] = [];
  for (const position of staking) {
    requireFields(position.network);
    if (!positive(position.totalStake)) continue;
    rows.push({
      id: `staking:${position.network}`,
      title: position.network,
      network: position.network,
      values: [
        {
          label: 'ux.staking',
          value: `${position.totalStake} ${symbol?.(position.network) ?? ''}`.trim(),
        },
      ],
      route: { name: 'MyStake', params: { network: position.network } },
    });
  }
  return rows;
}

function poolRows(pools: PoolsParamsResponse): PositionRow[] {
  const rows: PositionRow[] = [];
  for (const pool of pools) {
    if (typeof pool.isMyPool !== 'boolean') throw new Error('Missing pool ownership');
    requireFields(pool.network, pool.asset1.name, pool.asset1.assetKey, pool.asset2.name, pool.asset2.assetKey);
    const first = amount(pool.asset1.pooledBalance ?? pool.asset1.tokenBalance);
    const second = amount(pool.asset2.pooledBalance ?? pool.asset2.tokenBalance);
    if (!pool.isMyPool) continue;
    rows.push({
      id: `pool:${pool.network}:${pool.asset1.assetKey}:${pool.asset2.assetKey}`,
      title: `${pool.asset1.name} / ${pool.asset2.name}`,
      network: pool.network,
      values: [
        {
          label: 'ux.deposited',
          value: `${first} ${pool.asset1.name} · ${second} ${pool.asset2.name}`,
        },
      ],
      route: {
        name: 'PoolDetails',
        params: { poolName: `${pool.asset1.name}-${pool.asset2.name}` },
        query: { asset1Key: pool.asset1.assetKey, asset2Key: pool.asset2.assetKey },
      },
    });
  }
  return rows;
}

function farmRows(farming: DemeterPoolsResponse): PositionRow[] {
  if (farming.available !== true || !Array.isArray(farming.pools)) throw new Error('Farming unavailable');
  const rows: PositionRow[] = [];
  for (const pool of farming.pools) {
    const deposited = positive(pool.pooledTokens);
    const rewarded = positive(pool.earnedRewards);
    if (!deposited && !rewarded) continue;
    requireFields(pool.key, pool.poolAsset.symbol, pool.rewardAsset.symbol);
    if (pool.isFarm) requireFields(pool.baseAsset.symbol);
    rows.push({
      id: `farm:${pool.key}`,
      title: pool.isFarm ? `${pool.baseAsset.symbol} / ${pool.poolAsset.symbol}` : pool.poolAsset.symbol,
      network: 'SORA',
      values: [
        {
          label: pool.isFarm ? 'ux.liquidityTokens' : 'ux.deposited',
          value: pool.isFarm ? pool.pooledTokens : `${pool.pooledTokens} ${pool.poolAsset.symbol}`,
        },
        { label: 'ux.rewards', value: `${pool.earnedRewards} ${pool.rewardAsset.symbol}` },
      ],
      route: { name: 'Farming', query: { position: pool.key } },
    });
  }
  return rows;
}

function marketRows(snapshot: PolkamarktSnapshot): PositionRow[] {
  const rows: PositionRow[] = [];
  if (![snapshot.positions, snapshot.claimable, snapshot.markets].every(Array.isArray)) {
    throw new Error('Invalid market catalog');
  }
  const balances = [
    ...snapshot.positions.flatMap((p) => [p.shares, p.yesShares, p.noShares, p.claimablePayout]),
    ...snapshot.claimable.flatMap((c) => [c.yesShares, c.noShares, c.claimablePayout, c.traderPayout, c.creatorFees]),
  ];
  if (balances.some((value) => value !== undefined && (typeof value !== 'string' || !/^\d+(?:\.0+)?$/.test(value)))) {
    throw new Error('Invalid market balance');
  }
  const ids = new Set([...snapshot.positions, ...snapshot.claimable].map(({ marketId }) => marketId));
  for (const id of ids) {
    requireFields(id);
    const positions = snapshot.positions.filter((p) => p.marketId === id);
    const claim = snapshot.claimable.find((p) => p.marketId === id);
    const values: PositionRow['values'] = [];
    // A runtime response replaces its indexed balances, including a zero after a claim.
    for (const position of claim ? [claim] : positions) {
      for (const { amount, outcome } of positionShares(position)) {
        values.push({ label: 'ux.shares', value: `${fromCodecAmount(amount)} ${outcome ?? ''}`.trim() });
      }
    }
    const payout = claim
      ? maxCodecAmount(claim.claimablePayout, claim.traderPayout)
      : maxCodecAmount(...positions.map((position) => position.claimablePayout));
    if (positive(payout)) values.push({ label: 'ux.claimable', value: `${fromCodecAmount(payout)} KUSD` });
    const fees = claim?.isCreator ? maxCodecAmount(claim.creatorFees) : '0';
    if (positive(fees)) {
      values.push({ label: 'ux.claimable', value: `${fromCodecAmount(fees)} KUSD` });
    }
    if (!values.length) continue;
    rows.push({
      id: `market:${id}`,
      title: snapshot.markets.find((m) => m.id === id)?.title || positions[0]?.marketTitle || `#${id}`,
      network: 'SORA',
      values,
      route: { name: 'Polkamarkt', params: { marketId: id } },
    });
  }
  return rows;
}

export async function loadPositionDashboard(sources: Sources): Promise<PositionDashboard> {
  // Convert inside each provider's promise. A bad catalog must not discard unrelated results.
  // Publish only after the bounded read succeeds, so late responses cannot populate stores.
  const results = await Promise.allSettled([
    bounded(sources.staking).then((staking) => {
      if (!Array.isArray(staking)) throw new Error('Staking unavailable');
      const rows = stakingRows(staking, sources.stakingSymbol);
      sources.onStaking?.(staking);
      return { rows };
    }),
    bounded(sources.pools).then((pools) => {
      if (!Array.isArray(pools)) throw new Error('Pools unavailable');
      const rows = poolRows(pools);
      sources.onPools?.(pools);
      return { rows };
    }),
    bounded(sources.farming).then((farming) => ({ rows: farmRows(farming) })),
    bounded(sources.markets).then((snapshot) => ({ rows: marketRows(snapshot), stale: snapshot.indexerStale })),
  ]);
  const rows: PositionRow[] = [];
  let available = 0;
  let stale = false;
  for (const result of results) {
    if (result.status === 'rejected') continue;
    available++;
    rows.push(...result.value.rows);
    if ('stale' in result.value && result.value.stale) stale = true;
  }
  return { rows, status: available === 0 ? 'unavailable' : available < results.length || stale ? 'partial' : 'ready' };
}
