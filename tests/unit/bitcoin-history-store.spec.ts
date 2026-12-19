import { mount } from '@vue/test-utils';
import { encodeAddress } from '@polkadot/util-crypto';
import { createPinia, setActivePinia } from 'pinia';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';
import { WalletEcosystem, type HistoryElement } from '@/interfaces';
import HistoryDetailsForm from '@/screens/wallet&asset/asset/HistoryDetailsForm.vue';
import HistoryItem from '@/screens/wallet&asset/asset/HistoryItem.vue';

vi.mock('@/extension/messaging', () => ({
  getHistory: vi.fn(),
  toggleFavoriteNetwork: vi.fn(),
}));

vi.mock('@/extension/messaging/price', () => ({
  getFiats: vi.fn(),
}));

const SUBSTRATE_ADDRESS = '5GrwvaEF5zXb26Fz9rcQpDWSfNNbLDcb1RpsN4Hbh6q7G1j';
const BITCOIN_ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const TXID = '11'.repeat(32);

const createLocalStorageStub = () => {
  const storage = new Map<string, string>();

  return {
    clear: vi.fn(() => storage.clear()),
    getItem: vi.fn((key: string) => storage.get(key) ?? null),
    key: vi.fn((index: number) => Array.from(storage.keys())[index] ?? null),
    removeItem: vi.fn((key: string) => storage.delete(key)),
    setItem: vi.fn((key: string, value: string) => storage.set(key, value)),
    get length() {
      return storage.size;
    },
  };
};

const bitcoinNetwork = (): NetworkJson =>
  ({
    active: true,
    addressPrefix: 0,
    assets: [
      {
        color: '#f7931a',
        icon: 'bitcoin',
        id: 'BTC',
        isNative: true,
        isUtility: true,
        name: 'Bitcoin',
        precision: 8,
        priceId: 'BTC',
        providers: [],
        staking: '',
        symbol: 'BTC',
        tonType: 'normal',
        type: 'bitcoin',
      },
    ],
    chain: 'Bitcoin',
    chainId: 'bitcoin:mainnet',
    currentProvider: 'indexer',
    customNodes: [],
    disabled: false,
    ecosystem: 'bitcoin',
    externalApi: {
      history: {
        type: 'bitcoin',
        url: 'https://blockstream.info/api',
      },
    },
    favorite: [],
    genesisHash: 'bitcoin:mainnet',
    icon: 'bitcoin',
    key: 'Bitcoin',
    name: 'Bitcoin',
    nodes: [],
    providers: {},
    ss58Format: 0,
    types: { name: 'Bitcoin', url: '' },
  }) as unknown as NetworkJson;

const btcBalanceGroup = (): TokenGroup =>
  ({
    balances: [
      {
        id: 'BTC',
        isNative: true,
        isUtility: true,
        name: 'Bitcoin',
        precision: 8,
        symbol: 'BTC',
      },
    ],
    groupId: 'BTC',
    icon: 'bitcoin',
    mainNetwork: 'Bitcoin',
    priceId: 'BTC',
    providers: [],
    relayChain: 'bitcoin',
    symbol: 'BTC',
    tokenName: 'BTC',
  }) as unknown as TokenGroup;

const cachedTransaction = (): HistoryElement => ({
  address: BITCOIN_ADDRESS,
  blockHash: TXID,
  extrinsicHash: TXID,
  id: TXID,
  success: true,
  timestamp: '1710000000',
  transfer: {
    amount: '1000',
    fee: '0',
    from: '',
    to: BITCOIN_ADDRESS,
  },
});

describe('Bitcoin history store fallback', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createLocalStorageStub());
    setActivePinia(createPinia());

    const accountsStore = useAccountsStore();
    const networksStore = useNetworksStore();

    accountsStore.selectedWallet = {
      address: SUBSTRATE_ADDRESS,
      bitcoinAddress: BITCOIN_ADDRESS,
      ethereumAddress: '',
      hasEthereum: false,
      isSubstrate: true,
      isTon: false,
      name: 'Universal',
      walletEcosystem: WalletEcosystem.Substrate,
    };
    accountsStore.balances = [btcBalanceGroup()];
    networksStore.allNetworks = [bitcoinNetwork()];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows a Bitcoin receipt as unconfirmed until a refresh confirms it', async () => {
    const store = useNetworksStore();
    store.allNetworks[0].externalApi.explorers = [];
    let confirmed = false;
    vi.stubGlobal('fetch', async () => Response.json([{
      txid: TXID,
      status: confirmed ? { confirmed, block_height: 100, block_time: 1710000000 } : { confirmed },
      vin: [],
      vout: [{ scriptpubkey_address: BITCOIN_ADDRESS, value: 1000 }],
    }]));
    const refresh = async () => {
      await store.fetchHistory({ assetId: 'BTC', networkName: 'Bitcoin' });
      return store.history.BTC[SUBSTRATE_ADDRESS].bitcoin.nodes[0];
    };
    const global = {
      mocks: { $n: String, $t: (key: string) => key, $route: { params: { selectedNetwork: 'Bitcoin' } } },
      stubs: {
        AboveForm: { template: '<div><slot /></div>' }, Scroll: { template: '<div><slot /></div>' },
        Icon: true, ExternalLogo: true, FButton: true, Tooltip: true, Identicon: true,
      },
    };
    const historyElement = await refresh();
    const item = mount(HistoryItem, { global, props: { historyElement, network: 'Bitcoin', token: btcBalanceGroup() } });
    const details = mount(HistoryDetailsForm, { global, props: { historyElement, assetId: 'BTC' } });
    const status = () => details.get('[data-testid="statusValue"]');

    expect(status().text()).toBe('assets.transactionUnconfirmed');
    expect(details.find('f-button-stub').exists()).toBe(false);
    expect(status().classes()).toEqual(['item-value']);
    expect(item.text()).toContain('assets.transactionUnconfirmed');
    expect(item.get('[data-testid="valueHistory"]').classes()).not.toContain('reject');

    confirmed = true;
    const updated = await refresh();
    await item.setProps({ historyElement: updated });
    await details.setProps({ historyElement: updated });
    expect(status().text()).toBe('historyDetails.completed');
    expect(status().classes()).toContain('status-success');
    expect(item.text()).not.toContain('assets.transactionUnconfirmed');
    item.unmount();
    details.unmount();
  });

  it('does not undo a confirmation when an earlier refresh completes last', async () => {
    const store = useNetworksStore();
    const response = (confirmed: boolean) => Response.json([{
      txid: TXID,
      status: confirmed ? { confirmed, block_height: 100, block_time: 1710000000 } : { confirmed },
      vin: [],
      vout: [{ scriptpubkey_address: BITCOIN_ADDRESS, value: 1000 }],
    }]);
    let release!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(delayed).mockResolvedValueOnce(response(true)));
    const older = store.fetchHistory({ assetId: 'BTC', networkName: 'Bitcoin' });
    await store.fetchHistory({ assetId: 'BTC', networkName: 'bitcoin' });
    expect(store.getHistory('BTC', 'bitcoin').nodes[0].success).toBe(true);
    release(response(false));
    await older;
    expect(store.getHistory('BTC', 'bitcoin').nodes[0].success).toBe(true);
  });

  it('makes a refresh readable under the selected wallet’s original SS58 address', async () => {
    const store = useNetworksStore();
    const accounts = useAccountsStore();
    accounts.selectedWallet.address = encodeAddress(new Uint8Array(32).fill(9), 0);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json([])));
    await store.fetchHistory({ assetId: 'BTC', networkName: 'Bitcoin' });
    expect(store.getHistory('BTC', 'Bitcoin')?.nodes).toEqual([]);
  });

  it.each([
    ['another-wallet', BITCOIN_ADDRESS, false],
    [SUBSTRATE_ADDRESS, 'another-branch', false],
    [SUBSTRATE_ADDRESS, BITCOIN_ADDRESS, true],
  ] as const)('only queries discovered addresses from this wallet and receive branch (%s, %s)', async (owner, first, matches) => {
    const other = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
    const balance = useAccountsStore().balances[0].balances[0];
    Object.assign(balance, {
      address: owner,
      bitcoinAddresses: [
        { address: first === BITCOIN_ADDRESS ? first : other, change: 0, index: 0 },
        { address: other, change: 1, index: 0 },
      ],
    });
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return Response.json([]);
    });
    await useNetworksStore().fetchHistory({ networkName: 'Bitcoin', assetId: 'BTC' });
    expect(urls).toContain(`https://blockstream.info/api/address/${BITCOIN_ADDRESS}/txs`);
    expect(urls.some((url) => url.includes(other))).toBe(matches);
  });

  it('ignores a late response if the registry has replaced the chain under the same name', async () => {
    const store = useNetworksStore();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json([])));
    const pending = store.fetchHistory({ assetId: 'BTC', networkName: 'Bitcoin' });
    store.allNetworks = [{ ...bitcoinNetwork(), chainId: 'bitcoin:testnet' }];
    await pending;
    expect(store.getHistory('BTC', 'Bitcoin')).toBeUndefined();
  });

  it('keeps cached Bitcoin history when Esplora history fetch fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const networksStore = useNetworksStore();

    networksStore.setHistory({
      assetId: 'BTC',
      history: [cachedTransaction()],
      networkName: 'bitcoin',
      serviceType: 'bitcoin',
      walletAddress: SUBSTRATE_ADDRESS,
    });

    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 }));
    vi.stubGlobal('fetch', fetchFn);

    const pending = networksStore.fetchHistory({ assetId: 'BTC', networkName: 'Bitcoin' });
    await vi.runAllTimersAsync();
    await pending;

    expect(fetchFn).toHaveBeenCalledWith(`https://blockstream.info/api/address/${BITCOIN_ADDRESS}/txs`, { signal: expect.any(AbortSignal) });
    expect(networksStore.history.BTC[SUBSTRATE_ADDRESS].bitcoin.nodes).toEqual([cachedTransaction()]);

    info.mockRestore();
  });

  it('loads history for a network whose balance sits in a second group for the same asset', async () => {
    const accountsStore = useAccountsStore();
    const networksStore = useNetworksStore();
    const testnetAddress = 'tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl';
    const testnet = {
      ...bitcoinNetwork(),
      chainId: 'bitcoin:testnet',
      externalApi: { history: { type: 'bitcoin', url: 'https://blockstream.info/testnet/api' } },
      key: 'Bitcoin Testnet',
      name: 'Bitcoin Testnet',
    } as unknown as NetworkJson;
    const testnetGroup = btcBalanceGroup();

    testnetGroup.balances = [{ ...testnetGroup.balances[0], name: 'Bitcoin Testnet' }];
    accountsStore.selectedWallet = { ...accountsStore.selectedWallet, bitcoinTestnetAddress: testnetAddress };
    accountsStore.balances = [btcBalanceGroup(), testnetGroup];
    networksStore.allNetworks = [bitcoinNetwork(), testnet];

    const fetchFn = vi.fn(async () => new Response('[]', { headers: { 'content-type': 'application/json' }, status: 200 }));
    vi.stubGlobal('fetch', fetchFn);

    await networksStore.fetchHistory({ assetId: 'BTC', networkName: 'Bitcoin Testnet' });

    expect(fetchFn).toHaveBeenCalledWith(`https://blockstream.info/testnet/api/address/${testnetAddress}/txs`, { signal: expect.any(AbortSignal) });
  });
});
