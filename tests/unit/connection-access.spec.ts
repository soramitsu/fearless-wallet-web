import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { walletConnectGrant } from '@extension-base/services/wallet-connect-service/sessionGrant';
import type { NetworkJson } from '@extension-base/types';
import WalletConnectAuthDetails from '@/screens/walletConnect/WalletConnectAuthDetails.vue';

const eth = '0x' + '11'.repeat(20);
const genesis = '91b171bb158e2d3848fa23a9f1c25182';
const dot = 'polkadot:' + genesis;
const networks = {
  ethereum: { chainId: '1', name: 'Ethereum' } as NetworkJson,
  polygon: { chainId: '137', name: 'Polygon' } as NetworkJson,
  polkadot: { genesisHash: '0x' + genesis + '10'.repeat(16), name: 'Polkadot' } as NetworkJson,
} satisfies Record<string, NetworkJson>;
const session = {
  requiresReconnect: false,
  topic: 'session-a', peer: { metadata: { url: 'https://app.example', name: 'Example' } }, expiry: 2_000_000_000,
  namespaces: { eip155: { accounts: ['eip155:1:' + eth], methods: ['personal_sign'], events: ['accountsChanged'] } },
};
const extension = reactive({ wcSessions: [session] });
const disconnect = vi.fn();
vi.mock('vue-router', () => ({ useRouter: () => ({ back: vi.fn() }), useRoute: () => ({ params: { topic: 'session-a' } }) }));
vi.mock('@/stores/extension', () => ({ useExtensionStore: () => extension }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => ({ allNetworks: Object.values(networks) }) }));
vi.mock('@/locales/useI18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/extension/messaging/wallet-connect-requests', () => ({
  disconnectWalletConnectConnection: (topic: string) => disconnect(topic),
}));

describe('connection permission boundaries', () => {
  it('shares only supported optional networks and keeps namespaces, events and account identities distinct', () => {
    const grant = walletConnectGrant({
      requiredNamespaces: { eip155: { chains: ['eip155:1'], methods: ['personal_sign', 'personal_sign'], events: ['accountsChanged'] } },
      optionalNamespaces: {
        eip155: { chains: ['eip155:137', 'eip155:1', 'eip155:999'], methods: ['wallet_unknown'], events: ['chainChanged'] },
        polkadot: { chains: [dot], methods: ['polkadot_signMessage'], events: ['chainChanged'] },
        solana: { chains: ['solana:1'], methods: ['solana_signTransaction'], events: [] },
      },
    }, networks, eth, () => 'substrate-account');
    expect(grant).toEqual({ namespaces: {
      'eip155:1': {
        chains: ['eip155:1'], accounts: ['eip155:1:' + eth], methods: ['personal_sign'], events: ['accountsChanged'],
      },
      'eip155:137': {
        chains: ['eip155:137'], accounts: ['eip155:137:' + eth], methods: [], events: ['chainChanged'],
      },
      polkadot: {
        chains: [dot], accounts: [dot + ':substrate-account'],
        methods: ['polkadot_signMessage'], events: ['chainChanged'],
      },
    } });
  });

  it('keeps the refusal for unsupported required chains and empty approvals', () => {
    const scope = { chains: ['eip155:999'], methods: [], events: [] };
    for (const requiredNamespaces of [{ eip155: scope }, {}]) {
      expect(walletConnectGrant({ requiredNamespaces, optionalNamespaces: {} }, networks, eth, () => 'unused'))
        .toEqual({ error: 'UNSUPPORTED_CHAINS' });
    }
    expect(walletConnectGrant({ requiredNamespaces: { alien: scope }, optionalNamespaces: {} }, networks, eth, () => 'unused'))
      .toEqual({ error: 'UNSUPPORTED_NAMESPACE_KEY' });
  });

  it('uses the saved grant, follows session changes and disconnects only the displayed topic', async () => {
    const wrapper = mount(WalletConnectAuthDetails, { global: { stubs: {
      WalletConnectHeader: true, Scroll: { template: '<div><slot /></div>' }, FButton: { template: '<button />' },
    } } });
    const review = () => wrapper.get('[data-testid="walletConnectAccess"]').text();
    expect(review()).toContain('Ethereum');
    expect(review()).toContain(eth);
    expect(review()).toContain('access.message');
    expect(review()).toContain('accountsChanged');
    expect(review()).toContain('access.sessionExpiry');
    expect(review()).not.toContain('access.send');
    expect(review()).not.toContain('access.proposalExpiry');
    extension.wcSessions[0].namespaces.eip155 = { accounts: ['eip155:137:second'], methods: ['eth_sendTransaction'], events: [] };
    await flushPromises();
    expect(review()).toContain('Polygon');
    expect(review()).toContain('access.send');
    expect(review()).not.toContain(eth);
    expect(review()).not.toContain('access.message');
    extension.wcSessions[0].requiresReconnect = true;
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('access.reconnect');
    expect(review()).toContain('Polygon');
    expect(review()).not.toContain('access.send');
    expect(review()).not.toContain('eth_sendTransaction');
    expect(review()).not.toContain('access.review');
    await wrapper.get('button').trigger('click');
    expect(disconnect).toHaveBeenCalledExactlyOnceWith('session-a');
    extension.wcSessions = [];
    await flushPromises();
    expect(wrapper.find('button').exists()).toBe(false);
    expect(wrapper.find('[data-testid="walletConnectAccess"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
