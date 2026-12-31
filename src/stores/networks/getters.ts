import { useAccountsStore } from '../accounts';
import type { NetworkJson } from '@extension-base/types';
import type { GetNetwork, GetAssetPrice, GetNetworkGenesisHash, GetActiveNodesByNetwork } from './types';
import type { State } from './state';
import { WalletEcosystem, type GetHistory } from '@/interfaces';
import { soraHistoryAssetId } from '@/history/accountHistory';
import BaseApi from '@/util/BaseApi';
import { ALL_NETWORKS, FAVORITE_NETWORKS, NETWORKS_GROUPS, POPULAR_NETWORKS } from '@/consts/networks';
import { isSameString } from '@/helpers';
import { isPopularNetwork } from '@/helpers/networkSelection';

type Getters = {
  networks(state: State): NetworkJson[];
  selectableNetworks(state: State): NetworkJson[];
  activeNetworkForSelectedWallet(state: State): NetworkJson[];
  favoriteNetworksNames(state: State): { name: string; favorite: string[] }[];
  getNetwork(state: State): GetNetwork;
  getHistory(state: State): GetHistory;
  getActiveNodesByNetwork(state: State): GetActiveNodesByNetwork;
  getNetworkGenesisHash(state: State): GetNetworkGenesisHash;
  getAssetPrice(state: State): GetAssetPrice;
};

export const getters: Getters = {
  networks({ allNetworks }): NetworkJson[] {
    const accountsStore = useAccountsStore();
    const walletEcosystem = accountsStore.selectedWallet.walletEcosystem;

    if (walletEcosystem === WalletEcosystem.Ton || accountsStore.selectedWallet.isTon)
      return allNetworks.filter(({ ecosystem }) => isSameString(ecosystem, WalletEcosystem.Ton));

    if (walletEcosystem === WalletEcosystem.Solana)
      return allNetworks.filter(({ ecosystem }) => isSameString(ecosystem, WalletEcosystem.Solana));

    if (walletEcosystem === WalletEcosystem.Bitcoin)
      return allNetworks.filter(({ ecosystem }) => isSameString(ecosystem, WalletEcosystem.Bitcoin));

    if (walletEcosystem === WalletEcosystem.Iroha)
      return allNetworks.filter(({ ecosystem }) => isSameString(ecosystem, WalletEcosystem.Iroha));

    const substrateAndEvmNetworks = allNetworks.filter(
      ({ ecosystem }) =>
        !isSameString(ecosystem, WalletEcosystem.Ton) &&
        !isSameString(ecosystem, WalletEcosystem.Solana) &&
        !isSameString(ecosystem, WalletEcosystem.Bitcoin) &&
        !isSameString(ecosystem, WalletEcosystem.Iroha)
    );

    // An independently imported Ethereum key has no account on a Substrate network.
    if (walletEcosystem === WalletEcosystem.Evm)
      return substrateAndEvmNetworks.filter(({ ecosystem }) => !isSameString(ecosystem, WalletEcosystem.Substrate));

    const substrateNetworks = substrateAndEvmNetworks.filter(({ ecosystem }) =>
      isSameString(ecosystem, WalletEcosystem.Substrate)
    );

    return accountsStore.selectedWallet.hasEthereum ? substrateAndEvmNetworks : substrateNetworks;
  },

  // Universal wallets keep a Substrate primary account plus Bitcoin, Iroha, Solana and TON accounts. Their
  // networks are selectable as well, including test networks that stay inactive until chosen.
  selectableNetworks(state): NetworkJson[] {
    const { selectedWallet } = useAccountsStore();
    const networks = getters.networks(state);

    if (selectedWallet.walletEcosystem !== WalletEcosystem.Substrate) return networks;

    const universalEcosystems = [
      (selectedWallet.bitcoinAddress || selectedWallet.bitcoinTestnetAddress) && WalletEcosystem.Bitcoin,
      (selectedWallet.irohaAddress || selectedWallet.irohaPublicKeyHex) && WalletEcosystem.Iroha,
      selectedWallet.solanaAddress && WalletEcosystem.Solana,
      selectedWallet.tonAddress && WalletEcosystem.Ton,
    ].filter((ecosystem): ecosystem is WalletEcosystem => Boolean(ecosystem));

    return [
      ...networks,
      ...state.allNetworks.filter(({ ecosystem }) => universalEcosystems.some((item) => isSameString(ecosystem, item))),
    ];
  },

  activeNetworkForSelectedWallet(state): NetworkJson[] {
    const accountsStore = useAccountsStore();

    const selectedWallet = accountsStore.selectedWallet;
    const selectedNetwork = accountsStore.selectedNetwork.toLowerCase();

    // TON testnet is listed when chosen by name, never in the All or Popular groups.
    const walletNetworks = getters.selectableNetworks(state).filter(({ active, chainId }) =>
      active && !(chainId === 'ton:testnet' && (selectedNetwork === ALL_NETWORKS || selectedNetwork === POPULAR_NETWORKS))
    );

    if (NETWORKS_GROUPS.includes(selectedNetwork)) {
      if (selectedNetwork === ALL_NETWORKS) return walletNetworks;

      if (selectedNetwork === POPULAR_NETWORKS) return walletNetworks.filter((network) => isPopularNetwork(network));

      if (selectedNetwork === FAVORITE_NETWORKS)
        return walletNetworks.filter(({ favorite }) => favorite.includes(selectedWallet.address));
    }

    return walletNetworks.filter(({ name }) => isSameString(name, selectedNetwork));
  },

  favoriteNetworksNames({ allNetworks }) {
    return allNetworks.filter(({ favorite }) => favorite.length).map(({ name, favorite }) => ({ name, favorite }));
  },

  getNetwork:
    ({ allNetworks }) =>
    (networkNameOrChainId: string) => {
      return allNetworks.find(
        ({ name, chainId }) => isSameString(name, networkNameOrChainId) || isSameString(chainId, networkNameOrChainId)
      )!;
    },

  getNetworkGenesisHash:
    ({ allNetworks }) =>
    (networkName: string) => {
      const network = allNetworks.find(({ name }) => name === networkName)!;

      return `0x${network.chainId}`;
    },

  getAssetPrice:
    ({ assetsPrice }) =>
    (priceId: string) => {
      // либо цены нет вообще
      // либо цена === 0, как в кейсе для сора сабквери прайсинга
      if (!assetsPrice.tokenPriceMap[priceId]) return { price: 0, priceChange: 0, isExist: false };

      const price = assetsPrice.tokenPriceMap[priceId];
      const priceChange = assetsPrice.tokenPriceChange[priceId] / 100;

      return { price, priceChange, isExist: true };
    },

  getHistory:
    ({ history, allNetworks }) =>
    (assetId: string, networkName: string, address?: string) => {
      const accountsStore = useAccountsStore();
      const wallet = accountsStore.selectedWallet;

      const _address = address ? BaseApi.formatAddress({ address, ethereumAddress: address }) : wallet.address;

      const network = allNetworks.find(({ name }) => isSameString(name, networkName));
      const provider = network?.externalApi?.history?.type;
      const id = provider === 'sora' || provider === 'soraSubquery'
        ? soraHistoryAssetId(network?.assets ?? [], assetId)
        : assetId;
      const page = history[id]?.[_address]?.[networkName.toLowerCase()];
      return page?.sourceChainId === network?.chainId ? page : undefined;
    },

  getActiveNodesByNetwork:
    ({ allNetworks }) =>
    (networkName: string) => {
      const { currentProvider, nodes } = allNetworks.find(
        (net) => net.name.toLowerCase() === networkName.toLowerCase()
      )!;

      const node = nodes.find((node) => node.url === currentProvider);

      return !node ? nodes[0] : node;
    },
};
