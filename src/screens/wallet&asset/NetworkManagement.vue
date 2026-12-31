<template>
  <AboveForm :header="getLocale('header')" :fullScreen="true" @closeHandler="$emit('handlerClose')">
    <div class="management">
      <SearchInput
        :value="filterValue"
        :resultCount="filteredOptionsNetworks.length"
        placeholder="common.searchNetwork"
        class="search-input"
        width="100%"
        data-testid="networkSearch"
        @change="changeFilterValue"
      />

      <Tooltip text="common.copied" target=".search-input" placement="bottom" />

      <Tabs :activeTab="activeTab" :tabs="tabs" @update:activeTab="updateActiveTab" />

      <div v-show="!isNetworksExists" class="network__list-no-found" data-testid="networkNoFound">
        {{ $t('header.networkManagement.notFound') }}
      </div>

      <NetworkItem
        v-show="isNetworksExists"
        :network="networkGroup"
        :isNetworkGroup="true"
        :isAvailable="true"
        :isSelected="isGroupSelected"
        @onChangeNetwork="toggleNetworkType"
      />

      <div v-show="isNetworksExists" class="container" :class="networkListClasses">
        <Scroll>
          <ul class="network__list">
            <template> </template>

            <NetworkItem
              v-for="network in filteredOptionsNetworks"
              :network="network"
              :isSelected="isNetworkSelected(network.name)"
              :key="network.name"
              :ref="network.name"
              :isAvailable="isAvailableNetwork(network.name)"
              @onChangeNetwork="enableSingleNetwork(network.name)"
              @onToggleFavorite="toggleFavorite(network.name)"
            />

            <Tooltip
              text="common.unavailableNetworkMessage"
              :maxWidth="300"
              :delay="0"
              target=".unavailable"
              :arrow="true"
              placement="top"
            />
          </ul>
        </Scroll>
      </div>
    </div>
  </AboveForm>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import NetworkItem from './NetworkItem.vue';
import type { Tab } from '@/interfaces/ui';
import { isNetworkGroup } from '@/helpers/common';
import { isPopularNetwork } from '@/helpers/networkSelection';
import { mobileChainMatches } from '@/helpers/mobileChain';
import { ALL_NETWORKS, FAVORITE_NETWORKS, POPULAR_NETWORKS } from '@/consts/networks';
import BaseApi from '@/util/BaseApi';
import { IS_POPUP } from '@/consts/globalClient';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
type Tabs = {
  [ALL_NETWORKS]: Tab;
  [POPULAR_NETWORKS]: Tab;
  [FAVORITE_NETWORKS]: Tab;
};

export default defineComponent({ name: 'NetworkManagement',
  components: {
    NetworkItem,
  },
  props: {
    type: String,
  },
  data() {
    return {
      tabs: {
    [ALL_NETWORKS]: {
      label: 'header.networkManagement.tabs.all',
      name: ALL_NETWORKS,
    },
    [POPULAR_NETWORKS]: {
      label: 'header.networkManagement.tabs.popular',
      name: POPULAR_NETWORKS,
    },
    [FAVORITE_NETWORKS]: {
      label: 'header.networkManagement.tabs.favorites',
      name: FAVORITE_NETWORKS,
    },
  },
      accountsStore: useAccountsStore(),
      networksStore: useNetworksStore(),
      filterValue: '',
      pendingFavorites: [] as { address: string; network: string }[],
      viewActive: true,
      activeTab: ALL_NETWORKS,
      value: '',
    };
  },
  computed: {
    isGroupSelected() {
      return this.accountsStore.selectedNetwork.toLowerCase() === this.activeTab;
    },
    networkListClasses() {
      return IS_POPUP ? '' : 'container--fullscreen';
    },
    networkGroup() {
      return { name: this.$t(`header.networkManagement.${this.activeTab}`), icon: 'all-networks' };
    },
    filterByGroupNetworks() {
      if (this.activeTab === ALL_NETWORKS) return this.networksStore.selectableNetworks;

      if (this.activeTab === POPULAR_NETWORKS) {
        return this.networksStore.selectableNetworks
          .filter(isPopularNetwork)
          .sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
      }

      return this.networksStore.selectableNetworks.filter(({ favorite }) => favorite.includes(this.walletAddress));
    },
    sortAvailableNetworks() {
      return [...this.filterByGroupNetworks].sort((a, b) => {
            const aAvailable = this.isAvailableNetwork(a.name);
            const bAvailable = this.isAvailableNetwork(b.name);

            return aAvailable === bAvailable ? 0 : aAvailable === true ? -1 : 1;
          });
    },
    filteredOptionsNetworks() {
      const filter = this.filterValue.trim().toLowerCase();

          return this.sortAvailableNetworks.filter(({ name }) => name.toLowerCase().includes(filter));
    },
    isNetworksExists() {
      return this.filteredOptionsNetworks.length !== 0;
    },
    walletAddress() {
      return this.accountsStore.selectedWallet.address;
    },
    selectedAccount() {
      return this.accountsStore.accounts.find(({ address }) => address === this.walletAddress);
    },
  },
  watch: {
    walletAddress: {
      immediate: true,
      handler() {
        const selection = this.accountsStore.selectedNetwork.toLowerCase();
        this.activeTab = isNetworkGroup(selection) ? selection as keyof Tabs : ALL_NETWORKS;
      },
    },
  },
  beforeUnmount() { this.viewActive = false; },
  methods: {
    changeFilterValue(value: string) {
      this.filterValue = value;
    },
    getLocale(key: string) {
      return `header.networkManagement.${key}`;
    },
    isAvailableNetwork(network: string) {
      const selectedNetwork = this.networksStore.getNetwork(network);

          if (this.accountsStore.selectedWallet.isMobile) {
            if (!this.selectedAccount) return false;

            if (!this.selectedAccount.chains) return false;

            return mobileChainMatches(selectedNetwork, this.selectedAccount.chains);
          }

          if (!this.accountsStore.selectedWallet.hasEthereum && BaseApi.isEthereumNetwork(network)) return false;

          return true;
    },
    isNetworkSelected(name: string) {
      return this.accountsStore.selectedNetwork.toLowerCase() === name.toLowerCase();
    },
    updateActiveTab(tab: Tab) {
      this.activeTab = tab.name as keyof Tabs;
    },
    toggleNetworkType() {
      if (this.isGroupSelected) return;

          const network = this.tabs[this.activeTab].name;

          this.accountsStore.setSelectedNetwork(network);

          const prepNotification = this.$t(this.getLocale('groupSelected'), {
            group: this.$t(this.tabs[this.activeTab].label),
          }).toString();

          this.$notify({ title: prepNotification, message: '', type: 'success' });
    },
    enableSingleNetwork(network: string) {
      const isSelected = this.isNetworkSelected(network);

          if (isSelected) return;

          this.accountsStore.setSelectedNetwork(network);
          void this.networksStore.loadIndexerNetworkBalance(network).catch(() => undefined);

          const prepNotification = this.$t(this.getLocale('networkSelected'), { network }).toString();

          this.$notify({ title: prepNotification, message: '', type: 'success' });
    },
    async toggleFavorite(network: string) {
      const address = this.walletAddress;
      if (!this.viewActive || this.pendingFavorites.some(item => item.address === address && item.network === network)) return;
      this.pendingFavorites.push({ address, network });
      try {
        const isFavorite = await this.networksStore.toggleFavoriteNetwork({ networkName: network, address });
        if (!this.viewActive || this.accountsStore.selectedWallet.address !== address) return;
        const title = this.$t(this.getLocale(isFavorite ? 'deleteFavorite' : 'addFavorite'), { network });
        this.$notify({ title: title as string, message: '', type: 'success' });
      } catch {
        if (this.viewActive && this.accountsStore.selectedWallet.address === address)
          this.$notify({ title: this.$t('addWallet.google.somethingWrong'), message: '', type: 'error' });
      } finally {
        this.pendingFavorites = this.pendingFavorites.filter(item => item.address !== address || item.network !== network);
      }
    },
  },
});
</script>

<style lang="scss" scoped>
.management {
  display: flex;
  flex-direction: column;
  height: 100%;

  .search-input {
    padding-bottom: 16px;
  }
}

.button {
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 5px 15px;
  height: 30px;
  background: $secondary-background-color;
  border-radius: 30px;
  font-weight: 700;
  font-size: 0.75rem;
  text-transform: uppercase;
  color: $plain-white;
  margin: 5px 14px 0 0;
  border: none;
  cursor: pointer;

  &:hover {
    background: $default-background-color;
  }
}

.container {
  height: 350px;
  overflow-y: hidden;

  &--fullscreen {
    height: calc(100vh - 270px);
  }
}

.network__list {
  display: flex;
  flex-flow: column nowrap;
  padding: 0;
  height: 100%;
}

.network__list-no-found {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  font-size: 0.875em;
  font-weight: 600;
  color: $gray-2-color;
}
</style>
