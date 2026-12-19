<template>
  <ContentForm :height="contentFormHeight">
    <div class="history">
      <div class="history-settings">
        <div class="history-label">{{ $t('assets.history') }}:</div>

        <span v-if="nativeTransfersOnly" data-testid="nativeTransferHistory">{{ $t('assets.transfer') }}</span>
        <Dropdown
          v-else-if="!isTonWallet"
          :value="filterHistoryValue"
          :options="historyDropdownOption"
          data-testid="historyFilter"
          @handler="filterHistoryValueUpdate"
        />
      </div>

      <Scroll>
        <div :class="historyContainerClasses">
          <Loader v-if="showLoader" />

          <div v-else-if="isEmptyHistory" data-testid="noHistory">
            {{ $t(noHistoryProvider ? 'crossChainPage.unavailable' : 'assets.noHistory') }}
          </div>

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
          <a
            v-else-if="accountExplorerUrl && !showLoader"
            class="history-explorer"
            :href="accountExplorerUrl"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="subscanExplorerHistory"
          >
            {{ $t('ux.openExplorer') }}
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
import { isSora } from '@/helpers';
import { accountExplorer, nativeTransferSource } from '@/history/nativeTransfers';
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
    nativeTransfersOnly() {
      const network = this.networksStore.getNetwork(this.selectedNetwork);
      return Boolean(network && nativeTransferSource(network));
    },
    noHistoryProvider() {
      const network = this.networksStore.getNetwork(this.selectedNetwork);
      if (network?.ecosystem !== 'substrate' && network?.ecosystem !== 'ethereumBased') return false;
      const history = network.externalApi?.history;
      if (this.nativeTransfersOnly) return !this.isMainNetwork || !this.history;
      if (!history) return !!network.externalApi;
      return (history.type === 'subquery' || history.type === 'giantsquid') && this.historyRequest > 0 && !this.history;
    },
    accountExplorerUrl() {
      const network = this.networksStore.getNetwork(this.selectedNetwork);
      if (!network) return '';
      const fallback = accountExplorer(network, this.address);
      if (fallback) return fallback;
      if (!this.noHistoryProvider) return '';
      const explorer = network.externalApi?.explorers?.find(
        (entry) => entry.type === 'subscan' && entry.types?.includes('account')
      );
      // A remote template may select an existing Subscan account page only.
      if (!explorer || !/^https:\/\/[a-z0-9-]+\.subscan\.io\/\{type\}\/\{value\}$/.test(explorer.url) || !this.address) return '';
      // These legacy account routes return 404 even though the catalog still lists them.
      const host = new URL(explorer.url).hostname;
      if (/^(acala|karura|spiritnet|calamari|picasso|robonomics|composable)\.subscan\.io$/.test(host)) return '';
      return explorer.url.replace('{type}', 'account').replace('{value}', encodeURIComponent(this.address));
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
      if (BaseApi.isEthereumNetwork(this.selectedNetwork)) return this.accountsStore.selectedWallet.ethereumAddress;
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
      return this.accountsStore.selectedWallet.isTon;
    },
    filteredHistory() {
      if (this.nativeTransfersOnly || this.filterHistoryValue === 'all') return this.historyItems;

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
      return BaseApi.isEthereumNativeNetwork(this.selectedNetwork);
    },
    // Solana history comes from an optional indexer; the explorer always has
    // the full record, so the list never ends in an empty dead end.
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
      if (this.disposed || this.historyTimestamp + this.refreshTimeout > Date.now()) return false;
      if (!this.isSora && !this.isTonWallet && !this.isEthereumNativeNetwork && !this.isMainNetwork) return;
      if (this.historyItems.length === 0) this.showLoader = true;
      try {
        await this.networksStore.fetchHistory({ networkName: this.selectedNetwork, assetId: this.assetId });
      } catch {
        // Keep cached rows visible and allow the next refresh to retry.
      } finally {
        if (!this.disposed && request === this.historyRequest) this.showLoader = false;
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
