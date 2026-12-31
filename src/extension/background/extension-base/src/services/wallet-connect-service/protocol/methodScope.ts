import { walletConnectNamespaceMethods, WALLET_CONNECT_EIP155_NAMESPACE } from '../consts';
import type { WcProposal, WcProposalNamespace, WcProposalNamespaces, WcSessionNamespace, WcSessionNamespaces } from './types';

type Proposal = Pick<WcProposal, 'requiredNamespaces' | 'optionalNamespaces'>;

// A chain-keyed entry applies only to the key itself, even when the chains field is absent.
export function proposalChains(key: string, entry: WcProposalNamespace): string[] {
  if (key.includes(':')) {
    if (entry.chains && (entry.chains.length !== 1 || entry.chains[0] !== key)) return [];
    return [key];
  }
  return entry.chains ?? [];
}

export function scopesForChain(scopes: WcProposalNamespaces, chain: string): WcProposalNamespace[] {
  const family = chain.split(':')[0];
  return [family, chain].flatMap((key) => {
    const scope = scopes[key];
    return scope && proposalChains(key, scope).includes(chain) ? [scope] : [];
  });
}

// Older providers require these network RPC names at settlement. They never authorize a signature.
const networkMethods = ['wallet_switchEthereumChain', 'wallet_addEthereumChain'];

export function requestedMethods(proposal: Proposal, chain: string): Set<string> {
  const family = chain.split(':')[0];
  const supported = walletConnectNamespaceMethods(family);
  const required = scopesForChain(proposal.requiredNamespaces ?? {}, chain).flatMap((entry) => entry.methods);
  const optional = scopesForChain(proposal.optionalNamespaces ?? {}, chain).flatMap((entry) => entry.methods);
  const requested = new Set([...required, ...optional]);
  const allowed = new Set(supported.filter((method) => requested.has(method)));
  if (family === WALLET_CONNECT_EIP155_NAMESPACE) {
    for (const method of required) if (networkMethods.includes(method)) allowed.add(method);
  }
  return allowed;
}

export function chainsOf(grant: WcSessionNamespace): string[] {
  return [...new Set([...(grant.chains ?? []), ...grant.accounts.map((account) => account.split(':').slice(0, 2).join(':'))])];
}

// Check the original proposal at the protocol boundary, independently of the source of the approval.
export function methodsWereRequested(proposal: Proposal, namespaces: WcSessionNamespaces): boolean {
  return Object.entries(namespaces).every(([key, grant]) => {
    const chains = chainsOf(grant);
    return chains.length > 0 && chains.every((chain) => {
      if (key !== chain && key !== chain.split(':')[0]) return false;
      const allowed = requestedMethods(proposal, chain);
      return grant.methods.every((method) => allowed.has(method));
    });
  });
}

function sameNames(left: string[], right: string[]): boolean {
  const names = new Set(left);
  return names.size === new Set(right).size && right.every((item) => names.has(item));
}

// A namespace grants its methods on every listed chain. Only coalesce identical scopes.
export function groupGrants(grants: Map<string, WcSessionNamespace>): WcSessionNamespaces {
  const families = new Map<string, string[]>();
  for (const chain of grants.keys()) {
    const family = chain.split(':')[0];
    if (!families.has(family)) families.set(family, []);
    families.get(family)!.push(chain);
  }
  const result: WcSessionNamespaces = {};
  for (const [family, chains] of families) {
    const entries = chains.map((chain) => grants.get(chain)!);
    const first = entries[0];
    if (entries.every((entry) => sameNames(entry.methods, first.methods) && sameNames(entry.events, first.events))) {
      result[family] = { ...first, chains, accounts: entries.flatMap((entry) => entry.accounts) };
    } else {
      for (const chain of chains) result[chain] = grants.get(chain)!;
    }
  }
  return result;
}

export function permitsMethod(namespaces: WcSessionNamespaces, chain: string, method: string): boolean {
  const grant = namespaces[chain] ?? namespaces[chain.split(':')[0]];
  return !!grant && grant.methods.includes(method) && (!grant.chains || grant.chains.includes(chain)) &&
    grant.accounts.some((account) => account.startsWith(chain + ':'));
}
