import { useAccountsStore } from '../accounts';
import { type NetworksStore } from '.';
import type {
  FetchTonHistory,
  HistoryProps,
  NetworkFavoriteProps,
  RemoveNetworkFavoriteProps,
  SetNetworksStatusProps,
  SetSoraFee,
} from './types';
import type { FetchHistory, ToggleFavorite } from '@/stores';
import type { BasePriceJson, TokenGroup } from '@extension-base/background/types/types';
import type { History } from '@/stores/networks/types';
import { WalletEcosystem, type HistoryServiceType, type SoraHistoryElement } from '@/interfaces';
import { isNativeEVMNetwork } from '@/extension/background/extension-base/src/background/handlers/utils';
import BaseApi from '@/util/BaseApi';
import { soraHistoryAssetId, soraHistoryAssets, tonHistorySnapshot } from '@/history/accountHistory';
import { fetchHistory } from '@/history/fetchingHistory';
import { readLatestHistory } from '@/history/latestHistory';
import { getUtilityAsset } from '@/helpers/currencies';
import { fetchBalance, toggleFavoriteNetwork, getHistory } from '@/extension/messaging';
import { isSameString, isSora, isTonNetwork } from '@/helpers';
import { getFormattedHistory } from '@/helpers/history';
import { getFiats } from '@/extension/messaging/price';
import { UNIVERSAL_WALLET_INDEXERS, UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { getSolanaRpcUrls } from '@/util/solanaRpcUrl';
import { getCanonicalAssetId } from '@/portfolio/assetIdentity';

type Actions = {
  getFiats(this: NetworksStore): Promise<void>;
  fetchHistory(this: NetworksStore, props: FetchHistory): Promise<void | false>;
  fetchTonNetwork(this: NetworksStore, props: FetchTonHistory): Promise<void | false>;
  toggleFavoriteNetwork(this: NetworksStore, props: ToggleFavorite): Promise<boolean>;
  loadIndexerNetworkBalance(this: NetworksStore, networkName: string): Promise<void>;
  setNetworks(this: NetworksStore, props: SetNetworksStatusProps): void;
  setPrices(this: NetworksStore, props: BasePriceJson): void;
  setSoraFees(this: NetworksStore, props: SetSoraFee): void;
  removeFavoriteNetwork(this: NetworksStore, props: RemoveNetworkFavoriteProps): void;
  setFavoriteNetwork(this: NetworksStore, props: NetworkFavoriteProps): void;
  setHistory(this: NetworksStore, props: HistoryProps): void;
};

function getBitcoinHistoryUrl(networkName: string, chainId?: string): string {
  const descriptor = `${networkName} ${chainId ?? ''}`.toLowerCase();

  return descriptor.includes('testnet')
    ? UNIVERSAL_WALLET_INDEXERS.bitcoin.testnet
    : UNIVERSAL_WALLET_INDEXERS.bitcoin.mainnet;
}

function getIrohaHistoryUrl(chainId: string): string {
  if (chainId === UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainId) {
    return UNIVERSAL_WALLET_IROHA_NETWORKS.taira.toriiBaseUrl;
  }
  if (chainId === UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.chainId) {
    return UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.toriiBaseUrl ?? '';
  }

  throw new Error(`unsupported_iroha_chain_id:${chainId}`);
}

function replaceHistoryPages(
  store: NetworksStore,
  wallet: string,
  networkName: string,
  service: HistoryServiceType,
  pages: Map<string, History>,
  { accountPage = false, timestamp = Date.now(), stale = false } = {}
) {
  const name = networkName.toLowerCase();
  const sourceChainId = store.getNetwork(networkName)?.chainId;
  const next = { ...store.history };
  // TON and SORA supply the entire recent account page. A successful replacement
  // also supersedes rows for tokens that no longer occur on that page.
  if (accountPage && !stale) {
    for (const [id, wallets] of Object.entries(next)) {
      if (wallets[wallet]?.[name] && !pages.has(id)) pages.set(id, []);
    }
  }
  for (const [id, history] of pages) {
    const previous = next[id]?.[wallet]?.[name];
    // A restarted popup may receive a worker fallback. Never let it erase newer local rows.
    const keepPrevious = stale && previous?.sourceChainId === sourceChainId && previous?.timestamp >= timestamp;
    const { nodes, pageInfo } = getFormattedHistory(history, service);
    next[id] = {
      ...next[id],
      [wallet]: {
        ...next[id]?.[wallet],
        [name]: keepPrevious
          ? { ...previous, stale: true }
          : { sourceChainId, timestamp, nodes, pageInfo: { ...pageInfo }, stale },
      },
    };
  }
  store.history = next;
}

export const actions: Actions = {
  removeFavoriteNetwork({ networkName, index }) {
    const network = this.getNetwork(networkName);
    if (network && index >= 0 && index < network.favorite.length) network.favorite.splice(index, 1);
  },

  setFavoriteNetwork({ address, networkName }) {
    const network = this.getNetwork(networkName);
    if (network && !network.favorite.includes(address)) network.favorite.push(address);
  },

  setHistory({ history, networkName, walletAddress, assetId, serviceType }) {
    if (serviceType === 'sora' || serviceType === 'soraSubquery') {
      const networkAssets = this.getNetwork(networkName)?.assets ?? [];
      const { nativeAsset, rewardAsset } = soraHistoryAssets(networkAssets);
      const requestedId = soraHistoryAssetId(networkAssets, assetId);
      const pages = new Map<string, SoraHistoryElement[]>([[requestedId, []]]);
      for (const item of history as SoraHistoryElement[]) {
        const baseAssetId = item.data?.baseAssetId ?? item.data?.assetId;
        const id = item.method === 'rewarded'
          ? rewardAsset
          : baseAssetId ? soraHistoryAssetId(networkAssets, baseAssetId) : nativeAsset;
        const rows = pages.get(id) ?? [];
        rows.push(item);
        pages.set(id, rows);
      }
      replaceHistoryPages(this, walletAddress, networkName, serviceType, pages, { accountPage: true });
    } else {
      replaceHistoryPages(this, walletAddress, networkName, serviceType, new Map([[assetId, history]]));
    }
  },

  async getFiats() {
    if (this.fiats.length === 0) {
      const fiats = await getFiats();

      this.fiats = fiats;
    }
  },

  async fetchTonNetwork({ address, networkName, assetId }) {
    if (!address) return;
    const chainId = this.getNetwork(networkName)?.chainId;
    const reply = await readLatestHistory(this, address, networkName, null, () =>
      getHistory(address, networkName, true)
    );
    const snapshot = tonHistorySnapshot(reply);
    if (!snapshot || this.getNetwork(networkName)?.chainId !== chainId) return false;
    const pages = new Map(Object.entries(snapshot.events));
    if (assetId && !pages.has(assetId)) pages.set(assetId, []);
    replaceHistoryPages(this, address, networkName, 'ton', pages, {
      accountPage: true, timestamp: snapshot.fetchedAt, stale: snapshot.stale,
    });
    if (snapshot.stale) return false;
  },

  async fetchHistory({ networkName, assetId, address }) {
    if (!networkName) return;

    const accountsStore = useAccountsStore();
    const wallet = address
      ? {
          address,
          bitcoinAddress: address,
          bitcoinTestnetAddress: address,
          ethereumAddress: address,
          irohaAddress: address,
          solanaAddress: address,
        }
      : accountsStore.selectedWallet;

    if (isTonNetwork(networkName)) return this.fetchTonNetwork({ address: wallet.address, networkName, assetId });

    const network = this.getNetwork(networkName);
    if (!network) return;
    const { externalApi, chainId } = network;
    const isSolanaNetwork = isSameString(network.ecosystem, WalletEcosystem.Solana);
    const isBitcoinNetwork = isSameString(network.ecosystem, WalletEcosystem.Bitcoin);
    const isIrohaNetwork = isSameString(network.ecosystem, WalletEcosystem.Iroha);
    const isUniversalIndexerNetwork = isSolanaNetwork || isBitcoinNetwork || isIrohaNetwork;

    if (!externalApi?.history && !isUniversalIndexerNetwork) return;

    const isNativeEvm = network.ecosystem === 'ethereum' || isNativeEVMNetwork(networkName);
    const walletAddress = address ? BaseApi.formatAddress(wallet) : wallet.address;
    if (!walletAddress) return;

    const { type, url: historyUrl } = externalApi?.history ?? {
      type: isBitcoinNetwork ? ('bitcoin' as const) : isIrohaNetwork ? ('iroha' as const) : ('solana' as const),
      url: isBitcoinNetwork
        ? getBitcoinHistoryUrl(network.name, network.chainId)
        : isIrohaNetwork
          ? getIrohaHistoryUrl(network.chainId)
          : UNIVERSAL_WALLET_INDEXERS.solana,
    };

    const balances = (accountsStore.balances ?? []) as unknown as TokenGroup[];

    // Group IDs may be shared by chains or alias the token. Prefer the requested identifier on this chain,
    // then fall back to the matching group's local balance for older caches.
    const matchesNetwork = (balance: TokenGroup['balances'][number]) => isSameString(balance.name, networkName);
    let searchedAsset: TokenGroup['balances'][number] | undefined;
    if (isUniversalIndexerNetwork || isNativeEvm) {
      for (const group of balances) {
        const exact = group.balances.find((balance) => matchesNetwork(balance) && balance.id === assetId);
        if (exact) {
          searchedAsset = exact;
          break;
        }
        searchedAsset ??= group.balances.find((balance) =>
          matchesNetwork(balance) && (getCanonicalAssetId(balance) === assetId || group.groupId === assetId)
        );
      }
    } else {
      searchedAsset = getUtilityAsset(balances, networkName)?.balances.find(matchesNetwork);
    }
    if (!searchedAsset) return;

    const utilityGroup = balances.find(({ balances }) =>
      balances.some(
        ({ name, isNative, isUtility }) => isSameString(name, networkName) && Boolean(isUtility || isNative)
      )
    );
    const utilityBalance = utilityGroup?.balances.find(
      ({ name, isNative, isUtility }) => isSameString(name, networkName) && Boolean(isUtility || isNative)
    );
    const utilityIds = new Set(
      [utilityGroup?.groupId, utilityBalance?.id, utilityBalance && getCanonicalAssetId(utilityBalance)].filter(
        (value): value is string => Boolean(value)
      )
    );
    const isUtility = utilityIds.has(assetId) && Boolean(searchedAsset.isUtility || searchedAsset.isNative);

    // сейчас эндпоинт истории парсит только историю утилити токена
    // TODO: когда появится история других токенов отрефаткорить данную логику
    if (!isSora(networkName))
      if (!isUtility && type !== 'etherscan' && type !== 'blockscout' && type !== 'solana' && type !== 'bitcoin' && type !== 'iroha') return;

    // Legacy SORA catalogs use the staking service for their activity query.
    const url = type === 'sora' && isSora(networkName) ? (externalApi?.staking?.url ?? historyUrl) : historyUrl;
    const scope = type === 'sora' || type === 'soraSubquery' ? null : assetId;
    const history = await readLatestHistory(this, walletAddress, networkName, scope, async () => {
      let formattedAddress: string | undefined;
      if (isNativeEvm) {
        formattedAddress = wallet.ethereumAddress;
      } else if (isSolanaNetwork) {
        formattedAddress = wallet.solanaAddress;
      } else if ((isBitcoinNetwork || isIrohaNetwork) && address) {
        formattedAddress = address;
      } else if (isIrohaNetwork) {
        // Snapshot the selection before loading the address codecs outside the popup startup path.
        const selectedWallet = accountsStore.selectedWallet;
        const account = accountsStore.accounts.find((entry) => entry.address === wallet.address);
        const { receiveAddressForNetwork } = await import('@/helpers/receiveAddress');
        formattedAddress = receiveAddressForNetwork(selectedWallet, account, network);
      } else {
        formattedAddress = BaseApi.formatAddress(wallet, networkName);
      }

      if (!formattedAddress || (isNativeEvm && !BaseApi.isEthereumAddress(formattedAddress))) return;

      // Cached discovery belongs to a particular wallet and receive branch, just like the next Receive address.
      let bitcoinAddresses: string[] | undefined;
      if (isBitcoinNetwork && !address && searchedAsset.address === walletAddress) {
        const { bitcoinAddresses: discovered } = searchedAsset as typeof searchedAsset & {
          bitcoinAddresses?: Array<{ address: string; change: number; index: number }>;
        };
        const first = discovered?.find(({ change, index }) => change === 0 && index === 0);
        if (first?.address === formattedAddress) {
          bitcoinAddresses = discovered?.map((item) => item.address).filter((item) => typeof item === 'string' && item.length > 0);
        }
      }

      return fetchHistory(
        url,
        formattedAddress,
        type,
        networkName,
        isSolanaNetwork ? (searchedAsset.solanaTokenMint ?? searchedAsset.id) : searchedAsset.id,
        isUtility,
        bitcoinAddresses,
        network.chainId,
        ...(isSolanaNetwork ? [getSolanaRpcUrls(network)] : [])
      );
    });

    const current = this.getNetwork(networkName);
    if (!history) return false;
    if (current && current.chainId === chainId) {
      this.setHistory({
        networkName: networkName.toLowerCase(),
        walletAddress,
        history: history as History,
        assetId,
        serviceType: type,
      });
    }
  },

  // The background refreshes one default network per indexer-based ecosystem (Bitcoin, Taira, Solana). The others,
  // such as Bitcoin Testnet or Solana Devnet, load when the user selects or refreshes them.
  async loadIndexerNetworkBalance(networkName) {
    const { selectedWallet } = useAccountsStore();
    const network = this.getNetwork(networkName);
    const indexerEcosystems = [WalletEcosystem.Bitcoin, WalletEcosystem.Iroha, WalletEcosystem.Solana];

    if (!network || !indexerEcosystems.some((ecosystem) => isSameString(network.ecosystem, ecosystem))) return;

    await fetchBalance({
      address: selectedWallet.address,
      networks: [network.name],
      walletEcosystem: selectedWallet.walletEcosystem ?? WalletEcosystem.Substrate,
    });
  },

  async toggleFavoriteNetwork({ address, networkName }) {
    const network = this.selectableNetworks.find(({ name }) => isSameString(name, networkName));
    if (!network) throw new Error('The selected network is unavailable');
    const isFavorite = network.favorite.includes(address);

    await toggleFavoriteNetwork(network.name, address, !isFavorite);

    return isFavorite;
  },

  setNetworks({ networks }) {
    this.allNetworks = networks;
  },

  setPrices(price) {
    this.assetsPrice = { ...price };
  },

  setSoraFees({ fees }) {
    // A failed refresh publishes zeroes. Do not reuse fees from a previous connection.
    this.soraFees = Object.values(fees).every((value) => value === '0') ? null : fees;
  },
};
