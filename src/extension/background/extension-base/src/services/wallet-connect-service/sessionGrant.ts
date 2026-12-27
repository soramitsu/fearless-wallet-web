import { WALLET_CONNECT_EIP155_NAMESPACE } from './consts';
import { groupGrants, proposalChains, requestedMethods, scopesForChain } from './protocol/methodScope';
import { isSupportWalletConnectChain, isSupportWalletConnectNamespace } from './utils';
import type { WcProposal, WcSessionNamespace, WcSessionNamespaces } from './protocol/types';
import type { NetworkJson } from '@extension-base/types';

// The review and settlement share this calculation. An optional method applies only to its own networks.
export function walletConnectGrant(
  { requiredNamespaces, optionalNamespaces }: Pick<WcProposal, 'requiredNamespaces' | 'optionalNamespaces'>,
  networks: Record<string, NetworkJson>,
  ethereumAddress: string,
  substrateAddress: () => string
): { namespaces: WcSessionNamespaces } | { error: 'UNSUPPORTED_CHAINS' | 'UNSUPPORTED_NAMESPACE_KEY' | 'UNSUPPORTED_METHODS' } {
  const chains = new Set<string>();
  for (const [scopes, required] of [[requiredNamespaces, true], [optionalNamespaces, false]] as const) {
    for (const [key, scope] of Object.entries(scopes)) {
      const family = key.split(':')[0];
      if (!isSupportWalletConnectNamespace(family)) {
        if (required) return { error: 'UNSUPPORTED_NAMESPACE_KEY' };
        continue;
      }
      const ids = proposalChains(key, scope);
      if (!ids.length && required) return { error: 'UNSUPPORTED_CHAINS' };
      for (const id of ids) {
        if (id.split(':')[0] === family && isSupportWalletConnectChain(id, networks)) chains.add(id);
        else if (required) return { error: 'UNSUPPORTED_CHAINS' };
      }
    }
  }
  if (!chains.size) return { error: 'UNSUPPORTED_CHAINS' };

  const grants = new Map<string, WcSessionNamespace>();
  for (const chain of chains) {
    const family = chain.split(':')[0];
    const required = scopesForChain(requiredNamespaces, chain);
    const optional = scopesForChain(optionalNamespaces, chain);
    const allowed = requestedMethods({ requiredNamespaces, optionalNamespaces }, chain);
    if (required.some((entry) => entry.methods.some((method) => !allowed.has(method)))) return { error: 'UNSUPPORTED_METHODS' };
    const address = family === WALLET_CONNECT_EIP155_NAMESPACE ? ethereumAddress : substrateAddress();
    const events = [...new Set((required.length ? required : optional).flatMap((entry) => entry.events))];
    grants.set(chain, { accounts: [chain + ':' + address], methods: [...allowed], events, chains: [chain] });
  }
  return { namespaces: groupGrants(grants) };
}
