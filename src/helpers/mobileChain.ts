import type { NetworkJson } from '@extension-base/types';

// WalletConnect stores the complete EIP-155 ID or the first 32 hex characters
// of a Substrate genesis hash. Legacy records can also contain the full hash.
export function mobileChainMatches(network: Pick<NetworkJson, 'chainId'> | undefined, chains: readonly string[]): boolean {
  const id = String(network?.chainId ?? '');
  if (!id || !Array.isArray(chains)) return false;
  if (chains.includes(id)) return true;
  const hash = id.replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) return false;
  return chains.some((chain) => {
    if (typeof chain !== 'string') return false;
    const value = chain.replace(/^0x/i, '').toLowerCase();
    return value === hash || value === hash.slice(0, 32);
  });
}
