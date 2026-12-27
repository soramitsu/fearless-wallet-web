import { describe, expect, it } from 'vitest';
import { walletConnectGrant } from '@extension-base/services/wallet-connect-service/sessionGrant';
import { walletConnectNamespaceMethods } from '@extension-base/services/wallet-connect-service/consts';
import { methodsWereRequested, permitsMethod } from '@extension-base/services/wallet-connect-service/protocol/methodScope';
import { coversRequired, requiresReconnect } from '@extension-base/services/wallet-connect-service/protocol/validation';
import type { WcProposalNamespaces } from '@extension-base/services/wallet-connect-service/protocol/types';
import type { NetworkJson } from '@extension-base/types';

const genesis = '91b171bb158e2d3848fa23a9f1c25182';
const dot = 'polkadot:' + genesis;
const networks = {
  ethereum: { chainId: '1' } as NetworkJson,
  polygon: { chainId: '137' } as NetworkJson,
  polkadot: { genesisHash: '0x' + genesis + '10'.repeat(16) } as NetworkJson,
};
const eth = 'eip155:1';
const polygon = 'eip155:137';
const chainScope = (...methods: string[]) => ({ methods, events: [] });
const scope = (chain: string, ...methods: string[]) => ({ chains: [chain], ...chainScope(...methods) });
const grant = (requiredNamespaces: WcProposalNamespaces, optionalNamespaces: WcProposalNamespaces = {}) =>
  walletConnectGrant({ requiredNamespaces, optionalNamespaces }, networks, 'alice', () => 'bob');

describe('WalletConnect method permissions', () => {
  for (const [family, chain, address] of [['eip155', eth, 'alice'], ['polkadot', dot, 'bob']]) {
    const methods = walletConnectNamespaceMethods(family);
    it('grants exactly each subset of ' + family + ' methods, including an empty request', () => {
      for (let mask = 0; mask < 2 ** methods.length; mask++) {
        const subset = methods.filter((_, index) => mask & (1 << index));
        const entry = scope(chain, ...subset);
        const expected = { namespaces: { [family]: { ...entry, accounts: [chain + ':' + address] } } };
        expect(grant({ [family]: entry })).toEqual(expected);
        expect(grant({}, { [family]: scope(chain, ...subset, ...subset, 'unknown') })).toEqual(expected);
      }
    });
  }

  it('combines overlapping required and optional scopes only on the networks that requested them', () => {
    const requiredNamespaces = { eip155: { chains: [eth, polygon], methods: ['personal_sign'], events: [] } };
    const optionalNamespaces = {
      [polygon]: chainScope('eth_signTypedData_v4', 'personal_sign'),
      [eth]: chainScope('eth_sign'),
      eip155: scope('eip155:999', 'eth_sendTransaction'),
    };
    const result = grant(requiredNamespaces, optionalNamespaces);
    if ('error' in result) throw new Error(result.error);
    expect(result.namespaces[eth].methods).toEqual(['personal_sign', 'eth_sign']);
    expect(result.namespaces[polygon].methods).toEqual(['personal_sign', 'eth_signTypedData_v4']);
    expect(coversRequired(requiredNamespaces, result.namespaces)).toBe(true);
    expect(methodsWereRequested({ requiredNamespaces, optionalNamespaces }, result.namespaces)).toBe(true);
    expect(permitsMethod(result.namespaces, polygon, 'eth_sign')).toBe(false);
    expect(permitsMethod(result.namespaces, eth, 'eth_sendTransaction')).toBe(false);
  });

  it('does not borrow a method from another namespace, chain or signing version', () => {
    const mixed = grant(
      { [dot]: chainScope('polkadot_signMessage') },
      { eip155: scope(eth, 'eth_signTypedData_v4', 'polkadot_signTransaction'), polkadot: scope(dot, 'eth_sign') }
    );
    expect(mixed).toEqual({ namespaces: {
      eip155: { ...scope(eth, 'eth_signTypedData_v4'), accounts: [eth + ':alice'] },
      polkadot: { ...scope(dot, 'polkadot_signMessage'), accounts: [dot + ':bob'] },
    } });
    expect(grant({ eip155: scope(eth, 'polkadot_signMessage') })).toEqual({ error: 'UNSUPPORTED_METHODS' });
    expect(grant({ eip155: scope(dot, 'eth_sign') })).toEqual({ error: 'UNSUPPORTED_CHAINS' });
    expect(grant({ [eth]: scope(polygon, 'eth_sign') })).toEqual({ error: 'UNSUPPORTED_CHAINS' });
    expect(grant({ eip155: scope('eip155:1other', 'eth_sign') })).toEqual({ error: 'UNSUPPORTED_CHAINS' });
    expect(methodsWereRequested(
      { requiredNamespaces: { eip155: scope(eth, 'polkadot_signMessage') }, optionalNamespaces: {} },
      { eip155: { ...scope(eth, 'polkadot_signMessage'), accounts: [eth + ':alice'] } }
    )).toBe(false);
  });

  it('blocks the whole legacy grant instead of narrowing each network independently', () => {
    const proposal = {
      requiredNamespaces: { eip155: scope(eth, 'personal_sign', 'eth_sign') },
      optionalNamespaces: { eip155: scope(polygon, 'eth_signTypedData_v4') },
    };
    const approved = {
      eip155: { accounts: [eth + ':alice', polygon + ':bob'], methods: ['personal_sign', 'eth_signTypedData_v4'], events: [] },
    };
    expect(methodsWereRequested(proposal, approved)).toBe(false);
    expect(requiresReconnect({ ...proposal, namespaces: approved })).toBe(true);
    expect(requiresReconnect({ ...proposal, namespaces: approved, scopedPermissions: true })).toBe(true);
    const namespaces = {
      [eth]: { ...scope(eth, 'personal_sign'), accounts: [eth + ':alice'] },
      [polygon]: { ...chainScope('eth_signTypedData_v4'), accounts: [polygon + ':bob'] },
    };
    expect(requiresReconnect({ ...proposal, namespaces })).toBe(false);
    expect(requiresReconnect({ ...proposal, namespaces: { ...namespaces, eip155: namespaces[eth] } })).toBe(true);
    expect(requiresReconnect({ ...proposal, optionalNamespaces: {}, namespaces })).toBe(true);
    const single = { [eth]: namespaces[eth] };
    expect(requiresReconnect({ ...proposal, optionalNamespaces: {}, namespaces: single })).toBe(false);
    expect(requiresReconnect({ ...proposal, optionalNamespaces: undefined as never, namespaces: single })).toBe(true);
    expect(requiresReconnect({ ...proposal, requiredNamespaces: {}, optionalNamespaces: {}, namespaces: single })).toBe(true);
    expect(requiresReconnect({ ...proposal, requiredNamespaces: { [eth]: scope(polygon, 'personal_sign') }, namespaces: single })).toBe(true);
  });

  it('distinguishes a fresh validated grouping from indistinguishable merged legacy history', () => {
    const methods = ['personal_sign', 'eth_sign'];
    const entry = { ...chainScope(...methods), chains: [eth, polygon] };
    const grouped = {
      requiredNamespaces: { eip155: entry },
      optionalNamespaces: {},
      namespaces: { eip155: { ...entry, accounts: [eth + ':alice', polygon + ':bob'] } },
    };
    expect(requiresReconnect(grouped)).toBe(true);
    expect(requiresReconnect({ ...grouped, scopedPermissions: true })).toBe(false);
    const single = { [eth]: { ...chainScope(...methods), accounts: [eth + ':alice'] } };
    expect(requiresReconnect({ ...grouped, namespaces: single })).toBe(true);
    const split = {
      requiredNamespaces: { [eth]: chainScope(methods[0]) },
      optionalNamespaces: { eip155: scope(eth, methods[1]) },
      namespaces: single,
    };
    expect(requiresReconnect(split)).toBe(true);
    expect(requiresReconnect({ ...split, scopedPermissions: true })).toBe(false);
  });
});
