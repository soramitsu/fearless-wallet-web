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
import { WalletEcosystem, type AssetId, type SoraHistoryElement, type TonEventTokens } from '@/interfaces';
import { isNativeEVMNetwork } from '@/extension/background/extension-base/src/background/handlers/utils';
import BaseApi from '@/util/BaseApi';
import { fetchHistory } from '@/history/fetchingHistory';
import { fetchNativeTransfers, nativeTransferSource } from '@/history/nativeTransfers';
import { getUtilityAsset } from '@/helpers/currencies';
import { fetchBalance, toggleFavoriteNetwork, getHistory } from '@/extension/messaging';
import { isSameString, isSora, isTonNetwork } from '@/helpers';
import { getFormattedHistory } from '@/helpers/history';
import { SORA_VAL_ASSET_ID, SORA_XOR_ASSET_ID } from '@/consts/sora';
import { getFiats } from '@/extension/messaging/price';
import { UNIVERSAL_WALLET_INDEXERS, UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { getCanonicalAssetId } from '@/portfolio/assetIdentity';

type Actions = {
  getFiats(this: NetworksStore): Promise<void>;
  fetchHistory(this: NetworksStore, props: FetchHistory): Promise<void>;
  fetchTonNetwork(this: NetworksStore, props: FetchTonHistory): Promise<void>;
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

export const actions: Actions = {
  removeFavoriteNetwork({ networkName, index }) {
    const networkIndex = this.networks.findIndex((el) => isSameString(el.name, networkName));
    const network = this.$state.allNetworks[networkIndex];

    network.favorite.splice(index, 1);
  },

  setFavoriteNetwork({ address, networkName }) {
    const index = this.networks.findIndex((el) => isSameString(el.name, networkName));
    const network = this.$state.allNetworks[index];

    network.favorite.push(address);
  },

  setHistory({ history, networkName, walletAddress, assetId, serviceType }) {
    const saveHistory = (assetId: AssetId, history: History) => {
      const { nodes, pageInfo, partial } = getFormattedHistory(history, serviceType);
      const { startCursor: startCursorProp, endCursor: endCursorProp } = pageInfo;
      const oldHistory = this.history[assetId]?.[walletAddress]?.[networkName];
      const oldPageInfo = oldHistory?.pageInfo;
      const oldStartCursor = oldPageInfo?.startCursor;
      // If only the recent query succeeded, keep older cached rows for this exact wallet and chain.
      let visibleNodes = nodes;
      if (serviceType === 'subquery' && partial && oldHistory?.nodes) {
        const seen = new Set(nodes.map((row) => row.id));
        visibleNodes = nodes.concat(oldHistory.nodes.filter((row) => !seen.has(row.id))).slice(0, 100);
      }

      const historyForAssetId = {
        ...(this.history[assetId] ?? {}),
        [walletAddress]: {
          ...(this.history[assetId]?.[walletAddress] ?? {}),
          [networkName]: {
            timestamp: Date.now(),
            nodes: visibleNodes,
            pageInfo: {
              startCursor: oldStartCursor ?? startCursorProp,
              endCursor: endCursorProp,
            },
          },
        },
      };

      this.history = { ...this.history, [assetId]: historyForAssetId };
    };

    if (serviceType === 'sora') {
      const typedHistory = history as SoraHistoryElement[];
      const historyAssets = typedHistory.reduce(
        (result, item) => {
          const baseAssetId = item.data?.baseAssetId ?? item.data?.assetId;

          const networkJson = this.networks.find(({ name }) => isSora(name));
          const asset = networkJson?.assets.find(({ currencyId }) => currencyId === baseAssetId);
          const id = item.method === 'rewarded' ? SORA_VAL_ASSET_ID : (asset?.id ?? SORA_XOR_ASSET_ID);

          if (result[id] === undefined) result[id] = [];

          result[id].push({
            ...item,
            success: item.execution.success,
          });

          return result;
        },
        {} as Record<string, SoraHistoryElement[]>
      );

      Object.entries(historyAssets).forEach(([id, history]) => saveHistory(id, history));
    } else saveHistory(assetId, history);
  },

  async getFiats() {
    if (this.fiats.length === 0) {
      const fiats = await getFiats();

      this.fiats = fiats;
    }
  },

  async fetchTonNetwork({ address, networkName }) {
    const history = await getHistory(address, networkName);

    Object.entries(history as TonEventTokens).forEach(([key, value]) =>
      this.setHistory({
        networkName: networkName.toLowerCase(),
        walletAddress: address,
        history: value,
        assetId: key,
        serviceType: 'ton',
      })
    );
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

    if (isTonNetwork(networkName)) return this.fetchTonNetwork({ address: wallet.address, networkName });

    const network = this.getNetwork(networkName);
    const { externalApi } = network;
    const isSolanaNetwork = isSameString(network.ecosystem, WalletEcosystem.Solana);
    const isBitcoinNetwork = isSameString(network.ecosystem, WalletEcosystem.Bitcoin);
    const isIrohaNetwork = isSameString(network.ecosystem, WalletEcosystem.Iroha);
    const isUniversalIndexerNetwork = isSolanaNetwork || isBitcoinNetwork || isIrohaNetwork;

    const nativeSource = nativeTransferSource(network);
    if (!externalApi?.history && !isUniversalIndexerNetwork && !nativeSource) return;

    const formattedAddress = isSolanaNetwork
      ? (address ?? wallet.solanaAddress)
      : isBitcoinNetwork
        ? (address ?? BaseApi.formatAddress(wallet, networkName))
        : isIrohaNetwork
          ? (address ?? BaseApi.formatAddress(wallet, networkName))
          : BaseApi.formatAddress(wallet, networkName);

    if (!formattedAddress) return;

    const isNativeEvm = isNativeEVMNetwork(networkName);
    const balances = (accountsStore.balances ?? []) as unknown as TokenGroup[];

    // Prefer the group that holds this network's balance: networks sharing an asset id may be cached apart.
    const asset = isUniversalIndexerNetwork
      ? (balances.find(({ balances }) =>
          balances.some(
            (balance) =>
              isSameString(balance.name, networkName) &&
              (balance.id === assetId || getCanonicalAssetId(balance) === assetId)
          )
        ) ?? balances.find(({ groupId }) => groupId === assetId))
      : isNativeEvm
        ? balances.find(({ balances, groupId }) =>
            balances.some(
              (balance) =>
                isSameString(balance.name, networkName) &&
                (groupId === assetId || balance.id === assetId || getCanonicalAssetId(balance) === assetId)
            )
          )
        : getUtilityAsset(balances, networkName);

    if (!asset) return;

    const searchedAsset = asset.balances.find(({ name }) => isSameString(name, networkName));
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

    if (nativeSource) {
      if (!isUtility || asset.symbol?.toUpperCase() !== nativeSource.token ||
        searchedAsset.precision !== nativeSource.precision) return;
      const walletAddress = BaseApi.formatAddress(wallet);
      const history = await fetchNativeTransfers(nativeSource, formattedAddress);
      this.setHistory({ networkName: networkName.toLowerCase(), walletAddress, assetId, history, serviceType: 'subquery' });
      return;
    }

    const { type, url: historyUrl } = externalApi?.history ?? {
      type: isBitcoinNetwork ? ('bitcoin' as const) : isIrohaNetwork ? ('iroha' as const) : ('solana' as const),
      url: isBitcoinNetwork
        ? getBitcoinHistoryUrl(network.name, network.chainId)
        : isIrohaNetwork
          ? getIrohaHistoryUrl(network.chainId)
          : UNIVERSAL_WALLET_INDEXERS.solana,
    };
    const url = isSora(networkName) ? externalApi.staking!.url : historyUrl; // TODO remove

    // сейчас эндпоинт истории парсит только историю утилити токена
    // TODO: когда появится история других токенов отрефаткорить данную логику
    if (!isSora(networkName))
      if (!isUtility && type !== 'etherscan' && type !== 'solana' && type !== 'bitcoin' && type !== 'iroha') return;

    const bitcoinAddresses =
      isBitcoinNetwork && !address
        ? (
            searchedAsset as typeof searchedAsset & {
              bitcoinAddresses?: Array<{ address?: unknown }>;
            }
          ).bitcoinAddresses
            ?.map(({ address }) => address)
            .filter((item): item is string => typeof item === 'string' && item.length > 0)
        : undefined;

    // Bind the cache key now, before a slow indexer or fallback overlaps a wallet switch.
    const walletAddress = BaseApi.formatAddress(wallet);
    const history = await fetchHistory(
      url,
      formattedAddress,
      type,
      networkName,
      searchedAsset.id,
      isUtility,
      bitcoinAddresses,
      network.chainId
    );

    if (history) {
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
  // such as Bitcoin Testnet or SORA Nexus, load when the user selects or refreshes them.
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
    const index = this.networks.findIndex(({ name }) => name === networkName);
    const network = this.networks[index];
    const favoriteIndex = network.favorite.findIndex((el) => el === address);
    const isFavorite = favoriteIndex !== -1;

    await toggleFavoriteNetwork(networkName, address, !isFavorite);

    return isFavorite;
  },

  setNetworks({ networks }) {
    this.allNetworks = networks;
  },

  setPrices(price) {
    this.assetsPrice = { ...price };
  },

  setSoraFees({ fees }) {
    if (Object.values(fees).every((value) => value === '0')) return;

    this.soraFees = fees;
  },
};
