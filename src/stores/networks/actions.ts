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
import { getUtilityAsset } from '@/helpers/currencies';
import { fetchBalance, toggleFavoriteNetwork, getHistory } from '@/extension/messaging';
import { isSameString, isSora, isTonNetwork } from '@/helpers';
import { getFormattedHistory } from '@/helpers/history';
import { SORA_VAL_ASSET_ID, SORA_XOR_ASSET_ID } from '@/consts/sora';
import { getFiats } from '@/extension/messaging/price';
import { UNIVERSAL_WALLET_INDEXERS, UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { getSolanaRpcUrls } from '@/util/solanaRpcUrl';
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
      const { nodes, pageInfo } = getFormattedHistory(history, serviceType);
      const { startCursor: startCursorProp, endCursor: endCursorProp } = pageInfo;
      const oldHistory = this.history[assetId]?.[walletAddress]?.[networkName];
      const oldPageInfo = oldHistory?.pageInfo;
      const oldStartCursor = oldPageInfo?.startCursor;

      const historyForAssetId = {
        ...(this.history[assetId] ?? {}),
        [walletAddress]: {
          ...(this.history[assetId]?.[walletAddress] ?? {}),
          [networkName]: {
            timestamp: Date.now(),
            nodes,
            pageInfo: {
              startCursor: oldStartCursor ?? startCursorProp,
              endCursor: endCursorProp,
            },
          },
        },
      };

      this.history = { ...this.history, [assetId]: historyForAssetId };
    };

    if (serviceType === 'sora' || serviceType === 'soraSubquery') {
      const networkAssets = this.getNetwork(networkName)?.assets ?? [];
      const nativeAsset = networkAssets.find((asset) => asset.isUtility)?.id ?? SORA_XOR_ASSET_ID;
      const rewardAsset = networkAssets.find((asset) => isSameString(asset.symbol, 'val'))?.id ?? SORA_VAL_ASSET_ID;
      const typedHistory = history as SoraHistoryElement[];
      const historyAssets = typedHistory.reduce(
        (result, item) => {
          const baseAssetId = item.data?.baseAssetId ?? item.data?.assetId;

          const asset = baseAssetId && networkAssets.find(({ currencyId }) => currencyId === baseAssetId);
          const id = item.method === 'rewarded' ? rewardAsset : (asset?.id ?? nativeAsset);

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

    if (!externalApi?.history && !isUniversalIndexerNetwork) return;

    const isNativeEvm = network.ecosystem === 'ethereum' || isNativeEVMNetwork(networkName);
    const formattedAddress = isNativeEvm
      ? wallet.ethereumAddress
      : isSolanaNetwork
        ? wallet.solanaAddress
        : (isBitcoinNetwork || isIrohaNetwork) && address
          ? address
          : BaseApi.formatAddress(wallet, networkName);

    if (!formattedAddress || (isNativeEvm && !BaseApi.isEthereumAddress(formattedAddress))) return;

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
        const exact = group.balances.find((balance) =>
          matchesNetwork(balance) && (balance.id === assetId || getCanonicalAssetId(balance) === assetId)
        );
        if (exact) {
          searchedAsset = exact;
          break;
        }
        if (group.groupId === assetId) searchedAsset ??= group.balances.find(matchesNetwork);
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

    // Legacy SORA catalogs use the staking service for their activity query.
    const url = type === 'sora' && isSora(networkName) ? (externalApi?.staking?.url ?? historyUrl) : historyUrl;
    const history = await fetchHistory(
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

    if (history) {
      this.setHistory({
        networkName: networkName.toLowerCase(),
        walletAddress: BaseApi.formatAddress(wallet),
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
