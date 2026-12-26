import type { NetworkJson } from '@extension-base/types';
import { TON_ID } from '@/consts/currencies';

export const TONSWAP_TESTNET_ORIGIN = 'https://test.tonswap.org';
export const TONSWAP_TESTNET_URL = `${TONSWAP_TESTNET_ORIGIN}/swap`;

// Both TON networks use the same asset id. Only the registry's testnet row can offer this route.
export function supportsTonSwap(network: NetworkJson | undefined): boolean {
  return !!network && network.chainId === 'ton:testnet' && network.ecosystem === 'ton' &&
    !network.disabled && network.options?.includes('testnet') === true &&
    network.assets.some((asset) => asset.id === TON_ID && asset.isNative && asset.precision === 9);
}

export function openTonSwap(): void {
  window.open(TONSWAP_TESTNET_URL, '_blank', 'noopener,noreferrer');
}
