import {
  WALLET_CONNECT_EIP155_NAMESPACE,
  WALLET_CONNECT_POLKADOT_NAMESPACE,
} from '@extension-base/services/wallet-connect-service/consts';
import { proposalChains } from '@extension-base/services/wallet-connect-service/protocol/methodScope';
import { getChainInfoByHalfGenesisHash } from '@extension-base/services/network-service/helpers';
import type { WcProposalNamespaces, WcSessionNamespaces } from '@extension-base/services/wallet-connect-service/protocol/types';
import { type ChainData, type SessionProposalNamespaces } from '@/interfaces/walletconnect';
import { useNetworksStore } from '@/stores/networks';

export const chainNamesFromRequest = (
  namespaces: WcSessionNamespaces | WcProposalNamespaces,
  key: string,
  isRequired: boolean
): ChainData[] => {
  const networksStore = useNetworksStore();
  const networks = networksStore.networks;
  const chains = proposalChains(key, namespaces[key]);
  const family = key.split(':')[0];
  const names: ChainData[] = [];

  if (!chains) return names;

  if (family === WALLET_CONNECT_EIP155_NAMESPACE) {
    for (const chain of chains) {
      const [, chainId] = chain.split(':');

      const net = networks.find((el) => +el.chainId === +chainId);

      if (net) names.push({ icon: net.icon, name: net.name, connected: net.active });
      else if (isRequired) {
        names.splice(0, names.length);
        break;
      }
    }
  } else if (family === WALLET_CONNECT_POLKADOT_NAMESPACE) {
    for (const chain of chains) {
      const [, chainId] = chain.split(':');

      const network = getChainInfoByHalfGenesisHash(networks, chainId);

      if (network) names.push({ connected: network.active, icon: network.icon, name: network.name });
      else if (isRequired) {
        names.splice(0, names.length);
        break;
      }
    }
  }

  return names;
};

export const transformNamespaces = (namespaces: SessionProposalNamespaces, isRequired: boolean): ChainData[] => {
  const chainData: ChainData[] = [];

  Object.keys(namespaces).forEach((namespace) =>
    chainData.push(...chainNamesFromRequest(namespaces, namespace, isRequired))
  );

  return chainData;
};
