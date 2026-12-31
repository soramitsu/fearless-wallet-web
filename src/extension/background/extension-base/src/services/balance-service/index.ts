import { APIItemState } from '@extension-base/api/types/networks';
import { BALANCE_PUBLISH_DELAY_MS, BALANCE_PUBLISH_MAX_WAIT_MS } from '@extension-base/services/balance-service/publishTiming';
import { storage } from '@extension-base/stores/Storage';
import { Subject } from 'rxjs';
import { PREP_NETWORKS_NAME } from '@extension-base/const/networks';
import { getAssetOptions } from '@extension-base/api/substrate';
import { type GetBalancesProps } from '../subscription-service';
import { TonBalance } from '../ton-balance/TonBalance';
import SubstrateBalanceService from './SubstrateBalanceService';
import EvmBalanceService from './EvmBalanceService';
import SolanaBalanceService from './SolanaBalanceService';
import BitcoinBalanceService from './BitcoinBalanceService';
import IrohaBalanceService from './IrohaBalanceService';
import type State from '@extension-base/background/handlers/State';
import type { BalanceItem, NetworkScanState } from '@extension-base/api/evm/types';
import type { NetworkJson } from '@extension-base/types';
import type {
  BalanceMap,
  BalanceJson,
  IState,
  RequestTotalBalances,
  ResponseTotalBalances,
  RequestPortfolioHoldings,
  ResponsePortfolioHoldings,
  ResponseBalanceRequest,
  TokenGroup,
} from '@extension-base/background/types/types';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { getMockAssets } from '@/extension/background/extension-base/src/background/helpers/assets';
import { isSameString, isTonNetwork } from '@/helpers';
import { type RelayChainName, WalletEcosystem, type NetworkName } from '@/interfaces';
import { buildPortfolioSummary, createAssetKey, getPortfolioAssetId } from '@/portfolio/assetIdentity';
import { buildWalletHoldings } from '@/portfolio/dashboard/holdings';
import { tonWalletRaw } from '@/util/tonTransferPlan';
import { labelLegacyEthereumXor } from '@/portfolio/legacyEthereumXor';

const MAX_HIDDEN_KEYS_PER_WALLET = 5000;

/** Keeps only string keys, per string address; the request only labels a total and never moves value. */
function sanitizeHiddenKeysByAddress(value: unknown): Record<string, string[]> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};

  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
      .map(([address, keys]) => [
        address,
        keys.filter((key): key is string => typeof key === 'string').slice(0, MAX_HIDDEN_KEYS_PER_WALLET),
      ])
  );
}

interface NetworkBalanceRefresh {
  failed: boolean;
  coversNetwork: boolean;
  unknownFailure?: boolean;
}

type BalanceStorage = Pick<IState, 'assetBalances' | 'networkScanStates'>;

type NetworkFinder = (chain: string) => NetworkJson | undefined;

interface BalanceStorageMutation {
  /** Applies one change to the copy read for this write and names the keys it changed. */
  apply: (stored: BalanceStorage) => (keyof BalanceStorage)[];
  resolve: () => void;
  reject: (error: unknown) => void;
}

// Balance changes this close together share one read and one write of the cache, which holds every wallet's assets.
export const BALANCE_STORAGE_WRITE_DELAY_MS = 200;

export default class BalanceService {
  substrateBalanceService: SubstrateBalanceService;
  evmBalanceService: EvmBalanceService;
  tonBalanceService: TonBalance;
  solanaBalanceService: SolanaBalanceService;
  bitcoinBalanceService: BitcoinBalanceService;
  irohaBalanceService: IrohaBalanceService;
  balanceMap: BalanceMap = {};
  networkScanStates: Record<string, Record<string, NetworkScanState>> = {};
  balanceSubject = new Subject<BalanceJson>();
  private balanceStorageMutation = Promise.resolve();
  private pendingBalanceStorageMutations: BalanceStorageMutation[] = [];
  private balanceStorageWriteTimer?: ReturnType<typeof setTimeout>;
  private networkRefreshQueue = new Map<string, Promise<unknown>>();
  private activeNetworkRefreshes = new Map<string, NetworkBalanceRefresh>();

  constructor(private state: State) {
    this.substrateBalanceService = new SubstrateBalanceService(state);
    this.evmBalanceService = new EvmBalanceService(state);
    this.tonBalanceService = new TonBalance(state);
    this.solanaBalanceService = new SolanaBalanceService(state);
    this.bitcoinBalanceService = new BitcoinBalanceService(state);
    this.irohaBalanceService = new IrohaBalanceService(state);
  }

  public async hydrateBalanceStorage(addresses: string[]): Promise<void> {
    const { assetBalances, networkScanStates } = await storage.get(['assetBalances', 'networkScanStates']);
    // One pass over the registry and one key per balance for the whole restore. Searching every balance of the wallet,
    // and the registry for each of them, for every saved row took ~190 ms of each worker start or wake (five wallets).
    const findNetwork = this.networkFinder();

    addresses.forEach((address) => {
      this.networkScanStates[address] = { ...(networkScanStates?.[address] ?? {}) };
      const cached = assetBalances?.[address];
      if (!cached) return;
      if (!this.balanceMap[address]) this.balanceMap[address] = [];

      // Where each balance is, by its network name and cache key. The first one in list order wins, as a search finds it.
      const places = new Map<string, { group: TokenGroup; index: number }>();
      const placeKey = (chain: string, key: string) => `${chain.toLowerCase()}\n${key}`;
      const addPlace = (group: TokenGroup, index: number) => {
        const { name } = group.balances[index];

        if (typeof name !== 'string') return;

        const key = placeKey(name, this.getStorageAssetKey(name, group.balances[index], findNetwork));

        if (!places.has(key)) places.set(key, { group, index });
      };

      this.balanceMap[address].forEach((group) => group.balances.forEach((_, index) => addPlace(group, index)));

      Object.entries(cached).forEach(([storedKey, cachedItem]) => {
        if (!cachedItem?.id || !cachedItem.chain || cachedItem.state !== APIItemState.READY) return;
        if (storedKey !== this.getStorageAssetKey(cachedItem.chain, cachedItem, findNetwork)) return;

        const item = this.withRegistryPriceId(this.asRegistryBalanceIfListed(cachedItem, findNetwork), findNetwork);
        if (item.type === 'jetton' && isTonNetwork(item.chain)) {
          // Older cache entries could carry the display label in the network field.
          if (item.address !== address || !tonWalletRaw(item.walletAddress)) return;
          // Scan failures leave the last successful amount in storage for display.
          // Keep the affected token unavailable for transfer after a worker restart.
          if (this.networkScanStates[address][item.chain]?.failedAssetKeys?.includes(storedKey)) {
            item.state = APIItemState.ERROR;
          }
          if (!isSameString(item.name, item.chain)) item.tokenName ??= item.name;
          item.name = item.chain;
        }
        const place = places.get(placeKey(item.chain, storedKey));

        if (place) {
          const { group, index } = place;

          group.balances[index] = { ...group.balances[index], ...item };
          if ('priceId' in item) group.priceId = item.priceId;
          return;
        }

        const sameAssetGroup = this.findIndexerAssetGroup(address, item.id, item.relayChain);

        if (sameAssetGroup) {
          sameAssetGroup.balances.push({ ...item });
          addPlace(sameAssetGroup, sameAssetGroup.balances.length - 1);
          return;
        }

        const group: TokenGroup = {
          balances: [{ ...item }],
          groupId: item.id,
          icon: item.assetIcon ?? item.icon,
          mainNetwork: item.chain,
          priceId: item.priceId,
          providers: [],
          relayChain: item.relayChain as RelayChainName,
          symbol: item.symbol,
          tokenName: item.tokenName || item.symbol,
        };

        this.balanceMap[address].push(group);
        addPlace(group, 0);
      });
    });
  }

  getAccountBalance(address: string) {
    return this.balanceMap[address];
  }

  /** Lower-case names of the networks where the wallet's balances hold something, saved ones included. */
  fundedNetworks(address?: string): Set<string> {
    const funded = new Set<string>();
    const holds = (amount?: string) => typeof amount === 'string' && /[1-9]/.test(amount);

    for (const { balances } of (address && this.balanceMap[address]) || []) {
      for (const balance of balances) {
        if ([balance.total, balance.transferable, balance.free, balance.reserved, balance.locked, balance.frozen].some(holds)) {
          funded.add(balance.name.toLowerCase());
        }
      }
    }

    return funded;
  }

  deleteBalance(address: string) {
    if (!this.balanceMap[address]) return;

    delete this.balanceMap[address];
    delete this.networkScanStates[address];
  }

  public updateBalanceStore(networkKey: string, item: BalanceItem, address: string) {
    const itemSnapshot = { ...item };
    // SDK addresses own functions that IndexedDB cannot clone. Use the same
    // plain byte representation in IndexedDB and extension JSON storage.
    if (item.type === 'jetton' && item.walletAddress) {
      const { workChain, hash } = item.walletAddress;
      itemSnapshot.walletAddress = {
        workChain,
        hash: hash instanceof Uint8Array ? { type: 'Buffer', data: Array.from(hash) } : hash,
      };
    }
    const scan = this.activeNetworkRefreshes.get(JSON.stringify([address, networkKey]));
    // Preserve the read outcome before touching storage: a failed cache read must not hide an RPC failure.
    if (scan && itemSnapshot.state === APIItemState.ERROR) scan.failed = true;

    return this.enqueueBalanceStorageMutation((stored) =>
      this.updateBalanceStorage(networkKey, address, itemSnapshot, stored)
    ).catch(() => {
      // This scan cannot confirm its saved balances if an intermediate cache update was lost.
      if (scan) scan.failed = true;
      console.warn('A balance could not be saved');
    });
  }

  public async refreshNetworkBalances<T>(
    chain: string, address: string, refresh: () => Promise<T>, coversNetwork: boolean
  ): Promise<T> {
    const key = JSON.stringify([address, chain]);
    const previous = this.networkRefreshQueue.get(key) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(async () => {
      const scan: NetworkBalanceRefresh = { failed: false, coversNetwork };
      this.activeNetworkRefreshes.set(key, scan);

      try {
        return await refresh();
      } catch (error) {
        scan.failed = true;
        throw error;
      } finally {
        try {
          // Asset writes are queued synchronously by setBalanceItem. Finish only after all of them persist.
          await this.enqueueBalanceStorageMutation((stored) => this.finishNetworkRefresh(chain, address, scan, stored));
        } finally {
          this.activeNetworkRefreshes.delete(key);
        }
      }
    });
    this.networkRefreshQueue.set(key, pending);

    try {
      return await pending;
    } finally {
      if (this.networkRefreshQueue.get(key) === pending) this.networkRefreshQueue.delete(key);
    }
  }

  private finishNetworkRefresh(
    chain: string, address: string, scan: NetworkBalanceRefresh, stored: BalanceStorage
  ): (keyof BalanceStorage)[] {
    const accountScanStates = { ...(stored.networkScanStates[address] ?? {}) };
    const previous = accountScanStates[chain];
    // A refresh of the whole network that failed nowhere read every asset the network lists. A failure still on record
    // belongs to an asset it has dropped, which nothing would ever read again to clear it.
    const failed = scan.failed ||
      (!scan.coversNetwork && (Boolean(previous?.failedAssetKeys?.length) || Boolean(scan.unknownFailure)));
    const now = Date.now();
    accountScanStates[chain] = {
      lastAttempt: now,
      lastSuccess: failed ? previous?.lastSuccess : now,
      stale: failed,
      coverage: previous?.coverage ?? 'limited',
      ...(failed ? { error: 'balance_scan_failed', failedAssetKeys: previous?.failedAssetKeys } : {}),
    };
    stored.networkScanStates[address] = accountScanStates;
    this.networkScanStates[address] = accountScanStates;
    this.state.timeoutService.lazyNext('setBalanceItem', () => this.publishBalance(), BALANCE_PUBLISH_DELAY_MS, BALANCE_PUBLISH_MAX_WAIT_MS);

    return ['networkScanStates'];
  }

  public deleteBalanceStore(
    networkKey: string,
    identity: Pick<BalanceItem, 'id'> & Partial<BalanceItem>,
    address: string
  ) {
    const identitySnapshot = { ...identity };
    return this.enqueueBalanceStorageMutation((stored) =>
      this.deleteBalanceStorage(networkKey, identitySnapshot, address, stored)
    );
  }

  /** Resolves once the change is written, together with every other change made within the write delay. */
  private enqueueBalanceStorageMutation(apply: BalanceStorageMutation['apply']): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.pendingBalanceStorageMutations.push({ apply, resolve, reject });
      this.balanceStorageWriteTimer ??= setTimeout(() => {
        this.balanceStorageWriteTimer = undefined;
        this.balanceStorageMutation = this.balanceStorageMutation.then(() => this.writeBalanceStorage());
      }, BALANCE_STORAGE_WRITE_DELAY_MS);
    });
  }

  /**
   * Reads the cache once, applies the queued changes in the order they were made and writes the changed keys once.
   * Reading first keeps what other wallets and earlier writes stored.
   */
  private async writeBalanceStorage(): Promise<void> {
    const mutations = this.pendingBalanceStorageMutations.splice(0);

    if (!mutations.length) return;

    try {
      const { assetBalances, networkScanStates } = await storage.get(['assetBalances', 'networkScanStates']);
      const stored: BalanceStorage = {
        assetBalances: { ...(assetBalances ?? {}) },
        networkScanStates: { ...(networkScanStates ?? {}) },
      };
      const changed = new Set<keyof BalanceStorage>();
      const failures = mutations.map(({ apply }) => {
        try {
          apply(stored).forEach((key) => changed.add(key));

          return undefined;
        } catch (error) {
          return { error };
        }
      });
      const write: Partial<BalanceStorage> = {};

      if (changed.has('assetBalances')) write.assetBalances = stored.assetBalances;
      if (changed.has('networkScanStates')) write.networkScanStates = stored.networkScanStates;
      if (changed.size) await storage.set(write);

      mutations.forEach(({ resolve, reject }, index) => {
        const failure = failures[index];

        if (failure) reject(failure.error);
        else resolve();
      });
    } catch (error) {
      mutations.forEach(({ reject }) => reject(error));
    }
  }

  private deleteBalanceStorage(
    chain: string,
    identity: Pick<BalanceItem, 'id'> & Partial<BalanceItem>,
    address: string,
    stored: BalanceStorage
  ): (keyof BalanceStorage)[] {
    const canonicalForAccount = { ...(stored.assetBalances[address] ?? {}) };
    const canonicalKey = this.getStorageAssetKey(chain, identity);

    if (!canonicalForAccount[canonicalKey]) return [];

    delete canonicalForAccount[canonicalKey];
    if (Object.keys(canonicalForAccount).length) stored.assetBalances[address] = canonicalForAccount;
    else delete stored.assetBalances[address];

    return ['assetBalances'];
  }

  private updateBalanceStorage(
    chain: string, address: string, item: BalanceItem, stored: BalanceStorage
  ): (keyof BalanceStorage)[] {
    if (item.state !== APIItemState.READY && item.state !== APIItemState.ERROR) return [];

    const accountScanStates = { ...(stored.networkScanStates[address] ?? {}) };
    const previousScan = accountScanStates[chain];
    const now = Date.now();
    const coverage = item.scanCoverage ?? previousScan?.coverage ?? 'limited';
    const canonicalKey = this.getStorageAssetKey(chain, item);
    const failedAssetKeys = new Set(previousScan?.failedAssetKeys ?? []);
    const scan = this.activeNetworkRefreshes.get(JSON.stringify([address, chain]));
    if (scan) scan.unknownFailure ??= Boolean(previousScan?.stale && !previousScan.failedAssetKeys?.length);

    if (item.state === APIItemState.ERROR) {
      failedAssetKeys.add(canonicalKey);
      if (scan) scan.failed = true;
    } else {
      failedAssetKeys.delete(canonicalKey);
    }
    // A successful asset cannot clear another asset's failure, or declare an unfinished refresh successful.
    const failed = failedAssetKeys.size > 0 || Boolean(scan && (scan.failed || previousScan?.stale));
    accountScanStates[chain] = {
      lastAttempt: now,
      lastSuccess: failed || scan ? previousScan?.lastSuccess : item.timestamp ?? now,
      stale: failed,
      coverage,
      ...(failed ? { error: 'balance_scan_failed' } : {}),
      ...(failedAssetKeys.size ? { failedAssetKeys: [...failedAssetKeys] } : {}),
    };
    stored.networkScanStates[address] = accountScanStates;
    this.networkScanStates[address] = accountScanStates;

    if (item.state === APIItemState.ERROR) return ['networkScanStates'];

    stored.assetBalances[address] = {
      ...(stored.assetBalances[address] ?? {}),
      [canonicalKey]: { chain, ...item } as BalanceItem & { chain: NetworkName },
    };

    return ['assetBalances', 'networkScanStates'];
  }

  /**
   * The cache key of one balance: its network and registry asset id. Two assets of one network may share a
   * `currencyId` (Bifrost vKSM and vsKSM), so that id would let one asset's cached amount overwrite the other's.
   */
  private getStorageAssetKey(
    chain: string,
    item: Pick<BalanceItem, 'id'> & Partial<BalanceItem>,
    findNetwork: NetworkFinder = (name) => this.findNetwork(name)
  ): string {
    const network = findNetwork(chain);
    const ecosystem = String(network?.ecosystem ?? item.relayChain ?? 'unknown');
    const chainId = String(network?.chainId ?? chain);
    const assetId = getPortfolioAssetId(item);

    return createAssetKey({ ecosystem, chainId, assetId });
  }

  // Cached human amounts cannot be reused when the unit or asset kind changes.
  // Keep the row discoverable but wait for a new raw balance before showing funds.
  private applyEvmRegistryUnits<T extends BalanceItem>(
    item: T,
    asset: Pick<NetworkJson['assets'][number], 'precision' | 'isUtility'>
  ): T {
    if (item.precision === asset.precision && !!item.isUtility === !!asset.isUtility) return item;

    return {
      ...item,
      state: APIItemState.PENDING,
      precision: asset.precision,
      isUtility: !!asset.isUtility,
      free: undefined,
      reserved: undefined,
      locked: undefined,
      miscFrozen: undefined,
      frozen: undefined,
      total: undefined,
      transferable: undefined,
      muchTotal: undefined,
      timestamp: undefined,
    };
  }

  /** Apply the current registry even to rows previously saved as verified. */
  private asRegistryBalanceIfListed<T extends BalanceItem & { chain: string }>(item: T, findNetwork?: NetworkFinder): T {
    const registryAsset = this.findRegistryEvmAsset(item.chain, item.id, findNetwork);

    if (!registryAsset) return item;

    const current = this.applyEvmRegistryUnits(item, registryAsset);

    if (item.assetMetadataSource !== 'tokenList' && current.id === registryAsset.id) return current;

    const restored: T = { ...current, id: registryAsset.id, assetMetadataTrust: 'verified', assetMetadataSource: 'registry' };

    delete restored.tokenName;

    return restored;
  }

  private findRegistryEvmAsset(networkKey: string, contract: string, findNetwork: NetworkFinder = (name) => this.findNetwork(name)) {
    const network = findNetwork(networkKey);

    return network?.ecosystem === 'ethereum'
      ? network.assets?.find(({ id }) => isSameString(id, contract))
      : undefined;
  }

  /**
   * A cached balance of a registry asset takes the registry's price id of today, not the one it was cached with:
   * the registry may have corrected it since, and an asset on the untrusted list has none.
   */
  private withRegistryPriceId<T extends BalanceItem & { chain: string }>(
    item: T,
    findNetwork: NetworkFinder = (name) => this.findNetwork(name)
  ): T {
    const network = findNetwork(item.chain);
    const registryAsset = network?.assets?.find(({ id }) => id === item.id);

    return labelLegacyEthereumXor(network, registryAsset ? { ...item, priceId: registryAsset.priceId || undefined } : item);
  }

  /** The first registry network with this name, ignoring case. */
  private findNetwork(chain: string): NetworkJson | undefined {
    return this.state.networkService?.networkValues?.find(({ name }) => isSameString(name, chain));
  }

  /** `findNetwork` for many lookups in a row: the registry as it is now, read once into a map. */
  private networkFinder(): NetworkFinder {
    const byName = new Map<string, NetworkJson>();

    for (const network of this.state.networkService?.networkValues ?? []) {
      if (typeof network.name !== 'string') continue;

      const name = network.name.toLowerCase();

      if (!byName.has(name)) byName.set(name, network);
    }

    return (chain) => byName.get(chain.toLowerCase());
  }

  public async updateUtilityED(networkName: NetworkName): Promise<void> {
    const existentialDeposit =
      this.state.networkService.substrateApiHandler.api[
        networkName
      ].api?.consts?.balances?.existentialDeposit.toString();

    const allAccounts = this.state.keyringService.getAllSubstrateAccounts();

    if (!allAccounts) return;

    allAccounts.forEach(({ address }) => {
      const currencyIndex = this.balanceMap[address].findIndex(({ balances }) =>
        balances.find(({ isUtility, name }) => isUtility && isSameString(name, networkName))
      );

      const token = this.balanceMap[address][currencyIndex];
      const index = token.balances.findIndex(({ name }) => isSameString(name, networkName));

      this.balanceMap[address][currencyIndex].balances[index].existentialDeposit =
        existentialDeposit?.toString() ?? '0';
    });
  }

  /**
   * The minimum balance (pallet-assets `min_balance`) of each assets-pallet token of a network, such as Asset Hub USDT,
   * which the registry does not list. A balance sent below it is removed, so the Send screen asks first, as it does
   * for the native existential deposit.
   */
  public async updateAssetMinimums(networkName: NetworkName): Promise<void> {
    const network = Object.values(this.state.networkService.networkMap).find(({ name }) => isSameString(name, networkName));
    const assetDetails = this.state.networkService.substrateApiHandler.api[networkName]?.api?.query?.assets?.asset;
    const assets = network?.assets.filter(({ type, existentialDeposit }) => type === 'assets' && !existentialDeposit) ?? [];

    if (!network || !assetDetails || !assets.length) return;

    const minimums = new Map<string, string>();

    await Promise.all(
      assets.map(async ({ id }) => {
        try {
          const details = (await assetDetails(getAssetOptions(id, this.state.networkService.assetsMap))) as unknown as {
            isSome: boolean;
            unwrap: () => { minBalance: { toString: () => string } };
          };

          if (details.isSome) minimums.set(id, details.unwrap().minBalance.toString());
        } catch {
          console.warn('[Balances] Could not read the minimum balance of an asset');
        }
      })
    );

    let changed = false;

    Object.values(this.balanceMap).forEach((groups) =>
      groups.forEach(({ balances }) =>
        balances.forEach((item) => {
          const minimum = minimums.get(item.id);

          if (minimum === undefined || !isSameString(PREP_NETWORKS_NAME[item.name] ?? item.name, network.name)) return;
          if (item.existentialDeposit === minimum) return;

          item.existentialDeposit = minimum;
          changed = true;
        })
      )
    );

    if (changed) this.state.timeoutService.lazyNext('setBalanceItem', () => this.publishBalance(), BALANCE_PUBLISH_DELAY_MS, BALANCE_PUBLISH_MAX_WAIT_MS);
  }

  public setBalanceItem(networkKey: string, item: Partial<BalanceItem>, address: string) {
    const isAccountExists = this.state.keyringService.getAllMainAccounts().some((el) => el.address === address);

    if (!isAccountExists) return;

    const accountAddress = this.state.keyringService.getSubstrateAddress(address);

    const groupIndex = this.balanceMap[accountAddress].findIndex(({ balances }) =>
      balances.some(({ id, name }) => id === item.id && isSameString(PREP_NETWORKS_NAME[name] ?? name, networkKey))
    );

    if (groupIndex === -1) {
      if (isTonNetwork(networkKey)) {
        this.setJettonBalanceItem(networkKey, item, accountAddress);

        return;
      } else throw new Error(`Failed to find ${item.symbol} on ${networkKey}`);
    }

    const assetIndex = this.balanceMap[accountAddress][groupIndex].balances.findIndex(({ id, name }) => {
      const key = PREP_NETWORKS_NAME[name] ?? name;

      return id === item.id && isSameString(key, networkKey);
    });

    if (assetIndex === -1) throw new Error(`Failed to find ${item.id} on ${networkKey}`);

    const existingBalance = this.balanceMap[accountAddress][groupIndex].balances[assetIndex];
    const nextItem = { ...item };

    if (item.state === APIItemState.ERROR && existingBalance.timestamp !== undefined) {
      (['free', 'reserved', 'locked', 'miscFrozen', 'frozen', 'total', 'transferable', 'muchTotal'] as const).forEach(
        (field) => delete nextItem[field]
      );
    }

    const mergedBalance: BalanceItem = {
      ...existingBalance,
      ...nextItem,
      state: item.state!,
      timestamp:
        item.state === APIItemState.ERROR
          ? existingBalance.timestamp
          : Date.now(),
    };
    this.balanceMap[accountAddress][groupIndex].balances[assetIndex] = mergedBalance;

    this.updateBalanceStore(networkKey, mergedBalance, address);

    this.state.timeoutService.lazyNext('setBalanceItem', () => this.publishBalance(), BALANCE_PUBLISH_DELAY_MS, BALANCE_PUBLISH_MAX_WAIT_MS);
  }

  public setJettonBalanceItem(networkKey: string, item: Partial<BalanceItem>, accountAddress: string) {
    const balance: BalanceItem = {
      address: accountAddress,
      icon: item.icon!,
      name: networkKey,
      precision: item.precision!,
      state: item.state ?? APIItemState.READY,
      total: item.total,
      transferable: item.transferable,
      reserved: '0',
      frozen: '0',
      locked: '0',
      mainNetwork: networkKey,
      symbol: item.symbol!,
      type: 'jetton',
      id: item.id!,
      priceId: item.priceId,
      priceAssetKey: item.priceAssetKey,
      assetMetadataTrust: item.assetMetadataTrust,
      assetMetadataSource: item.assetMetadataSource,
      scanCoverage: item.scanCoverage,
      walletAddress: item.walletAddress,
      tokenName: item.tokenName,
    };

    const asset: TokenGroup = {
      icon: item.assetIcon!,
      groupId: item.id!,
      mainNetwork: networkKey,
      providers: [],
      symbol: item.symbol!,
      tokenName: item.tokenName || item.name || item.symbol!,
      relayChain: item.relayChain as RelayChainName,
      priceId: item.priceId,
      balances: [balance],
    };

    this.balanceMap[accountAddress].push(asset);

    this.updateBalanceStore(networkKey, balance, accountAddress);

    this.state.timeoutService.lazyNext('setBalanceItem', () => this.publishBalance(), BALANCE_PUBLISH_DELAY_MS, BALANCE_PUBLISH_MAX_WAIT_MS);
  }

  /** The ERC-20 tokens found outside the registry for this wallet on this network (docs/evm-token-discovery.md). */
  public getEvmTokenBalances(address: string, networkKey: string): BalanceItem[] {
    return (this.balanceMap[address] ?? []).flatMap(({ balances }) =>
      balances.filter(({ assetMetadataSource, name }) => assetMetadataSource === 'tokenList' && isSameString(name, networkKey))
    );
  }

  private findEvmTokenBalance(address: string, networkKey: string, contract: string) {
    for (const group of this.balanceMap[address] ?? []) {
      const index = group.balances.findIndex(
        ({ assetMetadataSource, id, name }) =>
          assetMetadataSource === 'tokenList' && isSameString(id, contract) && isSameString(name, networkKey)
      );

      if (index >= 0) return { group, index };
    }

    return undefined;
  }

  /**
   * Adds or updates an ERC-20 token found outside the registry. It is never verified: no price, never counted, listed
   * under "Found, not verified" until the owner shows it. A token is added only with a balance above zero; a failed
   * read keeps the amount last read, as for registry tokens.
   */
  public setEvmTokenBalanceItem(
    networkKey: string,
    item: Pick<BalanceItem, 'id' | 'symbol' | 'precision' | 'state'> & Pick<Partial<BalanceItem>, 'total' | 'tokenName'>,
    address: string
  ): void {
    if (!this.state.keyringService.getAllMainAccounts().some((account) => account.address === address)) return;

    const accountAddress = this.state.keyringService.getSubstrateAddress(address);
    const existing = this.findEvmTokenBalance(accountAddress, networkKey, item.id);
    const amount = item.total ?? '0';
    let balance: BalanceItem;

    if (existing) {
      const current = existing.group.balances[existing.index];

      balance =
        item.state === APIItemState.ERROR
          ? { ...current, state: APIItemState.ERROR }
          : {
              ...current,
              state: APIItemState.READY,
              free: amount,
              total: amount,
              transferable: amount,
              timestamp: Date.now(),
            };
      existing.group.balances[existing.index] = balance;
    } else {
      if (item.state !== APIItemState.READY || !/[1-9]/u.test(amount)) return;

      const network = this.state.networkService.networkValues.find(({ name }) => isSameString(name, networkKey));
      const tokenName = item.tokenName || item.symbol;

      balance = {
        address: accountAddress,
        assetIcon: '',
        icon: network?.icon ?? '',
        id: item.id,
        name: networkKey,
        mainNetwork: networkKey,
        precision: item.precision,
        relayChain: 'ethereum',
        symbol: item.symbol,
        tokenName,
        type: 'erc20',
        state: APIItemState.READY,
        isNative: false,
        isUtility: false,
        free: amount,
        total: amount,
        transferable: amount,
        reserved: '0',
        frozen: '0',
        locked: '0',
        timestamp: Date.now(),
        assetMetadataTrust: 'unverified',
        assetMetadataSource: 'tokenList',
        scanCoverage: 'catalogOnly',
      };
      (this.balanceMap[accountAddress] ??= []).push({
        balances: [balance],
        groupId: item.id,
        // No logo: showing a found token never contacts another host.
        icon: '',
        mainNetwork: networkKey,
        providers: [],
        relayChain: 'ethereum',
        symbol: item.symbol,
        tokenName,
      });
    }

    this.updateBalanceStore(networkKey, balance, accountAddress);
    this.schedulePublish();
  }

  /**
   * A found token that the registry lists now becomes the registry's asset. When the wallet already has the registry's
   * row for it, the found row goes. Otherwise the found row becomes that row, under the registry's id and verified, so
   * the registry path finds it and the holding stays on screen.
   */
  public adoptEvmTokenAsRegistryAsset(
    networkKey: string,
    registryAsset: Pick<NetworkJson['assets'][number], 'id' | 'symbol' | 'name' | 'priceId' | 'icon' | 'precision' | 'isUtility'>,
    address: string
  ): void {
    const accountAddress = this.state.keyringService.getSubstrateAddress(address);
    const existing = this.findEvmTokenBalance(accountAddress, networkKey, registryAsset.id);

    if (!existing) return;

    const hasRegistryRow = (this.balanceMap[accountAddress] ?? []).some(({ balances }) =>
      balances.some(
        ({ assetMetadataSource, id, name }) =>
          assetMetadataSource !== 'tokenList' && id === registryAsset.id && isSameString(name, networkKey)
      )
    );

    if (hasRegistryRow) {
      this.removeEvmTokenBalanceItem(networkKey, registryAsset.id, address);
      return;
    }

    const adopted: BalanceItem = {
      ...this.applyEvmRegistryUnits(existing.group.balances[existing.index], registryAsset),
      id: registryAsset.id,
      symbol: registryAsset.symbol,
      priceId: registryAsset.priceId || undefined,
      assetMetadataTrust: 'verified',
      assetMetadataSource: 'registry',
    };

    delete adopted.tokenName;
    existing.group.balances[existing.index] = adopted;
    Object.assign(existing.group, {
      groupId: registryAsset.id,
      icon: registryAsset.icon || existing.group.icon,
      priceId: registryAsset.priceId || undefined,
      symbol: registryAsset.symbol,
      tokenName: registryAsset.name || registryAsset.symbol,
    });
    this.updateBalanceStore(networkKey, adopted, accountAddress);
    this.schedulePublish();
  }

  /** Removes a found token: the wallet no longer holds it, or the registry lists it now. */
  public removeEvmTokenBalanceItem(networkKey: string, contract: string, address: string): void {
    const accountAddress = this.state.keyringService.getSubstrateAddress(address);
    const existing = this.findEvmTokenBalance(accountAddress, networkKey, contract);

    if (!existing) return;

    const [removed] = existing.group.balances.splice(existing.index, 1);

    if (!existing.group.balances.length) {
      this.balanceMap[accountAddress] = this.balanceMap[accountAddress].filter((group) => group !== existing.group);
    }

    void this.deleteBalanceStore(networkKey, removed, accountAddress).catch(() => console.warn('A removed EVM token balance could not be deleted'));
    this.schedulePublish();
  }

  public async publishBalance() {
    const balance = await this.getBalance();

    return this.balanceSubject.next(balance);
  }

  /** Sends the open pages the selected wallet's balances once the changes made around now are in. */
  public schedulePublish() {
    this.state.timeoutService.lazyNext('setBalanceItem', () => this.publishBalance(), BALANCE_PUBLISH_DELAY_MS, BALANCE_PUBLISH_MAX_WAIT_MS);
  }

  /**
   * Every wallet's total for the wallet list. `total` includes hidden assets, so a wallet whose funds are all
   * hidden never looks empty there; the hidden keys the popup sends only split out `hiddenValue` for the label and
   * `visibleTotal`, which equals the portfolio header. Testnet holdings are never counted.
   */
  async getTotalBalances(request?: RequestTotalBalances | null): Promise<ResponseTotalBalances[]> {
    const hiddenKeysByAddress = sanitizeHiddenKeysByAddress(request?.hiddenKeysByAddress);

    return new Promise<ResponseTotalBalances[]>((res) =>
      this.state.pricesService.getPrice((prices) => {
        // The remote registry plus the bundled Bitcoin, Solana and Iroha networks, as in the popup header.
        const registryNetworks = this.state.networkService.networksGithub?.length
          ? this.state.networkService.authoritativeDiscoveryNetworks
          : this.state.networkService.networkValues ?? [];
        const totalBalances = Object.keys(this.balanceMap).map((address) => {
          const input = {
            groups: this.balanceMap[address],
            networks: registryNetworks,
            prices: prices.tokenPriceMap,
            priceChanges: prices.tokenPriceChange,
            addressForNetwork: () => address,
          };
          const summary = buildPortfolioSummary(input);
          const hiddenKeys = hiddenKeysByAddress[address] ?? [];
          const visible = hiddenKeys.length
            ? buildPortfolioSummary({
                ...input,
                preferences: Object.fromEntries(hiddenKeys.map((key) => [key, 'hidden' as const])),
              })
            : summary;

          return {
            address,
            total: summary.total,
            change: { amount: summary.changeAmount, percent: summary.changePercent },
            visibleTotal: visible.total,
            hiddenValue: visible.hiddenValue,
            hiddenCount: visible.hiddenCount,
            // Counted like `total`, hidden assets included: a hidden balance that failed is missing from it too.
            unavailableCount: summary.unavailableCount,
          };
        });

        res(totalBalances);
      })
    );
  }

  /**
   * Every wallet's counted holdings, for the portfolio dashboard's All wallets scope. It reads the same balance maps,
   * registry networks and prices as `getTotalBalances`, so each wallet's `total` equals that wallet's `visibleTotal`
   * for the same hidden keys. Nothing here writes, signs or moves value.
   */
  async getPortfolioHoldings(request?: RequestPortfolioHoldings | null): Promise<ResponsePortfolioHoldings[]> {
    const hiddenKeysByAddress = sanitizeHiddenKeysByAddress(request?.hiddenKeysByAddress);

    return new Promise<ResponsePortfolioHoldings[]>((res) =>
      this.state.pricesService.getPrice((prices) => {
        const registryNetworks = this.state.networkService.networksGithub?.length
          ? this.state.networkService.authoritativeDiscoveryNetworks
          : this.state.networkService.networkValues ?? [];

        res(
          Object.keys(this.balanceMap).map((address) =>
            buildWalletHoldings(
              address,
              {
                groups: this.balanceMap[address],
                networks: registryNetworks,
                prices: prices.tokenPriceMap,
                priceChanges: prices.tokenPriceChange,
                addressForNetwork: () => address,
                scanStates: this.networkScanStates[address] ?? {},
              },
              hiddenKeysByAddress[address] ?? []
            )
          )
        );
      })
    );
  }

  public async getBalance(): Promise<BalanceJson> {
    const account = this.state.currentAccount;
    const discovery = this.state.assetDiscoverySweepService?.getProgress?.();

    if (account) {
      return {
        accountAddress: account.address,
        details: this.balanceMap[account.address] ?? [],
        scanStates: this.networkScanStates[account.address] ?? {},
        ...(discovery ? { discovery } : {}),
      };
    }

    return { accountAddress: '', details: [] };
  }

  public generateDefaultBalance(address: string, walletEcosystem: WalletEcosystem) {
    if (address === '') return;

    if (this.balanceMap?.[address] === undefined)
      this.balanceMap[address] = getMockAssets(this.state.networkService.networkMap, walletEcosystem);
  }

  private ensureUniversalDefaultBalances(address: string, ecosystems: Set<WalletEcosystem>): void {
    if (!this.balanceMap[address]) this.balanceMap[address] = [];

    ecosystems.forEach((ecosystem) => {
      getMockAssets(this.state.networkService.networkMap, ecosystem).forEach((candidate) => {
        const missingBalances = candidate.balances.filter(
          (balance) =>
            !this.balanceMap[address].some(({ balances }) =>
              balances.some(({ id, name }) => id === balance.id && isSameString(name, balance.name))
            )
        );

        if (!missingBalances.length) return;

        const sameAssetGroup = this.findIndexerAssetGroup(address, candidate.groupId, candidate.relayChain);

        if (sameAssetGroup) sameAssetGroup.balances.push(...missingBalances);
        else this.balanceMap[address].push({ ...candidate, balances: missingBalances });
      });
    });
  }

  // Bitcoin, Iroha and Solana services keep one group per asset across networks (Bitcoin and Bitcoin Testnet both
  // hold BTC); restoring or seeding balances must not split those into duplicate groups.
  private findIndexerAssetGroup(address: string, groupId: string, relayChain?: string): TokenGroup | undefined {
    if (!['bitcoin', 'iroha', 'solana'].some((indexerChain) => isSameString(relayChain, indexerChain))) return undefined;

    return this.balanceMap[address]?.find(
      (group) => group.groupId === groupId && isSameString(group.relayChain, relayChain)
    );
  }

  getTokenBalance(address: string, assetId: string, relayChain?: string, networkKey?: string) {
    // The same registry id can live on several networks (DOT on Polkadot and Polkadot AssetHub,
    // DAI on Arbitrum One and OP Mainnet), so a known network selects that network's group first.
    const networkGroup = networkKey
      ? this.balanceMap[address].find(({ balances }) =>
          balances.some(({ id, name }) => id === assetId && isSameString(name, networkKey))
        )
      : undefined;

    if (networkGroup) return networkGroup;

    // TODO проверить будет ли корректно работать если заменить на поиск по groupId
    return this.balanceMap[address].find((tokenGroup) => {
      const existId = tokenGroup.balances.some(({ id }) => id === assetId);

      if (relayChain) return existId && isSameString(tokenGroup.relayChain, relayChain);

      return existId;
    })!;
  }

  public async fetchBalance({
    address,
    ethereumAddress,
    evmNetworks = [],
    substrateNetworks = [],
    tonNetworks = [],
    solanaNetworks = [],
    bitcoinNetworks = [],
    irohaNetworks = [],
    solanaAddress,
    bitcoinAddress,
    bitcoinTestnetAddress,
    irohaAddress,
    walletEcosystem,
    only,
    force,
  }: GetBalancesProps): Promise<ResponseBalanceRequest[]> {
    // Every ecosystem of the wallet, or only those asked for. A service that is not called reads nothing: an empty
    // network list would make the Solana, Bitcoin and Iroha services read their default network.
    const wants = (ecosystem: WalletEcosystem) => !only || only.has(ecosystem);
    const account = this.state.keyringService?.getAllMainAccounts?.().find(({ address: accountAddress }) =>
      isSameString(accountAddress, address)
    );
    const publicAccounts = account?.meta.universalWallet?.publicAccounts ?? [];
    const ecosystems = new Set(publicAccounts.map(({ ecosystem }) => ecosystem));
    const isUniversal = ecosystems.size > 1;

    if (isUniversal) {
      this.ensureUniversalDefaultBalances(address, ecosystems);
      const publicAddress = (ecosystem: WalletEcosystem, chain?: string): string | undefined =>
        publicAccounts.find(
          (item) => item.ecosystem === ecosystem && (!chain || item.chainId?.toLowerCase().includes(chain))
        )?.address;
      const tasks: Promise<ResponseBalanceRequest[]>[] = [];

      if (ecosystems.has(WalletEcosystem.Substrate) && wants(WalletEcosystem.Substrate)) {
        tasks.push(this.substrateBalanceService.fetchBalance({
          address: publicAddress(WalletEcosystem.Substrate) ?? address,
          networks: substrateNetworks,
          ethereumAddress: ethereumAddress ?? publicAddress(WalletEcosystem.Evm),
        }));
      }
      if (ecosystems.has(WalletEcosystem.Evm) && wants(WalletEcosystem.Evm)) {
        tasks.push(this.evmBalanceService.fetchBalance({
          networks: evmNetworks,
          ethereumAddress: ethereumAddress || publicAddress(WalletEcosystem.Evm),
          force,
        }));
      }
      if (ecosystems.has(WalletEcosystem.Ton) && wants(WalletEcosystem.Ton)) {
        tasks.push(this.tonBalanceService.fetchBalance(address, tonNetworks));
      }
      if (ecosystems.has(WalletEcosystem.Solana) && wants(WalletEcosystem.Solana)) {
        tasks.push(this.solanaBalanceService.fetchBalance({
          address,
          solanaAddress: solanaAddress ?? publicAddress(WalletEcosystem.Solana),
          networks: solanaNetworks,
        }));
      }
      if (ecosystems.has(WalletEcosystem.Bitcoin) && wants(WalletEcosystem.Bitcoin)) {
        tasks.push(this.bitcoinBalanceService.fetchBalance({
          address,
          bitcoinAddress: bitcoinAddress ?? publicAddress(WalletEcosystem.Bitcoin, 'mainnet'),
          bitcoinTestnetAddress: bitcoinTestnetAddress ?? publicAddress(WalletEcosystem.Bitcoin, 'testnet'),
          networks: bitcoinNetworks,
        }));
      }
      if (ecosystems.has(WalletEcosystem.Iroha) && wants(WalletEcosystem.Iroha)) {
        tasks.push(this.irohaBalanceService.fetchBalance({
          address,
          irohaAddress: irohaAddress ?? publicAddress(WalletEcosystem.Iroha, UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainId),
          networks: irohaNetworks,
        }));
      }

      return (await Promise.all(tasks)).flat();
    }

    if (walletEcosystem === WalletEcosystem.Ton)
      return wants(WalletEcosystem.Ton) ? this.tonBalanceService.fetchBalance(address, tonNetworks) : [];
    if (walletEcosystem === WalletEcosystem.Solana)
      return wants(WalletEcosystem.Solana)
        ? this.solanaBalanceService.fetchBalance({ address, solanaAddress, networks: solanaNetworks })
        : [];
    if (walletEcosystem === WalletEcosystem.Bitcoin)
      return wants(WalletEcosystem.Bitcoin)
        ? this.bitcoinBalanceService.fetchBalance({ address, bitcoinAddress, bitcoinTestnetAddress, networks: bitcoinNetworks })
        : [];
    if (walletEcosystem === WalletEcosystem.Iroha)
      return wants(WalletEcosystem.Iroha)
        ? this.irohaBalanceService.fetchBalance({ address, irohaAddress, networks: irohaNetworks })
        : [];

    // Read together: the slower of the two no longer holds the other back.
    const [evmBalances, substrateBalances] = await Promise.all([
      wants(WalletEcosystem.Evm) ? this.evmBalanceService.fetchBalance({ networks: evmNetworks, ethereumAddress, force }) : [],
      wants(WalletEcosystem.Substrate)
        ? this.substrateBalanceService.fetchBalance({ address, networks: substrateNetworks, ethereumAddress })
        : [],
    ]);

    return [...substrateBalances, ...evmBalances];
  }
}
