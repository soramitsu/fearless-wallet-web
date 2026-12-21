import WalletConnectRetiredSessions, { sessionIsApproved } from '@extension-base/stores/WalletConnectRetiredSessions';
import { closeProtocolClient } from '@extension-base/services/wallet-connect-service/client';
import { clearSessionKey } from '@extension-base/services/wallet-connect-service/sessionKey';
import { BehaviorSubject, Subject } from 'rxjs';
import { addMetadata } from '@polkadot/extension-chains';
import { isEthereumAddress } from '@polkadot/util-crypto';
import { assert } from '@polkadot/util';
import { accounts } from '@subwallet/ui-keyring/observable/accounts';
import {
  EventService,
  OnboardingService,
  KeyringService,
  StakingService,
  PoolsService,
  NetworkService,
  RequestService,
  WalletConnectService,
  NftService,
  GoogleService,
  WalletConnectDAppService,
  SubscriptionService,
  CronService,
  ScamService,
  PricesService,
  TimeoutService,
  AssetDiscoverySweepService,
  canScanSubstrateBackedDiscoveryNetwork,
  resolveAssetDiscoveryEvmAddress,
  ActionCapabilityService,
  SendKillSwitchService,
  DappSigningKillSwitchService,
  SoraDisclaimerService,
  LegacyExposureService,
  IrohaConnectService,
  WorkerSleepService,
} from '@extension-base/services';
import { storage } from '@extension-base/stores/Storage';
import { passNodeAnswer, SiteError } from '@extension-base/utils/siteErrors';
import { TonConnectService } from '@extension-base/services/ton-connect-service';
import { EXTENSION_HOSTNAME, EXTENSION_ID } from '@extension-base/const';
import { KeyringLockService } from '@extension-base/services/keyring-service/KeyringLock';
import { balanceServiceFundsProbe } from '@extension-base/services/keyring-service/UniversalWalletPassword';
import {
  existingCurrentAccount,
  pickDefaultCurrentAccount,
  toCurrentAccountInfo,
} from '@extension-base/background/helpers/currentAccount';
import { PAGE_OPEN_REFRESH_AGE_MS } from '@extension-base/services/subscription-service';
import EvmContractService from '../../services/evm-contract-service';
import { HistoryService } from '../../services/history-service';
import { createEvmTokenListFetcher, EvmTokenDiscoveryService } from '../../services/evm-token-discovery';
import type { CurrentAccountInfo, CurrentAccountState } from '@extension-base/stores/CurrentAccountStore';
import type {
  ServiceInfo,
  RequestRpcSend,
  RequestRpcSubscribe,
  RequestRpcUnsubscribe,
  ResponseRpcListProviders,
  Port,
  IState,
  ActiveTabAuthorizeStatus,
  Providers,
  AuthUrlInfo,
  AuthUrls,
  RequestUpdateCurrentAccount,
} from '@extension-base/background/types/types';
import type { FWKeyringMeta, NetworkJson } from '@extension-base/types';
import type { RunAssetDiscoverySweepOptions } from '@extension-base/services/asset-discovery-service';
import type { JsonRpcResponse, ProviderInterface, ProviderInterfaceCallback } from '@polkadot/rpc-provider/types';
import type { MetadataDef, ProviderMeta } from '@polkadot/extension-inject/types';
import type { SoraFees, NetworkName } from '@/interfaces';
import type { BitcoinNetworkKind } from '@/util/bitcoin';
import { api as apiSora } from '@/sora';
import BalanceService from '@/extension/background/extension-base/src/services/balance-service';
import { WalletEcosystem } from '@/interfaces';
import { getTabAuthorizationTarget, stripUrl, withErrorLog } from '@/extension/background/extension-base/src/background/helpers';
import { isEthereumNetwork } from '@/extension/background/extension-base/src/background/handlers/utils';
import { walletEcosystemOf } from '@/extension/background/extension-base/src/background/helpers/walletEcosystem';
import { ALL_NETWORKS, FAVORITE_NETWORKS, POPULAR_NETWORKS } from '@/consts/networks';
import { URLS } from '@/consts/urls';
import { isSameString } from '@/helpers';
import { encodeIrohaI105Address, resolveCanonicalIrohaAddressNetwork, type IrohaNetworkInput } from '@/util/iroha';
import { IS_EXTENSION } from '@/consts/global';

type Wallet = {
  address: string;
  ethereumAddress: string;
  bitcoinAddress?: string;
  bitcoinTestnetAddress?: string;
  solanaAddress?: string;
  irohaAddress?: string;
  irohaPublicKeyHex?: string;
};

export default class State {
  private ready = false;
  // The init() in progress, and whether the last one opened the node connections (WorkerSleepService).
  private initialization?: Promise<void>;
  private networksConnected = false;
  private tabStatusRevision = 0;
  injectedProviders: Map<Port, ProviderInterface> = new Map();
  providers: Providers = {};
  serviceInfoSubject = new Subject<ServiceInfo>();
  soraFees: BehaviorSubject<SoraFees> = new BehaviorSubject<SoraFees>(apiSora.NetworkFee);
  currentTabStatus: ActiveTabAuthorizeStatus = {
    isAuthorize: false,
    authorizeAccountsCount: 0,
    dAppName: '',
  };

  onboardingService = new OnboardingService();
  eventService = new EventService();
  evmContractService = new EvmContractService();
  keyringService = new KeyringService(this.eventService);
  networkService = new NetworkService(this.keyringService, this, () => {
    if (this.ready) void this.runAssetDiscovery();
  });
  requestService = new RequestService(this.keyringService, this);
  walletConnectService = new WalletConnectService(this, this.requestService);
  walletConnectDappService = new WalletConnectDAppService(this);
  tonConnectService = new TonConnectService(this);
  irohaConnectService = new IrohaConnectService(this, {
    onStateChange: (snapshot, previous) => {
      const isApproval = snapshot.phase === 'session-approval' || snapshot.phase === 'request-approval';
      const wasApproval = previous.phase === 'session-approval' || previous.phase === 'request-approval';

      if (isApproval !== wasApproval) this.requestService.updateIcon(!isApproval);
      if (snapshot.phase === 'request-approval' && previous.phase !== 'request-approval') {
        this.requestService.popupOpen('/fearless/settings/iroha-connect');
      }
      if (snapshot.phase !== previous.phase) this.workerSleepService.refresh();
    },
  });
  balanceService = new BalanceService(this);
  // The ERC-20 token lists and when each wallet's list was last read (docs/evm-token-discovery.md).
  evmTokenDiscoveryService = new EvmTokenDiscoveryService({
    fetchListFile: createEvmTokenListFetcher(URLS.EVM_TOKEN_LISTS),
    readState: async () => (await storage.get(['evmTokenDiscovery'])).evmTokenDiscovery,
    writeState: async (evmTokenDiscovery) => storage.set({ evmTokenDiscovery }),
    getWalletKeys: () => this.keyringService.getAllMainAccounts().map(({ address }) => address),
  });
  assetDiscoverySweepService = new AssetDiscoverySweepService({
    getRegistryNetworks: () => this.networkService.authoritativeDiscoveryNetworks,
    scanNetwork: (network) => this.scanDiscoveryNetwork(network),
    readState: async () => (await storage.get(['assetDiscoverySweep'])).assetDiscoverySweep,
    writeState: async (assetDiscoverySweep) => storage.set({ assetDiscoverySweep }),
    getWalletKeys: () => this.keyringService.getAllMainAccounts().map(({ address }) => address),
    // The open pages say how far the search for the wallets' tokens is.
    onProgress: () => this.balanceService.schedulePublish(),
  });
  actionCapabilityService = new ActionCapabilityService({
    read: async () => (await storage.get(['actionCapabilities'])).actionCapabilities,
    write: async (actionCapabilities) => storage.set({ actionCapabilities }),
  });
  sendKillSwitchService = new SendKillSwitchService({
    read: async () => (await storage.get(['sendKillSwitch'])).sendKillSwitch,
    write: async (sendKillSwitch) => storage.set({ sendKillSwitch }),
  });
  dappSigningKillSwitchService = new DappSigningKillSwitchService({
    read: async () => (await storage.get(['dappSigningKillSwitch'])).dappSigningKillSwitch,
    write: async (dappSigningKillSwitch) => storage.set({ dappSigningKillSwitch }),
  });
  soraDisclaimerService = new SoraDisclaimerService({
    read: async () => (await storage.get(['soraDisclaimerAcceptance'])).soraDisclaimerAcceptance,
    write: async (soraDisclaimerAcceptance) => storage.set({ soraDisclaimerAcceptance }),
  });
  legacyExposureService = new LegacyExposureService(this.keyringService, {
    read: async () => (await storage.get(['legacyExposure'])).legacyExposure,
    write: async (legacyExposure) => storage.set({ legacyExposure }),
    readSentMarker: async () => (await storage.get(['myAddresses'])).myAddresses,
  });
  pricesService = new PricesService(this);
  nftService = new NftService(this);
  stakingService = new StakingService(this);
  poolsService = new PoolsService(this);
  googleService = new GoogleService();
  cronService = new CronService(this);
  scamService = new ScamService(this);
  subscriptionService = new SubscriptionService(this);
  timeoutService = new TimeoutService(this);
  keyringLockService = new KeyringLockService(this);
  historyService = new HistoryService(this);
  workerSleepService = new WorkerSleepService(
    { hasOpenWork: () => this.hasOpenWork(), quiet: () => this.quiet(), restore: () => this.restore() },
    IS_EXTENSION
  );

  constructor() {
    this.keyringService.clearProtocolSession = () => {
      closeProtocolClient(this);
      this.walletConnectService.suspend();
      this.walletConnectDappService.suspend();
      return clearSessionKey();
    };
    this.keyringService.authenticatedSubject.subscribe(() => {
      void this.walletConnectService.initClient().catch(() => console.error('Could not start WalletConnect'));
      void this.walletConnectDappService.restore().catch(() => console.error('Could not restore the mobile wallet sessions'));
    });
    this.keyringService.setUniversalWalletFundsProbe(balanceServiceFundsProbe(this.balanceService));
    // The networks where the selected wallet holds funds connect first, from its saved balances on a start.
    this.networkService.connectFirst = () => this.balanceService.fundedNetworks(this.currentAccount?.address);
    // The extension worker opens no node connection until a wallet page or a site needs the wallet.
    if (this.workerSleepService.enabled) void this.networkService.suspend();
    this.injectFromStorage();
    this.init();
  }

  get authSubject() {
    return this.requestService.authSubject;
  }

  get getSubstrateApiMap() {
    return this.networkService.substrateApiHandler.api;
  }

  get getEvmApiMap() {
    return this.networkService.evmApiHandler.api;
  }

  get getTonApiMap() {
    return this.networkService.tonApiHandler.api;
  }

  get currentAccount() {
    return this.keyringService.currentAccountSubject.value;
  }

  getEvmApi(key: string) {
    return this.networkService.evmApiHandler.getApi(key);
  }

  getFromStorage(key: (keyof IState)[]) {
    return storage.get(key);
  }

  isReady() {
    return this.ready;
  }

  async injectFromStorage() {
    const { injectedProviders, providers } = await this.getFromStorage(['injectedProviders', 'providers']);

    if (injectedProviders) this.injectedProviders = new Map(injectedProviders);
    if (providers) this.providers = providers;
  }

  updateCurrentTabsUrl([tab]: chrome.tabs.Tab[]) {
    const revision = ++this.tabStatusRevision;
    let url: URL | undefined;
    try {
      if (tab?.url) url = new URL(tab.url);
    } catch { /* Browser-internal and malformed tabs have no dApp permission. */ }
    const isSelf = url?.hostname === EXTENSION_ID || url?.hostname === EXTENSION_HOSTNAME;
    const target = getTabAuthorizationTarget(tab?.url);
    if (!url || (!isSelf && !target)) {
      this.currentTabStatus = {
        isAuthorize: false,
        authorizeAccountsCount: 0,
        dAppName: '',
      };

      return;
    }

    const tabHostName = isSelf ? 'header.currentExtensionPage' : url.hostname;
    const tabAuthKey = isSelf ? null : target?.key;

    const cb = (authUrls: AuthUrls) => {
      if (revision !== this.tabStatusRevision) return;
      const auth = tabAuthKey ? authUrls[tabAuthKey] : undefined;
      const isAuthorize = auth?.isAllowed === true;

      this.currentTabStatus = {
        isAuthorize,
        authorizeAccountsCount: isAuthorize ? auth.authorizedAccounts.length : 0,
        dAppName: tabHostName,
      };
    };

    void this.requestService.getAuthorize(cb).catch(() => cb({}));
  }

  private async selectableAccounts() {
    const accounts = this.keyringService.getAllMainAccounts();
    if (!accounts.some((account) => account.meta.isMobile && account.meta.wcTopic)) return accounts;
    // A saved session record that cannot be read approves no mobile wallet; the wallet's own accounts stay selectable,
    // where start-up used to choose none.
    const policy = await new WalletConnectRetiredSessions().readPolicy().catch(() => {
      console.warn('[WalletConnect] The saved session record could not be read');

      return undefined;
    });
    return this.keyringService.getAllMainAccounts().filter((account) =>
      !account.meta.isMobile || (policy !== undefined && sessionIsApproved(policy, account.meta.wcTopic as string)));
  }

  async onInstall() {
    const revision = this.keyringService.currentAccountRevision;
    const selected = this.currentAccount;
    const accounts = await this.selectableAccounts();
    if (revision !== this.keyringService.currentAccountRevision || selected !== this.currentAccount) return;
    const storedAccount = existingCurrentAccount(this.currentAccount, accounts);

    if (storedAccount) {
      await this.setCurrentAccount(storedAccount);

      return;
    }

    const account = pickDefaultCurrentAccount(accounts);

    await this.setCurrentAccount(account ? toCurrentAccountInfo(account) : null);
  }

  // Start-up calls this once the wallet storage has been read. Chrome sends onInstalled only
  // on install or update, so a missing selection, or one whose account was removed, is
  // replaced here as well. A valid selection is not written again.
  async ensureCurrentAccount(): Promise<void> {
    const revision = this.keyringService.currentAccountRevision;
    const selected = this.currentAccount;
    const accounts = await this.selectableAccounts();
    if (revision !== this.keyringService.currentAccountRevision || selected !== this.currentAccount) return;

    if (existingCurrentAccount(this.currentAccount, accounts)) return;
    if (!this.currentAccount && !accounts.length) return;

    const account = pickDefaultCurrentAccount(accounts);

    await this.setCurrentAccount(account ? toCurrentAccountInfo(account) : null);
  }

  async getAuthInfo(url: string, fromList?: AuthUrls): Promise<AuthUrlInfo | undefined> {
    const auths = await this.requestService.getAuthList();
    const authList = fromList || auths;
    const shortenUrl = stripUrl(url);

    return authList[shortenUrl];
  }

  getEvmAuthorizationSnapshot(url: string) {
    return this.requestService.authRequestHandler.getEvmAuthorizationSnapshot(url);
  }

  disableNetworkMap(networkKey: string) {
    this.networkService.disableNetworkMap(networkKey);

    this.updateServiceInfo();

  }

  updateServiceInfo() {
    this.serviceInfoSubject.next({
      networkMap: this.networkService.networkMap,
      apiMap: this.networkService.getApiMap,
      currentAccountInfo: this.currentAccount,
    });
  }

  async setFavoriteNetwork(networkName: string, expectedAddress?: string, desired?: boolean): Promise<void> {
    const currentAccount = this.currentAccount;

    if (!currentAccount || (expectedAddress !== undefined && currentAccount.address !== expectedAddress)) {
      throw new Error('Selected wallet changed');
    }

    await this.networkService.toggleFavoriteNetwork(networkName, currentAccount.address, desired);
  }

  async setActiveNetworks(type: string) {
    if (!this.currentAccount) return;

    if (this.networkService.selectedNetworks[this.currentAccount.address] === type) return;

    this.networkService.selectedNetworks[this.currentAccount.address] = type;

    const activeNetworks = this.networkService.getActiveNetworks();

    Object.entries(this.networkService.networkMap).forEach(([networkName, network]) => {
      const networkKey = networkName.toLowerCase();

      network.active = activeNetworks.some(({ name }) => isSameString(name, networkKey));

      if (!network.active) this.networkService.destroyApi(network.name);
    });

    if (this.ready) this.networkService.initNetworkApis();

    this.networkService.updateNetworkStore();
    this.networkService.saveSelectedNetworks();

    this.updateServiceInfo();
  }

  /**
   * Connects a network a site uses (wallet_switchEthereumChain, a WalletConnect transaction) without changing the
   * wallet's network selection. setActiveNetworks(network) made that one network the selection, which hid the wallet's
   * other balances and disconnected every other network.
   */
  async activateDappNetwork(networkKey: string): Promise<void> {
    const network = this.networkService.getNetworkJson(networkKey);

    if (!network || network.disabled) return;
    // An active network's connection may have been closed while the wallet was quiet (WorkerSleepService).
    if (network.active) {
      if (this.ready && this.networkService.connectNetwork(network)) this.updateServiceInfo();

      return;
    }

    this.networkService.networkMap[network.name].active = true;

    if (this.ready) this.networkService.initNetworkApis();

    this.networkService.updateNetworkStore();
    this.updateServiceInfo();
  }

  getActiveNetworksCurrentWallet(address: string) {
    const uniqNetworks = new Set<NetworkJson>();
    const networks = this.networkService.networkValues;
    const selectedNetwork = this.networkService.selectedNetworks[address];

    if (selectedNetwork === ALL_NETWORKS) return networks;

    if (selectedNetwork === POPULAR_NETWORKS) {
      const popular = networks.filter((el) => el.rank !== undefined);
      popular.forEach((el) => uniqNetworks.add(el));

      return uniqNetworks;
    }

    if (selectedNetwork === FAVORITE_NETWORKS) {
      const favorite = networks.filter((el) => el.favorite.length && el.favorite.includes(address));

      favorite.forEach((el) => uniqNetworks.add(el));

      return uniqNetworks;
    }

    const singleNetwork = networks.find((network) => network.name === selectedNetwork);

    if (singleNetwork) uniqNetworks.add(singleNetwork);

    return uniqNetworks;
  }

  getAllAddresses(): string[] {
    return Object.keys(accounts.subject.value);
  }

  // List all providers the extension is exposing
  rpcListProviders(): ResponseRpcListProviders {
    return Object.keys(this.providers).reduce((acc, key) => {
      acc[key] = this.providers[key].meta;

      return acc;
    }, {} as ResponseRpcListProviders);
  }

  rpcSend(request: RequestRpcSend, port: Port): Promise<JsonRpcResponse<unknown>> {
    const provider = this.injectedProviders.get(port);

    assert(provider, 'Cannot call pub(rpc.subscribe) before provider is set');

    return provider.send(request.method, request.params).catch(passNodeAnswer);
  }

  // Start a provider, return its meta
  rpcStartProvider(key: string, port: Port): ProviderMeta {
    if (!Object.keys(this.providers).includes(key)) throw new SiteError(`Provider ${key} is not exposed by extension`);

    if (this.injectedProviders.get(port)) {
      return this.providers[key].meta;
    }

    // Instantiate the provider
    this.injectedProviders.set(port, this.providers[key].start());
    storage.set({ injectedProviders: this.injectedProviders });

    // Close provider connection when page is closed
    port.onDisconnect.addListener((): void => {
      const provider = this.injectedProviders.get(port);

      if (provider) {
        withErrorLog(() => provider.disconnect());
      }

      this.injectedProviders.delete(port);

      storage.set({ injectedProviders: this.injectedProviders });
    });

    return this.providers[key].meta;
  }

  rpcSubscribe(
    { method, params, type }: RequestRpcSubscribe,
    cb: ProviderInterfaceCallback,
    port: Port
  ): Promise<number | string> {
    const provider = this.injectedProviders.get(port);

    assert(provider, 'Cannot call pub(rpc.subscribe) before provider is set');

    return provider.subscribe(type, method, params, cb).catch(passNodeAnswer);
  }

  rpcSubscribeConnected(_request: null, cb: ProviderInterfaceCallback, port: Port): void {
    const provider = this.injectedProviders.get(port);

    assert(provider, 'Cannot call pub(rpc.subscribeConnected) before provider is set');

    cb(null, provider.isConnected); // Immediately send back current isConnected

    provider.on('connected', () => cb(null, true));
    provider.on('disconnected', () => cb(null, false));
  }

  rpcUnsubscribe(request: RequestRpcUnsubscribe, port: Port): Promise<boolean> {
    const provider = this.injectedProviders.get(port);

    assert(provider, 'Cannot call pub(rpc.unsubscribe) before provider is set');

    return provider.unsubscribe(request.type, request.method, request.subscriptionId);
  }

  async saveMetadata(meta: MetadataDef): Promise<void> {
    await this.requestService.saveMetadata(meta);

    addMetadata(meta);
  }

  getAccountAddress(): string {
    return this.currentAccount?.address ?? '';
  }

  async init(): Promise<void> {
    const run = this.load();

    this.initialization = run;
    try {
      await run;
    } finally {
      if (this.initialization === run) this.initialization = undefined;
    }
  }

  private async load(): Promise<void> {
    const wasReady = this.ready;
    await this.eventService.waitCryptoReady;
    await Promise.all([
      this.networkService.initNetworkMap(),
      this.actionCapabilityService.init(),
      this.sendKillSwitchService.init(),
      this.dappSigningKillSwitchService.init(),
      this.soraDisclaimerService.init(),
    ]);

    const accounts = this.keyringService.getAllMainAccounts();

    accounts.forEach(({ address, meta }) => {
      const { walletEcosystem } = meta as FWKeyringMeta;

      return this.balanceService.generateDefaultBalance(address, walletEcosystem!);
    });

    await this.balanceService.hydrateBalanceStorage(accounts.map(({ address }) => address));
    // A page that asked while the worker started gets the stored balances now, before they are read again.
    void this.balanceService.publishBalance();

    this.ready = true; // Set true if chain json is parsed and data is preped for init apis
    // The scam service loads the list when the worker starts. The daily refresh, or a start whose load failed, loads it again.
    if (wasReady || !this.scamService.scamMap) this.scamService.refreshScamAddressList();

    // A quiet wallet loads its settings and cached balances but opens nothing until restore() runs this again.
    if (this.networkService.suspended) {
      this.networksConnected = false;
    } else {
      this.networkService.initNetworkApis();
      this.onReady();
      this.networksConnected = true;
    }
    this.updateServiceInfo();
    void this.runAssetDiscovery();
  }

  /**
   * A wallet page opened while the wallet was awake: what was read longer ago than a moment is read again, so the page
   * does not show balances from before it was last closed. A wallet that was quiet reads everything as it reconnects.
   */
  onWalletPageOpened(): void {
    if (!this.ready || !this.networksConnected) return;

    void this.subscriptionService.refreshCurrentWallet({ maxAgeMs: PAGE_OPEN_REFRESH_AGE_MS }).catch(() => undefined);
  }

  /** Runs the discovery sweep when it is due. The worker keeps its connections meanwhile and closes what it opened. */
  runAssetDiscovery(options?: RunAssetDiscoverySweepOptions) {
    const release = this.workerSleepService.hold();

    return this.assetDiscoverySweepService.runIfDue(options).finally(release);
  }

  /**
   * Work that keeps the node connections open after the last wallet page closed: a request waiting for the person, a
   * WalletConnect session of either role, an Iroha Connect session.
   */
  private hasOpenWork(): boolean {
    const irohaConnectPhase = this.irohaConnectService.snapshot.phase;

    return (
      this.requestService.numRequests > 0 ||
      this.walletConnectService.sessions.length > 0 ||
      this.walletConnectDappService.sessions.length > 0 ||
      (irohaConnectPhase !== 'idle' && irohaConnectPhase !== 'error')
    );
  }

  /**
   * Closes everything that kept the extension worker running once nothing needs the wallet (WorkerSleepService): the
   * jobs, the balance subscriptions and every node connection. Cached balances stay in memory and storage.
   */
  private async quiet(): Promise<void> {
    this.networksConnected = false;
    this.cronService.stop();
    this.subscriptionService.stop();
    this.poolsService.unsubscribePools();
    await this.networkService.suspend();
  }

  /** Opens the connections, subscriptions and jobs again, through init() as the daily refresh does. */
  private async restore(): Promise<void> {
    this.networkService.resume();
    // A start-up or refresh in progress opens them itself unless it had passed that step.
    await this.initialization?.catch(() => undefined);
    if (!this.networksConnected) await this.init();
  }

  private async scanDiscoveryNetwork(registryNetwork: NetworkJson): Promise<void> {
    const network = this.networkService.networkMap[registryNetwork.name];
    if (!network) return;
    // Every wallet's balances on a network the wallets follow are read by the wallet itself, when it starts and when the
    // network is added (SubscriptionService). Reading them here as well competed with that first read for the same nodes.
    if (network.active) return;

    const ecosystem = network.ecosystem;
    const accounts = this.keyringService.getAllMainAccounts();
    // A Substrate network is connected once for every wallet of the sweep: each connection downloads its metadata.
    const substrateKey = network.name.toLowerCase();
    const substrateWasActive = network.active;
    let substrateApi = this.getSubstrateApiMap[substrateKey]?.api;
    let substrateReady: Promise<void> | undefined;
    const connectSubstrate = () => substrateReady ??= (async () => {
      if (!substrateApi) {
        const initializing = this.networkService.substrateApiHandler.initApi(network);
        // Capture the installed API before yielding; a concurrent reconnect can replace it.
        substrateApi = this.getSubstrateApiMap[substrateKey]?.api;
        await initializing;
      }
      const api = this.getSubstrateApiMap[substrateKey]?.api;
      if (api) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([api.isReady, new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error('discovery_api_timeout')), 15_000);
          })]);
        } finally {
          clearTimeout(timeout);
        }
      }
    })();

    try {
      for (const account of accounts) {
        const meta = account.meta as FWKeyringMeta;
        const publicAccounts = meta.universalWallet?.publicAccounts ?? [];
        const publicAddress = (walletEcosystem: WalletEcosystem) =>
          publicAccounts.find(
            (item) =>
              item.ecosystem === walletEcosystem &&
              (!item.chainId || isSameString(item.chainId, network.chainId) || item.chainId.includes(network.chainId))
          )?.address;
        const supports = (walletEcosystem: WalletEcosystem) =>
          walletEcosystemOf(account.address, meta.walletEcosystem) === walletEcosystem ||
          publicAccounts.some((item) => item.ecosystem === walletEcosystem);
        const evmAddress = resolveAssetDiscoveryEvmAddress({
          primaryAddress: account.address,
          primaryEcosystem: meta.walletEcosystem,
          ethereumAddress: meta.ethereumAddress,
          publicAccounts,
        });
        const supportsSubstrate = supports(WalletEcosystem.Substrate);

        if (ecosystem === 'solana' && supports(WalletEcosystem.Solana)) {
          await this.balanceService.solanaBalanceService.fetchBalance({
            address: account.address,
            solanaAddress: meta.solanaAddress ?? publicAddress(WalletEcosystem.Solana),
            networks: [network.name],
          });
        } else if (ecosystem === 'bitcoin' && supports(WalletEcosystem.Bitcoin)) {
          await this.balanceService.bitcoinBalanceService.fetchBalance({
            address: account.address,
            bitcoinAddress: meta.bitcoinAddress,
            bitcoinTestnetAddress: meta.bitcoinTestnetAddress,
            networks: [network.name],
          });
        } else if (ecosystem === 'iroha' && supports(WalletEcosystem.Iroha)) {
          await this.balanceService.irohaBalanceService.fetchBalance({
            address: account.address,
            irohaAddress: meta.irohaAddress ?? publicAddress(WalletEcosystem.Iroha),
            networks: [network.name],
          });
        } else if (ecosystem === 'ton' && supports(WalletEcosystem.Ton)) {
          if (!this.getTonApiMap[network.name.toLowerCase()]) await this.networkService.tonApiHandler.initApi(network);
          await this.balanceService.tonBalanceService.fetchBalance(account.address, [network.name]);
        } else if (ecosystem === 'ethereum' && evmAddress) {
          const wasActive = network.active;
          const networkKey = network.name.toLowerCase();
          let discoveryApi = this.getEvmApi(network.name)?.api;
          try {
            if (!discoveryApi) {
              this.networkService.evmApiHandler.initEvmApi(network);
              discoveryApi = this.getEvmApiMap[networkKey]?.api;
            }
            await this.balanceService.evmBalanceService.fetchBalance({
              ethereumAddress: evmAddress,
              networks: [network.name.toLowerCase()],
              force: true,
            });
          } finally {
            const currentNetwork = this.networkService.networkMap[network.name];
            if (!wasActive && currentNetwork?.active === false && discoveryApi &&
                this.getEvmApiMap[networkKey]?.api === discoveryApi) {
              this.networkService.evmApiHandler.destroyApi(network.name);
            }
          }
        } else if (
          canScanSubstrateBackedDiscoveryNetwork(ecosystem, supportsSubstrate, evmAddress)
        ) {
          await connectSubstrate();
          await this.balanceService.substrateBalanceService.fetchBalance({
            address: publicAddress(WalletEcosystem.Substrate) ?? (supportsSubstrate ? account.address : evmAddress),
            ethereumAddress: evmAddress,
            networks: [network.name],
          });
        }
      }
    } finally {
      const currentNetwork = this.networkService.networkMap[network.name];
      if (substrateReady && !substrateWasActive && currentNetwork?.active === false && substrateApi &&
          this.getSubstrateApiMap[substrateKey]?.api === substrateApi) {
        await this.networkService.substrateApiHandler.destroyApi(network.name);
      }
    }
  }

  updateNetworkForNewWallet(address: string) {
    this.setActiveNetworks(this.networkService.selectedNetworks[address] ?? ALL_NETWORKS);
  }

  async updateCurrentAccount(
    { address, walletEcosystem = WalletEcosystem.Substrate }: RequestUpdateCurrentAccount,
    isNew = true,
    selectionContext?: { assertCurrent: () => void; onCommitted?: () => void }
  ): Promise<boolean> {
    if (isEthereumAddress(address)) {
      // A linked Ethereum key is selected through its parent wallet. An independently imported one is a wallet of its
      // own, whichever ecosystem the caller assumed (a restored file names none).
      const wallet = this.keyringService.getAllMainAccounts().find((account) => isSameString(account.address, address));

      if (!wallet) return false;

      address = wallet.address;
      walletEcosystem = WalletEcosystem.Evm;
    }

    this.balanceService.generateDefaultBalance(address, walletEcosystem);

    await this.saveCurrentAccountAddress(address, walletEcosystem, () => {
      this.keyringService.triggerWalletsSubscription(address, walletEcosystem);

      const activeValue = this.networkService.selectedNetworks[address] ??
        (walletEcosystem === WalletEcosystem.Ton ? 'Ton Mainnet' : POPULAR_NETWORKS);

      if (isNew) this.setActiveNetworks(activeValue);

      this.nftService.publishNfts();
      if (isNew && this.ready) void this.runAssetDiscovery({ force: true });
      selectionContext?.onCommitted?.();
    }, selectionContext?.assertCurrent);

    return true;
  }

  async setCurrentAccount(
    data: CurrentAccountState, callback: () => void = () => null, assertCurrent?: () => void
  ): Promise<void> {
    const updateContext = (committed: CurrentAccountState) => {
      this.poolsService.unsubscribePools();
      // The selected-wallet record written by 1.x-2.7.x has no walletEcosystem.
      const pair = committed?.address && !committed.isMobile &&
        walletEcosystemOf(committed.address, committed.walletEcosystem) === WalletEcosystem.Substrate
        ? this.keyringService.getPair(committed.address) : undefined;
      const soraAccount = pair ? { json: null, pair } : undefined;
      // The SDK exposes these fields as protected; clear the old signing pair
      // when the selected wallet has no local Substrate key, including recovery.
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      //@ts-ignore
      apiSora.account = soraAccount;
      this.updateServiceInfo();
    };
    await this.keyringService.setCurrentAccount(data, (committed) => {
      updateContext(committed);
      callback();
    }, assertCurrent, updateContext);
  }

  async saveCurrentAccountAddress(
    address: string,
    walletEcosystem: WalletEcosystem,
    callback?: (account: CurrentAccountState) => void,
    assertCurrent?: () => void
  ) {
    if (address === '') return this.setCurrentAccount(null, () => callback?.(null), assertCurrent);

    const {
      meta: {
        isMobile,
        wcTopic,
        name,
        ethereumAddress,
        bitcoinAddress,
        bitcoinTestnetAddress,
        solanaAddress,
        irohaAddress,
        irohaPublicKeyHex,
      },
    } = this.keyringService.getAccount(address, walletEcosystem) ?? this.keyringService.getAddress(address)!;

    const accountInfo: CurrentAccountInfo = {
      address,
      isMobile: !!(isMobile as boolean),
      wcTopic: typeof wcTopic === 'string' ? wcTopic : undefined,
      name: name as string,
      // The stored record of an independently imported key links no other address: its own is the Ethereum one.
      ethereumAddress: isEthereumAddress(address) ? address : (ethereumAddress as string) ?? '',
      bitcoinAddress: bitcoinAddress as string | undefined,
      bitcoinTestnetAddress: bitcoinTestnetAddress as string | undefined,
      solanaAddress: solanaAddress as string | undefined,
      irohaAddress: irohaAddress as string | undefined,
      irohaPublicKeyHex: irohaPublicKeyHex as string | undefined,
      walletEcosystem,
    };

    await this.setCurrentAccount(accountInfo, () => callback?.(accountInfo), assertCurrent);
  }

  cleanupDeletedAccount(address: string, linkedEthereumAddress?: string) {
    if (this.networkService.selectedNetworks[address]) {
      delete this.networkService.selectedNetworks[address];

      // Not before the saved choices were read; they would all be replaced.
      this.networkService.saveSelectedNetworks();
    }

    // The keyring can no longer resolve the removed wallet's linked address.
    const owner = isEthereumAddress(address) ? address : linkedEthereumAddress;
    if (owner && !this.keyringService.isEthereumAccountLinkedElsewhere(owner, address) &&
      !this.keyringService.getAddresses().some(({ meta }) => isSameString(meta.ethereumAddress as string, owner))) {
      this.nftService.deleteSavedNfts(owner);
    }
    this.balanceService.deleteBalance(address);
  }

  getAddressList(value = false): Record<string, boolean> {
    const addressList = Object.keys(accounts.subject.value);

    return addressList.reduce((addressList, v) => ({ ...addressList, [v]: value }), {});
  }

  private onReady() {
    this.subscriptionService.start();
    this.cronService.start();

    this.ready = true;
  }

  getCurrentAddress(network: NetworkName, _currentAccount?: CurrentAccountState): string {
    const currentAccount = _currentAccount ?? this.currentAccount;
    const networkProfile = this.networkService.networkValues.find(({ name }) => isSameString(name, network));
    const irohaNetwork = this.getIrohaExpectedNetwork(networkProfile);
    const ecosystem = networkProfile?.ecosystem;

    if (irohaNetwork) return this.formatIrohaAddress(currentAccount!, irohaNetwork);
    if (ecosystem === WalletEcosystem.Solana) return currentAccount!.solanaAddress ?? currentAccount!.address;
    if (ecosystem === WalletEcosystem.Bitcoin) return this.formatBitcoinAddress(currentAccount!, network);
    return isEthereumNetwork(network) ? currentAccount!.ethereumAddress : currentAccount!.address;
  }

  private getNetworkEcosystem(networkName: string) {
    return this.networkService.networkValues.find(({ name }) => isSameString(name, networkName))?.ecosystem;
  }

  private getBitcoinExpectedNetwork(networkName: string): BitcoinNetworkKind {
    const network = this.networkService.networkValues.find(({ name }) => isSameString(name, networkName));
    const contract = `${network?.chainId ?? ''} ${network?.name ?? ''} ${networkName}`.toLowerCase();

    return contract.includes('testnet') ? 'testnet' : 'mainnet';
  }

  private getIrohaExpectedNetwork(network: NetworkJson | undefined): IrohaNetworkInput | null {
    if (!network) return null;

    try {
      return resolveCanonicalIrohaAddressNetwork(network.chainId);
    } catch (error) {
      if (network.ecosystem === WalletEcosystem.Iroha) throw error;

      return null;
    }
  }

  private formatIrohaAddress({ address, irohaAddress, irohaPublicKeyHex }: Wallet, network: IrohaNetworkInput): string {
    if (irohaPublicKeyHex) {
      try {
        return encodeIrohaI105Address(irohaPublicKeyHex, network);
      } catch {
        return irohaAddress ?? address;
      }
    }

    return irohaAddress ?? address;
  }

  private formatBitcoinAddress({ address, bitcoinAddress, bitcoinTestnetAddress }: Wallet, networkName: string): string {
    if (this.getBitcoinExpectedNetwork(networkName) === 'testnet') return bitcoinTestnetAddress ?? address;

    return bitcoinAddress ?? address;
  }

  formatAddress(
    {
      address,
      ethereumAddress,
      bitcoinAddress,
      bitcoinTestnetAddress,
      solanaAddress,
      irohaAddress,
      irohaPublicKeyHex,
    }: Wallet,
    networkName: string = 'westend'
  ): string {
    const network = this.networkService.networksGithub.find(({ name }) => isSameString(name, networkName)) ??
      this.networkService.networkValues.find(({ name }) => isSameString(name, networkName));
    const irohaNetwork = this.getIrohaExpectedNetwork(network);
    const ecosystem = network?.ecosystem ?? this.getNetworkEcosystem(networkName);

    if (irohaNetwork)
      return this.formatIrohaAddress({ address, ethereumAddress, irohaAddress, irohaPublicKeyHex }, irohaNetwork);
    if (ecosystem === WalletEcosystem.Solana) return solanaAddress ?? address;
    if (ecosystem === WalletEcosystem.Bitcoin)
      return this.formatBitcoinAddress({ address, ethereumAddress, bitcoinAddress, bitcoinTestnetAddress }, networkName);

    const isEthereumNet = isEthereumNetwork(networkName);

    if (isEthereumNet) return ethereumAddress;

    // the only case for try/catch
    // if the user used ethereum account instead of a substratum account(via json or private key)
    try {
      return this.keyringService.encodeAddress(address, network?.addressPrefix);
    } catch {
      return ethereumAddress;
    }
  }

  isSameAddress(wallet1: Wallet, wallet2: Wallet): boolean {
    return this.formatAddress(wallet1) === this.formatAddress(wallet2);
  }

  async switchEvmNetworkByUrl(shortenUrl: string, networkKey: string): Promise<void> {
    await this.requestService.getAuthList();
    const initial = this.getEvmAuthorizationSnapshot(shortenUrl);
    if (!initial.authorization?.isAllowed || !initial.authorization.evmAuthorizedAccount)
      throw new Error('EVM account is not authorized for this site');
    await this.activateDappNetwork(networkKey);
    await this.requestService.mutateAuthorizations((entries) => {
      if (this.getEvmAuthorizationSnapshot(shortenUrl).revision !== initial.revision || !entries[shortenUrl])
        throw new Error('Site authorization changed during network activation');
      entries[shortenUrl].currentEvmNetworkKey = networkKey;
    });
  }
}
