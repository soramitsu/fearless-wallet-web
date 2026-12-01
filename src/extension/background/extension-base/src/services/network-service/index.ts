import axios from 'axios';
import { BehaviorSubject } from 'rxjs';
import NetworkMapStore from '@extension-base/stores/NetworkMap';
import SelectedNetworkStore from '@extension-base/stores/SelectedNetworkStore';
import { NETWORK_STATUS } from '@extension-base/api/types/networks';
import { EvmApiHandler } from '@extension-base/services/network-service/handlers/EvmApiHandler';
import { SubstrateApiHandler } from '@extension-base/services/network-service/handlers/SubstrateApiHandler';
import { logger as createLogger } from '@polkadot/util';
import { chrome } from '@extension-base/utils/crossenv';
import { substrateMetadataCache } from '@extension-base/stores/SubstrateMetadataCache';
import { TonApiHandler } from './handlers/TonApiHandler';
import { withAcceptedRegistryNodes } from './nodeUrlPolicy';
import { nodePreferences, sameNodePreferences, type NodePreferences } from './preferences';
import { migrateRetiredBuiltinProviders } from './retiredProviders';
import type { KeyringService } from '@extension-base/services';
import type { ApiMap } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import type State from '@extension-base/background/handlers/State';
import { WalletEcosystem, type NetworkName } from '@/interfaces';
import { isEthereumNetwork } from '@/extension/background/extension-base/src/background/handlers/utils';
import { walletEcosystemOf } from '@/extension/background/extension-base/src/background/helpers/walletEcosystem';
import { ALL_NETWORKS, FAVORITE_NETWORKS, POPULAR_NETWORKS } from '@/consts/networks';
import { URLS } from '@/consts/urls';
import { isSameString } from '@/helpers';
import { isPopularNetwork } from '@/helpers/networkSelection';
import { IS_PRODUCTION, IS_TEST_ONLY } from '@/consts/global';
import {
  createAuthoritativeDiscoveryRegistryNetworks,
  mergeUniversalWalletRegistryNetworks,
} from '@/util/universalWalletRegistryNetworks';
import { withoutUntrustedPrices } from '@/portfolio/untrustedAssets';
import { labelLegacyEthereumXor } from '@/portfolio/legacyEthereumXor';
import { withDeadline } from '@/bootstrap/boundedAttempts';

export type NetworkMap = Record<string, NetworkJson>;

// The extension retries an unavailable registry when this alarm fires (backgroundRuntime.ts).
export const REGISTRY_RETRY_ALARM = 'fearless-network-registry-retry';

// Substrate connections are opened this many at a time, every SUBSTRATE_CONNECT_PACE_MS, the networks holding the
// selected wallet's funds first, then the ranked ones. With saved runtimes (SubstrateMetadataCache) every connection
// reaches its runtime within a round trip, and opening ~50 at once queued about 5 s of decoding in the worker ahead of
// the first balances and of the pages' messages.
export const SUBSTRATE_CONNECT_BATCH = 6;
export const SUBSTRATE_CONNECT_PACE_MS = 250;

// Connection statuses change many times while networks connect, and each write reads and replaces the whole stored
// map (~217 KB; 24 writes in a worker's first 95 s). Status changes made within this delay are written once.
export const NETWORK_STATUS_WRITE_DELAY_MS = 1000;

type NetworkPreferences = Pick<NetworkJson, 'favorite' | 'currentProvider' | 'customNodes' | 'customProviders' | 'isManual'>;

function preferences(network: NetworkJson): NetworkPreferences {
  return { favorite: network.favorite, currentProvider: network.currentProvider, customNodes: network.customNodes,
    customProviders: network.customProviders, isManual: network.isManual };
}

function readableSettings(stored: NetworkMap | undefined): NetworkMap {
  if (stored !== undefined && (!stored || typeof stored !== 'object' || Array.isArray(stored))) {
    throw new Error('Network settings are unavailable');
  }
  return stored ?? {};
}

// Registry/cache rows are rebuildable data. One malformed row must not stop wallets opening.
function usableNetwork(value: unknown): value is NetworkJson {
  if (!value || typeof value !== 'object') return false;
  const row = value as NetworkJson;
  return typeof row.name === 'string' && !!row.name && typeof row.chainId === 'string' && !!row.chainId &&
    (row.options === undefined || (Array.isArray(row.options) && row.options.every((option) => typeof option === 'string'))) &&
    ['substrate', 'ethereumBased', 'ethereum', 'ton', 'bitcoin', 'solana', 'iroha'].includes(row.ecosystem) &&
    Array.isArray(row.assets) && row.assets.every((asset) => asset && typeof asset.id === 'string' &&
      typeof asset.symbol === 'string' && Number.isFinite(asset.precision)) &&
    Array.isArray(row.nodes) && (row.nodes.length > 0 || ['bitcoin', 'solana', 'iroha'].includes(row.ecosystem)) &&
    row.nodes.every((node) => node &&
      typeof node.name === 'string' && typeof node.url === 'string' && !!node.url);
}

/** Remote discovery requires a usable node as well as the validated cached-network shape. */
export function isUsableRegistryNetwork(value: unknown): value is NetworkJson {
  return usableNetwork(value) && value.nodes.length > 0;
}

/**
 * A production build connects only to registry nodes reached over TLS, wss:// for Substrate RPC (see nodeUrlPolicy).
 * The registry is fetched unsigned, so a plain ws:// or http:// node it lists is dropped, and a row left without any
 * node is skipped. Development and test builds keep every node of the development registry.
 */
export function productionRegistryNetwork(network: NetworkJson, isProduction = IS_PRODUCTION): NetworkJson | undefined {
  return isProduction ? withAcceptedRegistryNodes(network) : network;
}

export class NetworkService {
  private registryAvailable = false;
  private cacheReadable = false;
  private registryAttemptAt = 0;
  private disabledRegistryChains = new Map<string, string>();
  private registryInitialization?: Promise<void>;
  private registryRetry?: Promise<boolean>;
  private registryAlarmUpdate = Promise.resolve();
  private preferenceRevision = 0;
  private selectedNetworksRead = false;
  private statusWrite?: ReturnType<typeof setTimeout>;
  private substrateConnectQueue: NetworkJson[] = [];
  private substrateConnectTimer?: ReturnType<typeof setTimeout>;
  /** Lower-case names of the networks to connect first: State gives those where the selected wallet holds funds. */
  connectFirst: () => ReadonlySet<string> = () => new Set();
  private readonly networkPreferenceRevision: Record<string, number> = {};
  private readonly logger = createLogger('Network_Service');
  readonly networkMapStore = new NetworkMapStore(); // persist custom networkMap by user
  readonly selectedNetworksStore = new SelectedNetworkStore(null);
  networksGithub: NetworkJson[] = []; // networks from github
  networkMap: NetworkMap = {}; // mapping to networkMapStore, for uses in background
  selectedNetworks: Record<string, string> = {};
  /** True while the worker is quiet (WorkerSleepService): every node connection is closed and none opens. */
  readonly suspendedSubject = new BehaviorSubject<boolean>(false);
  tonApiHandler: TonApiHandler;
  evmApiHandler = new EvmApiHandler(this.networkMap);
  substrateApiHandler: SubstrateApiHandler;

  constructor(
    readonly keyringService: KeyringService,
    state: State,
    private readonly onAuthoritativeRegistryUpdated: () => void = () => undefined
  ) {
    this.substrateApiHandler = new SubstrateApiHandler(this, state);
    this.tonApiHandler = new TonApiHandler(state);

    // A failed read is not an empty choice: until a read succeeds, the saved choices are not replaced.
    void Promise.resolve().then(() => this.selectedNetworksStore.getAndWait('selectedNetworks')).then((selectedNetworks) => {
      // Saved choices win over the defaults loadNetworkMap may have filled in meanwhile.
      this.selectedNetworks = { ...this.selectedNetworks, ...(selectedNetworks ?? {}) };
      this.selectedNetworksRead = true;
    }, (error) => console.warn('Network selections could not be read', error));
  }

  get networkValues() {
    return Object.values(this.networkMap);
  }

  get suspended(): boolean {
    return this.suspendedSubject.value;
  }

  /** Closes every node connection, and keeps initNetworkApis from opening any until resume(). */
  async suspend(): Promise<void> {
    this.suspendedSubject.next(true);
    clearTimeout(this.substrateConnectTimer);
    this.substrateConnectTimer = undefined;
    this.substrateConnectQueue = [];
    await Promise.allSettled([
      this.substrateApiHandler.destroyAll(),
      Promise.resolve().then(() => this.evmApiHandler.destroyAll()),
      Promise.resolve().then(() => this.tonApiHandler.destroyAll()),
    ]);
  }

  resume(): void {
    if (this.suspended) this.suspendedSubject.next(false);
  }

  /** Maintained remote + bundled registries, excluding arbitrary custom networks. */
  get authoritativeDiscoveryNetworks() {
    return createAuthoritativeDiscoveryRegistryNetworks(this.networksGithub);
  }

  get activeNetworkByEcosystem() {
    return this.networkValues.reduce(
      (result, item) => {
        if (!item.active) return result;

        const networkLower = item.name.toLowerCase();

        if (item.ecosystem === 'ethereum') {
          result.evm.push(item);
          result.evmList.push(networkLower);
        } else if (item.ecosystem === 'ton') {
          result.ton.push(item);
          result.tonList.push(networkLower);
        } else if (item.ecosystem === 'solana') {
          result.solana.push(item);
          result.solanaList.push(networkLower);
        } else if (item.ecosystem === 'bitcoin') {
          result.bitcoin.push(item);
          result.bitcoinList.push(networkLower);
        } else if (item.ecosystem === 'iroha') {
          result.iroha.push(item);
          result.irohaList.push(networkLower);
        } else if (item.ecosystem === 'substrate' || item.ecosystem === 'ethereumBased') {
          result.substrate.push(item);
          result.substrateList.push(networkLower);
        }

        return result;
      },
      {
        substrate: [] as NetworkJson[],
        evm: [] as NetworkJson[],
        ton: [] as NetworkJson[],
        solana: [] as NetworkJson[],
        bitcoin: [] as NetworkJson[],
        iroha: [] as NetworkJson[],
        substrateList: [] as NetworkName[],
        evmList: [] as NetworkName[],
        tonList: [] as NetworkName[],
        solanaList: [] as NetworkName[],
        bitcoinList: [] as NetworkName[],
        irohaList: [] as NetworkName[],
      }
    );
  }

  get assetsMap() {
    return this.networkValues.flatMap(({ assets }) => assets);
  }

  get getApiMap(): ApiMap {
    return {
      substrate: this.substrateApiHandler.api,
      evm: this.evmApiHandler.api,
      ton: this.tonApiHandler.api,
    };
  }

  public initNetworkMap(): Promise<void> {
    this.registryInitialization ??= this.loadNetworkMap().finally(() => {
      this.registryInitialization = undefined;
      this.updateRegistryRetryAlarm();
    });
    return this.registryInitialization;
  }

  // The retry alarm wakes the worker every minute, so it exists only while retryRegistryIfNeeded has work to do: the
  // bundled list is in use or the cached settings could not be read. Updates run in order, each from the latest state.
  private updateRegistryRetryAlarm() {
    const alarms = chrome?.alarms;
    if (!alarms) return;
    this.registryAlarmUpdate = this.registryAlarmUpdate.then(async () => {
      if (this.registryAvailable && this.cacheReadable) await alarms.clear(REGISTRY_RETRY_ALARM);
      else if ((await alarms.get(REGISTRY_RETRY_ALARM))?.periodInMinutes !== 1) await alarms.create(REGISTRY_RETRY_ALARM, { periodInMinutes: 1 });
    }).catch((error) => console.warn('Registry retry alarm could not be updated', error));
  }

  retryRegistryIfNeeded(): Promise<boolean> {
    if (this.registryRetry) return this.registryRetry;
    if ((this.registryAvailable && this.cacheReadable) || Date.now() - this.registryAttemptAt < 60000) return Promise.resolve(false);
    this.registryRetry = this.initNetworkMap().then(() => {
      if (this.registryAvailable) this.initNetworkApis();
      return this.registryAvailable;
    }).finally(() => { this.registryRetry = undefined; });
    return this.registryRetry;
  }

  private async loadNetworkMap() {
    const hadReadableCache = this.cacheReadable;
    const preferenceRevision = this.preferenceRevision;
    this.registryAttemptAt = Date.now();
    this.logger.log('Init Network Map');

    const networksFromStorage = await this.getStoredNetworks();
    let remote = false;
    let networks: NetworkJson[];
    try {
      const { data } = await axios.get<unknown>(URLS.CHAINS, { timeout: 10000 });
      if (!Array.isArray(data)) throw new Error('The network registry is not a list');
      const rows = data.flatMap((network, index): NetworkJson[] => {
        const name = network && typeof network.name === 'string' ? network.name : `#${index}`;
        if (!isUsableRegistryNetwork(network)) {
          this.logger.warn(`Skipping malformed network registry entry ${name}`);
          return [];
        }
        const accepted = productionRegistryNetwork(network);
        if (!accepted) this.logger.warn(`Skipping network registry entry ${name}: none of its nodes uses TLS`);
        return accepted ? [accepted] : [];
      });
      if (!rows.length) throw new Error('No usable registry networks');
      networks = rows.map((network) => withoutUntrustedPrices(network));
      this.disabledRegistryChains = new Map(networks.filter((row) => row.disabled).map((row) => [row.name, row.chainId]));
      // Bundled opt-in networks keep their own discovery policy. Retired v13 rows have no working built-in node.
      this.networksGithub = networks.filter((row) => !row.disabled);
      for (const [name, chainId] of this.disabledRegistryChains) {
        const previous = this.networkMap[name];
        if (!previous || previous.chainId !== chainId) continue;
        if (previous.ecosystem === 'substrate' || previous.ecosystem === 'ethereumBased') {
          this.substrateApiHandler.retireApi(name);
        } else {
          this.destroyApi(name);
        }
        delete this.networkMap[name];
      }
      remote = true;
    } catch (error) {
      console.warn('Network registry unavailable; using cached and bundled networks', error);
      // Cached custom networks are usable locally but never become an authoritative discovery registry.
      // A cache written by an earlier build may still list plain-text registry nodes.
      networks = Object.values({ ...networksFromStorage, ...this.networkMap }).filter(usableNetwork)
        .flatMap((network) => productionRegistryNetwork(network) ?? [])
        .map((network) => withoutUntrustedPrices({
          ...network,
          assets: network.assets.map((asset) => labelLegacyEthereumXor(network, asset)),
        }));
    }
    this.registryAvailable = remote;

    const restored = new Set<string>();
    networks
      .filter((el) => {
        if (el.disabled || this.disabledRegistryChains.get(el.name) === el.chainId) return false;

        const isTestnet = !!el.options?.some((option) => isSameString(option, 'testnet'));

        if (IS_TEST_ONLY) return isTestnet;

        if (IS_PRODUCTION) return !isTestnet;

        return true;
      })
      .forEach((network) => {
        const currentProvider = network.nodes[0]?.url ?? '';
        const providers: Record<string, string> = {};

        network.nodes.forEach(({ name, url }) => (providers[name] = url));

        const isEthereum = isEthereumNetwork(network.name);
        // A refresh must not roll back settings edited while its HTTP request was pending.
        const useCurrent = hadReadableCache || this.networkPreferenceRevision[network.name] > preferenceRevision;
        const saved = (useCurrent ? this.networkMap[network.name] : undefined) ?? networksFromStorage?.[network.name];
        const favorite = Array.isArray(saved?.favorite) ? saved.favorite.filter((value) => typeof value === 'string') : [];

        const selected = saved?.currentProvider;
        const retired = remote && !!selected && saved.chainId === network.chainId &&
          saved.nodes?.some(({ url }) => url === selected) &&
          !network.nodes.some(({ url }) => url === selected) &&
          !saved.customNodes?.some(({ url }) => url === selected) &&
          !Object.values(saved.customProviders ?? {}).includes(selected);
        restored.add(network.name);

        const next: NetworkJson = {
          ...network,
          key: network.name,
          ecosystem: network.ecosystem,
          isEthereum,
          genesisHash: `0x${network.chainId}`,
          active: true,
          customNodes: saved?.customNodes ?? [],
          customProviders: saved?.customProviders ?? {},
          isManual: saved?.isManual,
          favorite,
          providers,
          currentProvider: selected || currentProvider,
        };
        this.networkMap[network.name] = retired ? migrateRetiredBuiltinProviders(next, currentProvider) : next;
      });

    if (!hadReadableCache) {
      // A recovered cache may contain settings for bundled chains absent from the remote response.
      for (const [name, saved] of Object.entries(networksFromStorage ?? {})) {
        if (restored.has(name) || this.networkPreferenceRevision[name] > preferenceRevision) continue;
        const existing = this.networkMap[name];
        if (!existing) continue;
        existing.favorite = saved.favorite ?? existing.favorite;
        existing.currentProvider = saved.currentProvider || existing.currentProvider;
        existing.customNodes = saved.customNodes ?? existing.customNodes;
        existing.customProviders = saved.customProviders ?? existing.customProviders;
        existing.isManual = saved.isManual ?? existing.isManual;
      }
    }
    const registryPreferences = { ...networksFromStorage };
    for (const [name, network] of Object.entries(this.networkMap)) {
      if (hadReadableCache || this.networkPreferenceRevision[name] > preferenceRevision) registryPreferences[name] = network;
    }
    mergeUniversalWalletRegistryNetworks(this.networkMap, registryPreferences);

    // Run after saved preferences are rebased so saved preferences cannot restore retired built-in endpoints.
    for (const [name, network] of Object.entries(this.networkMap)) {
      this.networkMap[name] = migrateRetiredBuiltinProviders(network);
    }

    const activeNetworks = this.getActiveNetworks();

    Object.keys(this.networkMap).forEach((networkName) => {
      const isActiveNetwork = activeNetworks.some(({ name }) => isSameString(name, networkName));

      this.networkMap[networkName].active = isActiveNetwork;
    });

    this.keyringService.getAllMainAccounts().forEach((el) => {
      //Migration from old network management
      if (!this.selectedNetworks[el.address]) this.selectedNetworks[el.address] = ALL_NETWORKS;
    });

    // With the maintained registry in hand, the saved runtimes of chains no network lists any more are deleted.
    if (remote) {
      void substrateMetadataCache.prune([...networks, ...Object.values(this.networkMap)].map(({ chainId }) => chainId));
    }

    // Re-enable writes only after saved preferences have been rebased into the active map.
    this.cacheReadable = networksFromStorage !== undefined;
    // A remote failure must not replace a previously useful cache with a partial/offline catalog.
    if (remote && networksFromStorage !== undefined) this.updateNetworkStore();
    this.onAuthoritativeRegistryUpdated();
  }

  destroyApi(network: string) {
    const { ecosystem, name } = this.networkMap[network];

    if (ecosystem === 'ethereum') this.evmApiHandler.destroyApi(name);
    else if (ecosystem === 'ton') this.tonApiHandler.destroyApi(name);
    else if (ecosystem === 'bitcoin') return;
    else this.substrateApiHandler.destroyApi(name);
  }

  async getStoredNetworks(): Promise<Record<string, NetworkJson> | undefined> {
    try {
      const stored = await withDeadline(this.networkMapStore.getAndWait('NetworkMap'), 5000, 'Network cache read timed out');
      return Object.fromEntries(Object.values(stored ?? {}).filter(usableNetwork).map((network) => [network.name, network]));
    } catch (error) {
      this.cacheReadable = false;
      console.warn('Network cache unavailable; rebuilding network catalog', error);
      return undefined;
    }
  }

  updateNetworkStore() {
    // This write includes the statuses changed so far.
    clearTimeout(this.statusWrite);
    this.statusWrite = undefined;
    // Status polling and connection callbacks also reach here. None may erase unread personal settings.
    if (!this.cacheReadable) return;
    // Background status/catalog writes never replace preferences committed by a concurrent user action.
    void this.networkMapStore.updateAndWait('NetworkMap', (stored) => {
      // A queued explicit edit may reactivate a network before this operation starts.
      const catalog = structuredClone(this.networkMap);
      const current = readableSettings(stored);
      const retained = { ...current };
      // Keep saved preferences and balances accessible to recovery, without reviving a retired node on offline startup.
      for (const [name, chainId] of this.disabledRegistryChains) {
        const saved = retained[name];
        if (saved?.chainId === chainId && !saved.disabled) retained[name] = { ...saved, disabled: true, active: false };
      }
      return { ...retained, ...Object.fromEntries(Object.entries(catalog).map(([name, network]) => [name,
        migrateRetiredBuiltinProviders({ ...network, ...(usableNetwork(current[name]) ? preferences(current[name]) : {}) }),
      ])) };
    }, () => this.networkMapStore.getSubject().next(this.networkMap), false)
      .catch((error) => console.warn('Network catalog could not be saved', error));
  }

  saveSelectedNetworks() {
    if (!this.selectedNetworksRead) return;
    this.selectedNetworksStore.set('selectedNetworks', this.selectedNetworks);
  }

  getNetworkJson(networkNameOrChainId: NetworkName): NetworkJson {
    return this.networkValues.find(({ name }) => isSameString(name, networkNameOrChainId))!;
  }

  findNetworkJsonByChainId(_chainId?: string | null): NetworkJson | undefined {
    return this.networkValues.find(({ chainId }) => isSameString(chainId, _chainId));
  }

  updateNetworkStatus(networkName: string, status: NETWORK_STATUS) {
    const networkKey = this.getNetworkJson(networkName)?.name ?? '';

    if (!this.networkMap[networkKey] || this.networkMap[networkKey].networkStatus === status) return;

    this.networkMap[networkKey].networkStatus = status;

    // The stored map is a start-up cache, and personal settings are saved on their own (persistPreferences), so a
    // status written a moment later, or lost with the worker, costs only that cache.
    this.statusWrite ??= setTimeout(() => this.updateNetworkStore(), NETWORK_STATUS_WRITE_DELAY_MS);
  }

  getActiveNetworks() {
    const entries = Object.entries(this.selectedNetworks);
    const uniqNetworks = new Set<NetworkJson>();

    const allMainAccounts = this.keyringService.getAllMainAccounts();

    entries.forEach(([address, value]) => {
      const account = allMainAccounts.find(({ address: _address }) => isSameString(_address, address));

      if (!account) return;

      // Accounts written by 1.x-2.7.x have no walletEcosystem.
      const walletEcosystem = walletEcosystemOf(account.address, account.meta.walletEcosystem);
      const isSubstrateAddress = walletEcosystem === WalletEcosystem.Substrate;
      const isTonAddress = walletEcosystem === WalletEcosystem.Ton;
      const isSolanaAddress = walletEcosystem === WalletEcosystem.Solana;
      const isBitcoinAddress = walletEcosystem === WalletEcosystem.Bitcoin;
      const isIrohaAddress = walletEcosystem === WalletEcosystem.Iroha;

      if (value === ALL_NETWORKS) {
        this.networkValues.forEach((network) => {
          if (
            isSubstrateAddress &&
            network.ecosystem !== 'ton' &&
            network.ecosystem !== 'solana' &&
            network.ecosystem !== 'bitcoin' &&
            network.ecosystem !== 'iroha'
          )
            return uniqNetworks.add(network);

          if (isTonAddress && network.ecosystem === 'ton') uniqNetworks.add(network);
          if (isSolanaAddress && network.ecosystem === 'solana') uniqNetworks.add(network);
          if (isBitcoinAddress && network.ecosystem === 'bitcoin') uniqNetworks.add(network);
          if (isIrohaAddress && network.ecosystem === 'iroha') uniqNetworks.add(network);
        });

        return;
      }

      if (value === POPULAR_NETWORKS) {
        this.networkValues.forEach((network) => {
          if (!isPopularNetwork(network)) return;

          if (
            isSubstrateAddress &&
            network.ecosystem !== 'ton' &&
            network.ecosystem !== 'solana' &&
            network.ecosystem !== 'bitcoin' &&
            network.ecosystem !== 'iroha'
          )
            return uniqNetworks.add(network);

          if (isTonAddress && network.ecosystem === 'ton') uniqNetworks.add(network);
          if (isSolanaAddress && network.ecosystem === 'solana') uniqNetworks.add(network);
          if (isBitcoinAddress && network.ecosystem === 'bitcoin') uniqNetworks.add(network);
          if (isIrohaAddress && network.ecosystem === 'iroha') uniqNetworks.add(network);
        });

        return;
      }

      if (value === FAVORITE_NETWORKS) {
        this.networkValues.forEach((network) => {
          if (!network.favorite.includes(address)) return;

          if (
            isSubstrateAddress &&
            network.ecosystem !== 'ton' &&
            network.ecosystem !== 'solana' &&
            network.ecosystem !== 'bitcoin' &&
            network.ecosystem !== 'iroha'
          )
            return uniqNetworks.add(network);

          if (isTonAddress && network.ecosystem === 'ton') uniqNetworks.add(network);
          if (isSolanaAddress && network.ecosystem === 'solana') uniqNetworks.add(network);
          if (isBitcoinAddress && network.ecosystem === 'bitcoin') uniqNetworks.add(network);
          if (isIrohaAddress && network.ecosystem === 'iroha') uniqNetworks.add(network);
        });

        return;
      }

      const singleNetwork = this.networkValues.find((network) => isSameString(network.name, value));

      if (singleNetwork) uniqNetworks.add(singleNetwork);
    });

    this.logger.log(
      'Set active networks',
      Array.from(uniqNetworks).map(({ name }) => name)
    );

    return Array.from(uniqNetworks);
  }

  initNetworkApis() {
    if (this.suspended) return;

    this.activeNetworkByEcosystem.evm.forEach((network) => {
      if (!this.evmApiHandler.api[network.name] || !this.evmApiHandler.api[network.name].api?.ready)
        this.evmApiHandler.initEvmApi(network);
    });

    this.activeNetworkByEcosystem.ton.forEach((network) => {
      // Kept across calls: a provider proves its network once, not on every refresh.
      if (!this.tonApiHandler.api[network.name.toLowerCase()]) this.tonApiHandler.initApi(network);
    });

    const unconnected: NetworkJson[] = [];

    this.activeNetworkByEcosystem.substrate.forEach((network) => {
      // The handler keys connections by lower-case name. A live connection is kept; one that fails is replaced once.
      const key = network.name.toLowerCase();
      const api = this.substrateApiHandler.api[key]?.api;

      if (api) api.isReadyOrError.catch(() => {
        if (this.substrateApiHandler.api[key]?.api === api) this.substrateApiHandler.initApi(network);
      });
      else unconnected.push(network);
    });
    this.queueSubstrateConnections(unconnected);
  }

  /**
   * Adds networks to the Substrate connection queue, opening the first SUBSTRATE_CONNECT_BATCH now. A network queued
   * twice opens once: its turn finds it connected.
   */
  private queueSubstrateConnections(networks: NetworkJson[]) {
    const first = this.connectFirst();
    const turn = ({ name, rank }: NetworkJson) => (first.has(name.toLowerCase()) ? 0 : rank ? 1 : 2);

    this.substrateConnectQueue = [...this.substrateConnectQueue, ...networks]
      .map((network, index) => ({ network, index }))
      .sort((a, b) => turn(a.network) - turn(b.network) ||
        (a.network.rank ?? Infinity) - (b.network.rank ?? Infinity) || a.index - b.index)
      .map(({ network }) => network);
    if (!this.substrateConnectTimer) this.connectSubstrateTurn();
  }

  private connectSubstrateTurn() {
    this.substrateConnectTimer = undefined;
    if (this.suspended) return;
    let opened = 0;

    while (opened < SUBSTRATE_CONNECT_BATCH && this.substrateConnectQueue.length) {
      const network = this.networkMap[this.substrateConnectQueue.shift()!.name];

      // A network removed or switched off meanwhile, or connected by a site's request or a node change, is left alone.
      if (!network?.active || this.substrateApiHandler.api[network.name.toLowerCase()]?.api) continue;
      this.substrateApiHandler.initApi(network);
      opened += 1;
    }
    if (this.substrateConnectQueue.length) {
      this.substrateConnectTimer = setTimeout(() => this.connectSubstrateTurn(), SUBSTRATE_CONNECT_PACE_MS);
    }
  }

  /**
   * Opens the connection of one network that has none, such as an active network closed while the wallet was quiet.
   * Returns whether it opened one.
   */
  connectNetwork(network: NetworkJson): boolean {
    const key = network.name.toLowerCase();

    if (this.suspended) return false;
    if (network.ecosystem === 'ethereum' && !this.evmApiHandler.api[key]) {
      this.evmApiHandler.initEvmApi(network);
    } else if (network.ecosystem === 'ton' && !this.tonApiHandler.api[key]) {
      void this.tonApiHandler.initApi(network);
    } else if (
      (network.ecosystem === 'substrate' || network.ecosystem === 'ethereumBased') &&
      !this.substrateApiHandler.api[key]?.api
    ) {
      void this.substrateApiHandler.initApi(network);
    } else {
      return false;
    }

    return true;
  }

  async upsertNetworkMap(networkJson: NetworkJson, expected?: NodePreferences): Promise<void> {
    const requested = structuredClone(networkJson);
    if (!usableNetwork(requested)) throw new Error('Invalid network settings');
    const { name, currentProvider, customNodes, customProviders, isManual } = requested;
    const patch = { currentProvider, customNodes, customProviders, isManual };
    const previous = structuredClone(nodePreferences(expected ?? this.networkMap[name] ?? requested));
    const catalog = { ...requested, ...nodePreferences(this.networkMap[name] ?? requested) };
    await this.persistPreferences(name, catalog, (saved) => {
      if (!sameNodePreferences(saved, previous)) throw new Error('Network settings changed. Retry the edit.');
      return patch;
    }, true);
    const network = this.networkMap[name];
    // Connection setup is best effort after the preference commit; it cannot undo the saved choice.
    try {
      if (network.ecosystem === 'ethereum') this.evmApiHandler.initEvmApi(network);
      else if (network.ecosystem === 'ton') this.tonApiHandler.initApi(network);
      else if (network.ecosystem === 'substrate' || network.ecosystem === 'ethereumBased') {
        // initApi closes the connection it replaces.
        await this.substrateApiHandler.initApi(network);
      }
    } catch (error) { console.warn('Saved network connection is unavailable', error); }
  }

  async toggleFavoriteNetwork(name: string, address: string, desired?: boolean): Promise<void> {
    const network = this.networkMap[name];
    if (!network) throw new Error('Network unavailable');
    await this.persistPreferences(name, network, (saved) => {
      const favorite = Array.isArray(saved.favorite) ? saved.favorite : [];
      const include = desired ?? !favorite.includes(address);
      return { favorite: include ? (favorite.includes(address) ? favorite : [...favorite, address]) : favorite.filter((item) => item !== address) };
    });
  }

  private async persistPreferences(
    name: string,
    catalog: NetworkJson,
    update: (saved: NetworkJson) => Partial<NetworkPreferences>,
    activate = false
  ): Promise<void> {
    await this.networkMapStore.updateAndWait('NetworkMap', (stored) => {
      if (this.disabledRegistryChains.get(name) === catalog.chainId) throw new Error('Network unavailable');
      const current = readableSettings(stored);
      const saved = migrateRetiredBuiltinProviders({ ...catalog, ...(usableNetwork(current[name]) ? preferences(current[name]) : {}),
        ...(activate ? { active: true } : {}) });
      return { ...current, [name]: { ...current[name], ...saved, ...update(saved) } };
    }, (committed) => {
      if (this.disabledRegistryChains.get(name) === catalog.chainId) return;
      const saved = committed[name];
      this.networkMap[name] = { ...(this.networkMap[name] ?? saved), ...preferences(saved),
        ...(activate ? { active: true } : {}) };
      this.networkPreferenceRevision[name] = ++this.preferenceRevision;
      this.networkMapStore.getSubject().next(this.networkMap);
    }, false);
  }

  disableNetworkMap(networkKey: string) {
    //if it's already disconnected then return true
    if (this.networkMap[networkKey].networkStatus === NETWORK_STATUS.DISCONNECTED) return true;

    this.destroyApi(networkKey);

    this.networkMap[networkKey].active = false;

    this.updateNetworkStatus(networkKey, NETWORK_STATUS.DISCONNECTED);

    this.updateNetworkStore();
  }
}
