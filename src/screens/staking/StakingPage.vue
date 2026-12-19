<template>
  <div class="staking">
    <header class="staking-header">
      <div class="staking-balance">
        <span class="label" data-testid="labelStakingbalance"> {{ $t('staking.stakingBalance') }} </span>

        <div class="balance">
          <WalletBalance class="wallet-balance" :balance="stakingBalance" :loading="stakingBalance === undefined" />

          <Loading v-if="showLoading" :width="28" class="balance-loading" />
        </div>
      </div>
    </header>

    <ContentForm fillHeight>
      <div class="content">
        <Loader v-if="showLoader" />

        <div v-else-if="noStakingItems" class="no-staking">{{ $t('staking.noStaking') }}</div>

        <template v-else>
          <StakingSettings
            :activeTabName="activeTabName"
            :filterValue="filterValue"
            :showStakingItems="showStakingItems"
            :showMyStakingItems="showMyStakingItems"
            @update:filterValue="updateFilterValue"
            @update:activeTabName="updateActiveTabName"
          />

          <Scroll>
            <template v-if="haveFilteredItems">
              <template v-if="isAllTab">
                <StakingItem
                  v-for="item in filteredStakingItems"
                  :key="item.network"
                  :stakingNetwork="item"
                  @click="updateNetworkBond(item)"
                />
              </template>

              <template v-else>
                <MyStakingItem v-for="item in filteredMyStakingItems" :key="item.network" :stakingNetwork="item" />
              </template>
            </template>

            <div v-else class="nothing-found" data-testid="nothingFound">{{ $t('common.nothingFound') }}</div>
          </Scroll>
        </template>
      </div>
    </ContentForm>

    <Bond v-if="showBond" :stakingNetwork="stakingNetwork" @closeBond="updateNetworkBond" />
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import type { StakingTab } from '@/interfaces';
import type { NetworkParams } from '@/stores';
import { CONTENT_FORM_HEIGHT } from '@/consts/global';
import { networksIsPending } from '@/helpers/shimmers';
import WalletBalance from '@/screens/main/WalletBalance.vue';
import StakingSettings from '@/screens/staking/StakingSettings.vue';
import StakingItem from '@/screens/staking/StakingItem.vue';
import MyStakingItem from '@/screens/staking/MyStakingItem.vue';

import Bond from '@/screens/staking/Bond.vue';
import { isSubstrString, isSameString } from '@/helpers';
import { getCostOfAssets } from '@/helpers/transfers';
import { useStakingStore } from '@/stores/staking';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import { useWalletRecovery } from '@/util/useWalletRecovery';

export default defineComponent({ name: 'StakingPage',
  setup: () => ({ recoveryOnly: useWalletRecovery() }),
  components: {
    Bond,
    StakingItem,
    MyStakingItem,
    WalletBalance,
    StakingSettings,
  },
  data() {
    return {
      stakingStore: useStakingStore(),
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
      activeTabName: '',
      filterValue: '',
      isLoading: false,
      stakingNetwork: null,
    };
  },
  computed: {
    filteredStakingItems() {
      if (this.filterValue === '') return this.stakingStore.stakingItems;

          return this.stakingStore.stakingItems.filter(({ network }) => isSubstrString(network, this.filterValue));
    },
    recoveryStakingItems() {
      // A zero staked balance does not rule out unclaimed rewards.
      return this.recoveryOnly ? this.stakingStore.allStakingItems : this.stakingStore.myStakingItems;
    },
    filteredMyStakingItems() {
      if (this.filterValue === '') return this.recoveryStakingItems;

          return this.recoveryStakingItems.filter(({ network }) => isSubstrString(network, this.filterValue));
    },
    haveFilteredItems() {
      if (this.isAllTab) return this.filteredStakingItems.length;

          return this.filteredMyStakingItems.length;
    },
    showLoader() {
      if (this.activeTabName === 'all' && this.isLoading) return true;

          return this.activeTabName === '';
    },
    noStakingItems() {
      return !this.showStakingItems && !this.showMyStakingItems;
    },
    showStakingItems() {
      return !this.recoveryOnly && this.stakingStore.stakingItems.length !== 0;
    },
    showMyStakingItems() {
      return this.recoveryStakingItems.length !== 0;
    },
    showBond() {
      return !this.recoveryOnly && this.stakingNetwork !== null;
    },
    showLoading() {
      const networks = this.networksStore.networks.filter(({ name }) =>
            this.stakingStore.myStakingItems.some(({ network }) => isSameString(name, network))
          );

          return networksIsPending(networks);
    },
    contentFormHeight() {
      return CONTENT_FORM_HEIGHT;
    },
    stakingBalance() {
      let total = 0;
      for (const { totalStake, assetId } of this.stakingStore.myStakingItems) {
        const asset = this.accountsStore.balances.find(({ groupId }) => groupId === assetId);
        if (!asset) return undefined;
        const price = this.networksStore.getAssetPrice(asset.priceId ?? '').price;
        total += getCostOfAssets(totalStake, price) as number;
      }
      return total;
    },
    isAllTab() {
      return !this.recoveryOnly && this.activeTabName === 'all';
    },
  },
  watch: {
    "showStakingItems": 'updateTab1',
    "showMyStakingItems": 'updateTab2',
    'accountsStore.selectedWallet.address': {
      flush: 'sync',
      handler() {
        this.stakingNetwork = null;
        void this.updateTabStakingParams(0);
      },
    },
    recoveryOnly(restricted: boolean) {
      if (restricted) this.stakingNetwork = null;
    },
  },
  async created() {
    const updateTab = () => this.updateActiveTabName(this.showStakingItems ? 'all' : 'my');

        if (this.showMyStakingItems && !this.showStakingItems) updateTab();

        await this.updateTabStakingParams(0);

        if (this.activeTabName === '') updateTab();
  },
  methods: {
    updateTab1(newValue: boolean) {
      if (!newValue) this.updateActiveTabName('my');
    },
    updateTab2(newValue: boolean) {
      if (!newValue) this.updateActiveTabName('all');
    },
    async updateTabStakingParams(delay = 5000) {
      this.isLoading = true;
      try {
        await this.stakingStore.getStakingParams({ delay });
      } catch (error) {
        console.warn('Unable to refresh staking details', error);
      } finally {
        this.isLoading = false;
      }
    },
    updateFilterValue(value: string) {
      this.filterValue = value;
    },
    updateActiveTabName(name: StakingTab) {
      this.activeTabName = this.recoveryOnly ? 'my' : name;
    },
    updateNetworkBond(stakingNetwork: Nullable<NetworkParams> = null, updated = false) {
      if (this.recoveryOnly) return;
      this.stakingNetwork = stakingNetwork;

          if (updated) this.updateTabStakingParams();
    },
  },
});
</script>

<style lang="scss" scoped>
.staking {
  display: flex;
  flex-direction: column;

  .staking-header {
    min-height: 46px;
    display: flex;
    justify-content: space-between;
    margin-bottom: 3px;
  }

  .balance {
    display: flex;

    .wallet-balance {
      font-size: 1.375em;
      line-height: 28px;
    }

    .balance-loading {
      margin-left: 10px;
    }
  }

  .staking-balance {
    display: flex;
    flex-direction: column;
    text-transform: uppercase;

    .label {
      color: $gray-color;
      font-weight: 500;
      margin-bottom: 7px;
    }
  }

  .content {
    padding: $default-padding $default-padding 0;
    height: 100%;
    display: flex;
    flex-direction: column;

    .no-staking {
      display: flex;
      justify-content: center;
      align-items: center;
      height: 100%;
      margin: auto;
    }
  }

  .nothing-found {
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }
}
</style>
