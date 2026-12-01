import type { NetworkJson } from '@extension-base/types';
import type { SolanaRpcNetwork } from '@extension-base/services/solana-rpc-service';
import { UNIVERSAL_WALLET_SOLANA_RPC_FAILOVER_ENDPOINTS } from '@/consts/solanaRpc';

/**
 * Whether an address can serve as a Solana JSON-RPC node: https, or plain http on this machine for a local validator.
 * Credentials embedded in the address are refused (a browser will not send them); a provider's key belongs in the
 * path or the query string, which are kept.
 */
export function isUsableSolanaRpcUrl(value: string): boolean {
  try {
    const url = new URL(value);

    if (url.username !== '' || url.password !== '') return false;

    return url.protocol === 'https:' || (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'));
  } catch {
    return false;
  }
}

export function getSolanaNetworkKind(network: NetworkJson | undefined): SolanaRpcNetwork {
  if (network?.ecosystem !== 'solana') throw new Error('unsupported_solana_network');

  const descriptor = [network.name, network.key, network.chainId, ...(network.options ?? [])].join(' ').toLowerCase();

  return descriptor.includes('devnet') || descriptor.includes('testnet') ? 'devnet' : 'mainnet';
}

/**
 * The node the user selected first, then their custom nodes, the registry
 * nodes and the built-in public mainnet (or devnet) nodes, so one unavailable
 * node never blocks balances or a send. The node screen stores the chosen
 * node's address as the current provider; a state that has never been touched
 * names a provider key instead.
 */
export function getSolanaRpcUrls(network: NetworkJson): string[] {
  const { currentProvider } = network;
  const nodes = [...(network.customNodes ?? []), ...(network.nodes ?? [])].map(({ url }) => url);
  // An address that is no longer listed (a deleted custom node) is not trusted with balances or a signed transaction.
  const selected =
    network.providers?.[currentProvider] ??
    network.customProviders?.[currentProvider] ??
    (nodes.includes(currentProvider) ? currentProvider : undefined);
  const candidates = [selected, ...nodes, ...UNIVERSAL_WALLET_SOLANA_RPC_FAILOVER_ENDPOINTS[getSolanaNetworkKind(network)]];

  return [...new Set(candidates.filter((url): url is string => typeof url === 'string' && isUsableSolanaRpcUrl(url)))];
}
