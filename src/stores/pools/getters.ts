import { useAccountsStore } from '../accounts';
import { useNetworksStore } from '../networks';
import type { PoolParams } from '@/stores/pools/types';
import type { State } from './state';
import { isSameString } from '@/helpers';
import { matchesNetworkSelection } from '@/helpers/networkSelection';

type Getters = {
  allPoolsItemsMap(state: State): PoolParams[];
  poolsItems(state: State): PoolParams[];
  myPoolsItems(state: State): PoolParams[];
};

export const getters: Getters = {
  allPoolsItemsMap({ allPoolsItems, poolsWallet }): PoolParams[] {
    const { balances, selectedWallet, selectedNetwork } = useAccountsStore();
    if (poolsWallet !== selectedWallet.address) return [];

    const { networks } = useNetworksStore();
    return allPoolsItems
      .filter(({ network }) => matchesNetworkSelection(
        networks.find(({ name }) => isSameString(name, network)), selectedNetwork, selectedWallet.address
      ))
      .map(params => {
        const enrich = (asset: typeof params.asset1) => {
          const group = balances?.find(({ groupId }) => isSameString(groupId, asset.id));
          const balance = group?.balances?.find(({ name }) => isSameString(name, params.network));
          return {
            ...asset,
            transferableAmount: balance?.transferable ?? '0',
            priceId: group?.priceId ?? '',
            icon: group?.icon || asset.icon,
            color: group?.color ?? '',
          };
        };
        return { ...params, asset1: enrich(params.asset1), asset2: enrich(params.asset2) };
      });
  },

  poolsItems(): PoolParams[] {
    const allPoolsItems: PoolParams[] = this.allPoolsItemsMap as unknown as PoolParams[];

    return allPoolsItems.filter(({ isMyPool }) => !isMyPool);
  },

  myPoolsItems(): PoolParams[] {
    const allPoolsItems: PoolParams[] = this.allPoolsItemsMap as unknown as PoolParams[];

    return allPoolsItems.filter(({ isMyPool }) => isMyPool);
  },
};
