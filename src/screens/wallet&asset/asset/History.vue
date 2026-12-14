<template>
  <ContentForm :height="contentFormHeight">
    <div class="history">
      <div class="history-settings">
        <div class="history-label">{{ $t('assets.history') }}:</div>

        <Dropdown
          v-if="!isTonWallet"
          :value="filterHistoryValue"
          :options="historyDropdownOption"
          data-testid="historyFilter"
          @handler="filterHistoryValueUpdate"
        />
      </div>

      <Scroll>
        <div :class="historyContainerClasses">
          <Loader v-if="showLoader" />

          <div v-else-if="historyUnavailable && !history" data-testid="historyUnavailable">{{ $t('assets.historyUnavailable') }}</div>

          <div v-else-if="isEmptyHistory" data-testid="noHistory">{{ $t('assets.noHistory') }}</div>

          <template v-else>
            <HistoryItem
              v-for="(historyElement, index) in filteredHistory"
              :key="index"
              :historyElement="historyElement"
              :token="currency"
              :network="selectedNetwork"
              :address="accountsStore.selectedWallet.address"
              data-testid="historyItem"
              @click="openHistoryDetails(historyElement)"
            />
          </template>

          <a
            v-if="solanaExplorerUrl && !showLoader"
            class="history-explorer"
            :href="solanaExplorerUrl"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="solanaExplorerHistory"
          >
            {{ $t('assets.viewSolanaHistoryOnExplorer') }}
          </a>
        </div>
      </Scroll>
    </div>
  </ContentForm>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import HistoryItem from './HistoryItem.vue';
import type { FilterHistory, HistoryElement, SoraHistoryElement } from '@/interfaces';
import BaseApi from '@/util/BaseApi';
import { getUtilityAsset } from '@/helpers/currencies';
import { isSora, isTonNetwork } from '@/helpers';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import { MENU_HEIGHT } from '@/consts/layout';

export default defineComponent({ name: 'History', components: { HistoryItem } ,
  props: {
    currency: Object,
  },
  data() {
    return {
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
      filterHistoryValue: 'all',
      showLoader: false,
      historyUnavailable: false,
      refreshTimeout: 30000,
      historyRequest: 0,
      historyTimer: undefined as ReturnType<typeof setTimeout> | undefined,
      disposed: false,
    };
  },
  computed: {
    historyTarget() {
      return `${this.selectedNetwork}:${this.assetId}:${this.accountsStore.selectedWallet.address}:${this.isMainNetwork}`;
    },
    historyDropdownOption() {
      const options = [
            { label: 'assets.all', value: 'all' },
            { label: 'assets.transfer', value: 'transfer' },
            { label: 'assets.reward', value: 'reward' },
          ];

          if (!this.isSora) options.push({ label: 'assets.extrinsic', value: 'extrinsic' });

          return options;
    },
    contentFormHeight() {
      return this.isTonWallet ? 209 + MENU_HEIGHT : 209;
    },
    selectedNetwork() {
      return this.$route.params.selectedNetwork ?? '';
    },
    assetId() {
      return this.$route.params.assetId;
    },
    isEmptyHistory() {
      return this.filteredHistory?.length === 0;
    },
    historyContainerClasses() {
      return [
            'history-content',
            {
              'empty-history': this.isEmptyHistory,
            },
          ];
    },
    address() {
      if (this.isEthereumNativeNetwork || BaseApi.isEthereumNetwork(this.selectedNetwork)) return this.accountsStore.selectedWallet.ethereumAddress;
      if (BaseApi.isSolanaNetwork(this.selectedNetwork)) return this.accountsStore.selectedWallet.solanaAddress;
      if (BaseApi.isBitcoinNetwork(this.selectedNetwork)) {
        return BaseApi.formatAddress(this.accountsStore.selectedWallet, this.selectedNetwork);
      }

          const network = this.networksStore.getNetwork(this.selectedNetwork);

          return network ? BaseApi.encodeAddress(this.accountsStore.selectedWallet.address, network.addressPrefix) : '';
    },
    historyTimestamp() {
      if (!this.history) return Number.MIN_VALUE;

          return this.history.timestamp;
    },
    history() {
      if (!this.selectedNetwork)
            return { nodes: [], pageInfo: { endCursor: '0', startCursor: '0' }, timestamp: Number.MIN_VALUE };

          return this.networksStore.getHistory(this.assetId, this.selectedNetwork.toLowerCase());
    },
    historyItems() {
      if (!this.history) return [];

          return this.history.nodes;
    },
    isSora() {
      return isSora(this.selectedNetwork);
    },
    isTonWallet() {
      return this.accountsStore.selectedWallet.isTon || isTonNetwork(this.selectedNetwork);
    },
    filteredHistory() {
      if (this.filterHistoryValue === 'all') return this.historyItems;

          const field = this.filterHistoryValue as 'transfer' | 'reward';

          if (this.isSora) {
            const value = field === 'reward' ? 'rewarded' : field;

            const filteredHistory = (this.historyItems as unknown as SoraHistoryElement[]).filter((historyItem) => {
              return historyItem.method === value;
            });

            return filteredHistory;
          }

          return this.historyItems.filter((historyItem) => historyItem[field]);
    },
    isMainNetwork() {
      if (this.selectedNetwork === '' || this.accountsStore.balances.length === 0) return false;

          const utilityAsset = getUtilityAsset(this.accountsStore.balances, this.selectedNetwork);
          return Boolean(utilityAsset && this.assetId === utilityAsset.groupId);
    },
    isEthereumNativeNetwork() {
      return BaseApi.isEthereumNativeNetwork(this.selectedNetwork) || this.networksStore.getNetwork(this.selectedNetwork)?.ecosystem === 'ethereum';
    },
    // The explorer includes older activity beyond the recent transactions returned by public RPC nodes.
    solanaExplorerUrl() {
      if (!BaseApi.isSolanaNetwork(this.selectedNetwork)) return '';

      const address = this.accountsStore.selectedWallet.solanaAddress;

      if (!address) return '';

      const network = this.networksStore.getNetwork(this.selectedNetwork);
      const isDevnet = /devnet|testnet/iu.test(`${network?.name ?? ''} ${network?.chainId ?? ''}`);

      return `https://solscan.io/account/${encodeURIComponent(address)}${isDevnet ? '?cluster=devnet' : ''}`;
    },
  },
  watch: {
    historyTarget: 'watchSelectedNetwork',
  },
  mounted() {
    this.historyTimer = setTimeout(() => this.loadHistory(), 300);
  },
  beforeUnmount() {
    this.disposed = true;
    this.historyRequest += 1;
    clearTimeout(this.historyTimer);
  },
  methods: {
    async watchSelectedNetwork() {
      this.loadHistory();
    },
    async loadHistory() {
      const request = ++this.historyRequest;
      this.showLoader = false;
      this.historyUnavailable = false;
      if (this.disposed || this.historyTimestamp + this.refreshTimeout > Date.now()) return false;
      if (!this.isSora && !this.isTonWallet && !this.isEthereumNativeNetwork && !this.isMainNetwork && !BaseApi.isSolanaNetwork(this.selectedNetwork)) return;
      if (this.historyItems.length === 0) this.showLoader = true;
      try {
        await this.networksStore.fetchHistory({ networkName: this.selectedNetwork, assetId: this.assetId });
      } catch {
        // Keep cached rows visible and allow the next refresh to retry.
      } finally {
        if (!this.disposed && request === this.historyRequest) {
          this.showLoader = false;
          this.historyUnavailable = !this.history;
        }
      }
    },
    filterHistoryValueUpdate(name: FilterHistory) {
      this.filterHistoryValue = name;
    },
    openHistoryDetails(history: HistoryElement) {
      this.$emit('openHistoryDetailsForm', history);
    },
  },
});
</script>

<style lang="scss" scoped>
.history {
  height: 100%;
  display: flex;
  flex-direction: column;

  .history-settings {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin: 11px $default-padding 5px 18px;

    .history-label {
      font-weight: 600;
    }
  }

  .history-content {
    height: 100%;
    display: flex;
    flex-direction: column;
  }

  .empty-history {
    align-items: center;
    justify-content: center;
    margin-top: -26px;
  }

  .history-explorer {
    display: block;
    margin: 12px auto;
    color: $pink-lavender-color;
    font-size: 0.8rem;
    text-align: center;
  }
}
</style>
