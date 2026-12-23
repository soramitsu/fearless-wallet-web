import type { PoolStore } from '.';
import type { GetPoolsParamsProps, SetAllPoolsItems } from './types';
import { POOLS_NETWORKS_LIST } from '@/stores/pools/state';
import { getPoolsParams } from '@/extension/messaging';
import { accountController } from '@/controllers';
import { useAccountsStore } from '@/stores/accounts';
import { withTimeout } from '@/util/endpointFailover';

const requests = new WeakMap<PoolStore, symbol>();

type Actions = {
  getPoolsParams(this: PoolStore, props?: GetPoolsParamsProps): Promise<void>;
  hidePoolsBanner(this: PoolStore): void;
  clearPoolsParams(this: PoolStore): void;
  updatePoolsParams(this: PoolStore, props: SetAllPoolsItems): void;
};

export const actions: Actions = {
  updatePoolsParams(poolParams) {
    requests.delete(this);
    this.poolsWallet = useAccountsStore().selectedWallet.address;
    // Every response is a complete catalog. A position's share cannot be carried across rows by index.
    this.allPoolsItems = poolParams.map(params => ({ ...params, loading: false }));
  },

  clearPoolsParams() {
    requests.delete(this);
    this.poolsWallet = null;
    this.allPoolsItems = [];
  },

  hidePoolsBanner() {
    accountController.setHidingPoolsBanner();

    this.showPoolsBanner = false;
  },

  async getPoolsParams(props = { delay: 0 }) {
    const accounts = useAccountsStore();
    const wallet = accounts.selectedWallet.address;
    if (this.poolsWallet !== wallet) this.clearPoolsParams();
    else this.allPoolsItems = this.allPoolsItems.map(item => ({ ...item, loading: true }));

    const request = Symbol();
    requests.set(this, request);
    const current = () => {
      if (requests.get(this) !== request) return false;
      if (accounts.selectedWallet.address === wallet) return true;
      this.clearPoolsParams();
      return false;
    };

    if (props.delay > 0) await new Promise<void>(resolve => setTimeout(resolve, props.delay));
    if (!current()) return;

    try {
      const poolParams = await withTimeout(
        getPoolsParams({ networks: POOLS_NETWORKS_LIST }), 30_000, () => new Error('Pool catalog timed out')
      );
      if (current()) this.updatePoolsParams(poolParams);
    } catch {
      // Screens await this refresh before leaving their loading state.
      if (current()) this.clearPoolsParams();
    }
  },
};
