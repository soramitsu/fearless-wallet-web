import { REVIEWED_CHAIN_IDS } from '@/cross-chain/reviewedRoutes';

const chain = REVIEWED_CHAIN_IDS;

/**
 * RPC hosts a cross-chain quote may use, per chain: the chains of the reviewed runtime table and the destinations of
 * the bundled routes, each with its production registry's RPC hosts verified on 2026-11-19.
 *
 * The remote registry chooses which node the wallet connects to, and that node supplies the metadata that encodes the
 * call, the balances and nonce, the dry run, the destination's existential deposit and the transaction status. A
 * quote is therefore refused on any other host (including a custom node), until a release adds it here.
 */
export const REVIEWED_RPC_HOSTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  [chain.polkadot]: Object.freeze([
    'rpc.polkadot.io',
    'rpc-polkadot.luckyfriday.io',
    'polkadot-rpc.n.dwellir.com',
  ]),
  [chain.kusama]: Object.freeze([
    'kusama-rpc.polkadot.io',
    'rpc-kusama.luckyfriday.io',
    'kusama-rpc.n.dwellir.com',
  ]),
  [chain.polkadotAssetHub]: Object.freeze([
    'polkadot-asset-hub-rpc.polkadot.io',
    'rpc-asset-hub-polkadot.luckyfriday.io',
    'dot-rpc.stakeworld.io',
    'asset-hub-polkadot-rpc.n.dwellir.com',
  ]),
  [chain.kusamaAssetHub]: Object.freeze([
    'kusama-asset-hub-rpc.polkadot.io',
    'rpc-asset-hub-kusama.luckyfriday.io',
    'ksm-rpc.stakeworld.io',
    'asset-hub-kusama-rpc.n.dwellir.com',
  ]),
  [chain.liberland]: Object.freeze(['mainnet.liberland.org', 'liberland-rpc.n.dwellir.com']),
  [chain.sora]: Object.freeze(['ws.mof.sora.org', 'mof2.sora.org']),
  [chain.acala]: Object.freeze([
    'acala-rpc-0.aca-api.network',
    'acala-rpc-1.aca-api.network',
    'acala-rpc-3.aca-api.network',
  ]),
  [chain.astar]: Object.freeze(['rpc.astar.network', 'astar-rpc.n.dwellir.com']),
});

/** The endpoint a polkadot-js API talks to. polkadot-js keeps its provider on the protected `_rpcCore`. */
export function connectedRpcEndpoint(api: unknown): string | undefined {
  const endpoint = (api as { _rpcCore?: { provider?: { endpoint?: unknown } } } | null | undefined)?._rpcCore?.provider
    ?.endpoint;

  return typeof endpoint === 'string' ? endpoint : undefined;
}

/** Throws unless the API is connected over wss:// to a reviewed host of that chain, on the default port. */
export function assertReviewedRpcEndpoint(
  chainId: string,
  api: unknown,
  hosts: Readonly<Record<string, readonly string[]>> = REVIEWED_RPC_HOSTS
): void {
  let endpoint: URL | undefined;
  try {
    endpoint = new URL(connectedRpcEndpoint(api) ?? '');
  } catch {
    endpoint = undefined;
  }

  if (
    !endpoint ||
    endpoint.protocol !== 'wss:' ||
    endpoint.username ||
    endpoint.password ||
    endpoint.port ||
    !hosts[chainId]?.includes(endpoint.hostname.toLowerCase())
  ) {
    throw new Error('cross_chain_rpc_endpoint_not_reviewed');
  }
}
