import type { BalanceItem } from './types';
import type { NetworkJson } from '@extension-base/types';

export interface EvmAssetReview {
  chainId: string;
  id: string;
  precision: number;
  isUtility: boolean;
}

/** Only token-list discoveries can be sent without a corresponding registry entry. */
export function currentEvmAsset(network: NetworkJson, id: string, row: BalanceItem): boolean {
  if (network.ecosystem !== 'ethereum' || row.id !== id || !id) return false;
  if (!Number.isInteger(row.precision) || row.precision < 0 || row.precision > 80) return false;
  const asset = network.assets.find((candidate) => candidate.id.toLowerCase() === id.toLowerCase());

  if (!asset) return row.assetMetadataSource === 'tokenList' && row.type === 'erc20' && !row.isUtility;

  // The native balance reader uses the first utility asset. A conflicting
  // contract tag must never turn a token transfer into a native payment.
  return asset.id === id && !!asset.isUtility === !!row.isUtility && asset.precision === row.precision &&
    (asset.ethereumType === undefined || (asset.ethereumType === 'normal') === !!row.isUtility) &&
    (!row.isUtility || (row.precision === 18 && network.assets.find((candidate) => candidate.isUtility)?.id === id));
}

/** The popup copies these fields from the selected balance at confirmation. */
export function reviewedEvmAsset(
  network: NetworkJson, id: string, row: BalanceItem, review?: EvmAssetReview
): boolean {
  return !!review && !!network.chainId && review.chainId === network.chainId && review.id === id &&
    review.precision === row.precision && review.isUtility === !!row.isUtility && currentEvmAsset(network, id, row);
}
