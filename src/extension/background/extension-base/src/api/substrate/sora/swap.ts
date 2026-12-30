import { getAssetOptions } from '@extension-base/api/substrate';
import { getSoraAsset } from '.';
import type State from '@extension-base/background/handlers/State';
import type { CreateSwapResult } from '@extension-base/api/types/swaps';
import type { SwapOptions } from '@/interfaces';
import { DexId } from '@/sora/types';
import { type Api, FPNumber } from '@/sora';
import { LIQUID_SOURCE_FOR_MARKET } from '@/consts/currencies';
import { SORA_NETWORK_NAME } from '@/consts/sora';

function checkedAmount(value: string | undefined, decimals: number): FPNumber {
  if (typeof value !== 'string' || !/^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value) ||
      (value.split('.')[1]?.replace(/0+$/u, '').length ?? 0) > decimals) {
    throw new Error('Invalid SORA amount or asset precision');
  }
  const amount = new FPNumber(value, decimals);
  if (!amount.gt(0) || !amount.isFinity()) throw new Error('Amount must be positive');
  return amount;
}

function exchangeRate(numerator: string, denominator: string) {
  // A rate can be fractional even when neither asset has fractional units.
  return new FPNumber(numerator, 80).div(denominator).format(18);
}

/**
 * Create swap extrinsic
 * @param {Partial<SwapOptions>} options
 * @returns {Promise<CreateSwapResult>}
 */
export async function createSwap(
  options: Partial<SwapOptions>,
  api: Api<void>,
  state: State
): Promise<CreateSwapResult> {
  const { assetAId, assetBId, isExchangeB, amountA, amountB, slippage, marketType } = options;
  const currentAccount = state.currentAccount;

  const tokenBalanceA = state.balanceService
    .getAccountBalance(currentAccount!.address)
    .find(({ groupId }) => groupId === assetAId);

  const tokenBalanceB = state.balanceService
    .getAccountBalance(currentAccount!.address)
    .find(({ groupId }) => groupId === assetBId);

  const aId = tokenBalanceA?.balances.find(({ name }) => name.toLowerCase() === SORA_NETWORK_NAME);
  const bId = tokenBalanceB?.balances.find(({ name }) => name.toLowerCase() === SORA_NETWORK_NAME);

  const assetAAddress = getAssetOptions(aId!.id, state.networkService.assetsMap) as string;
  const assetBAddress = getAssetOptions(bId!.id, state.networkService.assetsMap) as string;

  const liquiditySource = LIQUID_SOURCE_FOR_MARKET[marketType!];

  const assetA = getSoraAsset({ assetId: assetAId!, tokenBalance: tokenBalanceA!, network: SORA_NETWORK_NAME });
  const assetB = getSoraAsset({ assetId: assetBId!, tokenBalance: tokenBalanceB!, network: SORA_NETWORK_NAME });

  if (assetAAddress.toLowerCase() !== assetA.address.toLowerCase() ||
      assetBAddress.toLowerCase() !== assetB.address.toLowerCase() ||
      assetAAddress.toLowerCase() === assetBAddress.toLowerCase()) {
    throw new Error('The selected SORA asset identity changed.');
  }

  const amountWithDirection = isExchangeB
    ? checkedAmount(amountB, assetB.decimals).toString()
    : checkedAmount(amountA, assetA.decimals).toString();

  // A market can have no route or return an RPC error while another public DEX has liquidity.
  // Keep the amount, route and DEX together through both preview and execution.
  const dexIds = api.dex.ids.size
    ? [...new Set(api.dex.ids.values())].sort((a, b) => a - b)
    : [DexId.XOR, DexId.XSTUSD];
  const quoteDecimals = isExchangeB ? assetA.decimals : assetB.decimals;
  const quotes = await Promise.allSettled(dexIds.map(async (dexId) => {
    const quote = await api.swap.getResultFromDexRpc(
      assetAAddress, assetBAddress, amountWithDirection, isExchangeB, liquiditySource, true, dexId
    );
    return { dexId, amount: FPNumber.fromCodecValue(quote.amount, quoteDecimals), route: quote.route };
  }));

  let best: { dexId: number; amount: FPNumber; route: string[] } | undefined;
  for (const result of quotes) {
    if (result.status !== 'fulfilled') continue;
    const candidate = result.value;
    if (!candidate.amount.isFinity() || !candidate.amount.gt(0)) continue;
    if (!best || (isExchangeB ? candidate.amount.lt(best.amount) : candidate.amount.gt(best.amount))) best = candidate;
  }
  if (!best) throw new Error('No SORA quote available for this pair and amount');

  const expectedAmount = best.amount;
  const route = best.route.map((item) => {
    const asset = state.networkService.assetsMap.find(({ currencyId }) => currencyId === item);
    return asset?.symbol.toUpperCase() ?? item;
  }).join(' > ');

  const input = isExchangeB ? expectedAmount.toString() : amountWithDirection;
  const output = isExchangeB ? amountWithDirection : expectedAmount.toString();
  const limit = api.swap.getMinMaxValue(assetA, assetB, input, output, Boolean(isExchangeB), slippage!);

  return {
    amountA: input,
    amountB: output,
    AToB: exchangeRate(output, input),
    BToA: exchangeRate(input, output),
    minMaxValue: FPNumber.fromCodecValue(limit, quoteDecimals).toString(),
    route,
    swapOptions: {
      ...options,
      assetA,
      assetB,
      swapDexId: best.dexId,
      amountA: input,
      amountB: output,
    } as SwapOptions,
  };
}

/** Refresh availability without replacing the amounts the user confirmed. */
export async function prepareSwapExecution(
  options: Pick<SwapOptions, 'assetA' | 'assetB' | 'amountA' | 'amountB' | 'isExchangeB' | 'slippage'> & Partial<SwapOptions>,
  api: Api<void>,
  state: State
): Promise<{ swapOptions: SwapOptions; maximumSourceAmount: string }> {
  const approved = { ...options };
  const quote = await createSwap(approved, api, state);
  const { assetA, assetB } = quote.swapOptions;
  // A token group can still exist after a registry refresh replaces its SORA asset.
  if (assetA.address !== approved.assetA?.address || assetA.decimals !== approved.assetA.decimals ||
      assetB.address !== approved.assetB?.address || assetB.decimals !== approved.assetB.decimals) {
    throw new Error('The selected SORA asset identity changed.');
  }
  const input = checkedAmount(approved.amountA, assetA.decimals);
  const output = checkedAmount(approved.amountB, assetB.decimals);
  const limit = FPNumber.fromCodecValue(
    api.swap.getMinMaxValue(assetA, assetB, approved.amountA, approved.amountB, approved.isExchangeB, approved.slippage),
    approved.isExchangeB ? assetA.decimals : assetB.decimals
  );
  const refreshed = new FPNumber(approved.isExchangeB ? quote.amountA : quote.amountB, limit.precision);
  if (!limit.isFinity() || !limit.gt(0) || !refreshed.isFinity() || !refreshed.gt(0)) {
    throw new Error('Refresh the SORA quote before confirming');
  }
  if (approved.isExchangeB ? refreshed.gt(limit) : refreshed.lt(limit)) {
    throw new Error('The SORA quote moved beyond your confirmed slippage');
  }

  return {
    swapOptions: { ...quote.swapOptions, amountA: input.toString(), amountB: output.toString() },
    // Fixed-output swaps may spend up to the approved cap; reserve fees on top.
    maximumSourceAmount: approved.isExchangeB ? limit.toString() : input.toString(),
  };
}
