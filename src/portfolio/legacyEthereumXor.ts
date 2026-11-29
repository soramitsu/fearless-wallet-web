import type { NetworkJson } from '@extension-base/types';

/** Older installations cached this retired ERC-20 as XOR. Its holdings still belong to its original contract. */
export function labelLegacyEthereumXor<T extends { id: string; symbol: string }>(
  network: Pick<NetworkJson, 'ecosystem' | 'chainId'> | undefined,
  asset: T
): T {
  if (
    network?.ecosystem !== 'ethereum' ||
    network.chainId !== '1' ||
    asset.id.toLowerCase() !== '0x40fd72257597aa14c7231a7b1aaa29fce868f677'
  ) return asset;

  return { ...asset, symbol: 'xor (legacy)', priceId: '', priceAssetKey: undefined, priceProvider: undefined };
}
