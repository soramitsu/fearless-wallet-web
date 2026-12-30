import { useAccountsStore } from '../accounts';
import { useNetworksStore } from '../networks';
import type { GetStakingHistory, GetStakingNetwork, NetworkParams } from '@/stores/staking/types';
import type { State } from './state';
import type { SoraHistoryElement, SubqueryHistory } from '@/interfaces';
import { isSameString, isSora } from '@/helpers';
import { FAVORITE_NETWORKS, POPULAR_NETWORKS } from '@/consts/networks';
import { isNetworkGroup } from '@/helpers/common';
import { soraHistoryAssets } from '@/history/accountHistory';

type CountStoreComputedGetters = {
  [Getter in keyof Getters]: ReturnType<Getters[Getter]>;
};

type CountStoreStateAndGetters = State & CountStoreComputedGetters;

export type Getters = {
  allStakingItems(state: State): NetworkParams[];
  stakingItems(this: CountStoreStateAndGetters): NetworkParams[];
  myStakingItems(this: CountStoreStateAndGetters): NetworkParams[];
  getStakingNetwork(this: CountStoreStateAndGetters): GetStakingNetwork;
  getStakingHistory(state: State): GetStakingHistory;
};

function withTransferableAmount(params: NetworkParams): NetworkParams {
  const group = useAccountsStore().balances?.find(({ groupId }) => isSameString(groupId, params.assetId));
  if (!group?.balances) return params;
  const balance = group.balances.find(({ name }) => isSameString(name, params.network));
  return { ...params, transferableAmount: balance?.transferable ?? '0' };
}

export const getters: Getters = {
  allStakingItems({ allStakingNetworks }): NetworkParams[] {
    const accountsStore = useAccountsStore();
    const networksStore = useNetworksStore();

    const selectedWallet = accountsStore.selectedWallet;
    const selectedNetwork = accountsStore.selectedNetwork;
    const networks = networksStore.networks;

    return allStakingNetworks
      .filter(({ network }) => {
        if (!isNetworkGroup(selectedNetwork)) return isSameString(network, selectedNetwork);

        const stakingNetwork = networks.find(({ name }) => isSameString(name, network));

        if (isSameString(selectedNetwork, POPULAR_NETWORKS)) return stakingNetwork?.rank !== undefined;

        if (isSameString(selectedNetwork, FAVORITE_NETWORKS)) return stakingNetwork?.favorite?.includes(selectedWallet.address);

        return true;
      })
      .map(withTransferableAmount);
  },

  stakingItems(this) {
    return this.allStakingItems.filter(({ totalStake }) => totalStake === '0');
  },

  myStakingItems(this) {
    return this.allStakingItems.filter(({ totalStake }) => totalStake !== '0');
  },

  getStakingNetwork(this) {
    // A saved link or open position must survive changes to the list filter.
    return (networkName: string) => {
      const params = this.allStakingNetworks.find(({ network }) => isSameString(network, networkName));
      return params && withTransferableAmount(params);
    };
  },

  getStakingHistory: () => (networkName: string, assetId: string, stashAddress?: string, payeeAddress?: string) => {
    const networksStore = useNetworksStore();

    if (!stashAddress || !assetId) return [];
    if (isSora(networkName)) {
      const { nativeAsset, rewardAsset } = soraHistoryAssets(networksStore.getNetwork(networkName)?.assets);
      const history: SubqueryHistory = networksStore.getHistory(nativeAsset, networkName, stashAddress);
      const nodes = (history?.nodes as unknown as SoraHistoryElement[]) ?? [];
      const stakingXor = nodes.filter(({ module }) => module === 'staking');

      // With no payee, getHistory would otherwise read the active wallet's rewards.
      const historyVal = payeeAddress ? networksStore.getHistory(rewardAsset, networkName, payeeAddress) : undefined;
      const nodesVal = (historyVal?.nodes as unknown as SoraHistoryElement[]) ?? [];
      const stakingVal = nodesVal.filter(({ module }) => module === 'staking');

      return [...stakingXor, ...stakingVal].sort(
        ({ timestamp: timestamp1 }, { timestamp: timestamp2 }) => +timestamp2 - +timestamp1
      );
    }

    // TODO staking доделать когда появятся новые сети для стейкинга
    return networksStore.getHistory(assetId, networkName, stashAddress)?.nodes ?? [];
  },
};
