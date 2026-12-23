<template>
  <div class="asset">
    <AssetInfo :currency="headerCurrency" :price="assetPrice" />

    <div v-if="legacyCrowdloanEvidence.hasEvidence" class="legacy-crowdloan" data-testid="legacyCrowdloan">
      <div>
        <div class="legacy-crowdloan__title">{{ $t('assets.legacyCrowdloan') }}</div>
        <div class="legacy-crowdloan__detail">{{ legacyCrowdloanDetail }}</div>
      </div>

      <div class="legacy-crowdloan__network">{{ selectedNetworkAsset.name }}</div>
    </div>

    <router-view
      :currency="currentCurrency"
      @openHistoryDetailsForm="openHistoryDetailsForm"
      @toggleVisible="toggleVisible"
    >
    </router-view>

    <HistoryDetailsForm
      v-if="showHistoryDetailsForm"
      :historyElement="historyElement"
      :assetId="selectedAssetId"
      :selectedNetwork="selectedLocalNetwork"
      @handlerClose="closeHistoryDetailsForm"
    />

    <BuyPopup
      v-if="showBuyPopup"
      :asset="selectedAssetUpper"
      :address="displayAddressByNetwork"
      :providers="providers"
      @closePopup="toggleVisible(false)"
    />
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import type { BalanceItem } from '@extension-base/api/evm/types';
import type { HistoryElement } from '@/interfaces/history';
import HistoryDetailsForm from '@/screens/wallet&asset/asset/HistoryDetailsForm.vue';
import NetworkManagementButton from '@/screens/main/NetworkManagementButton.vue';
import AssetInfo from '@/screens/wallet&asset/asset/AssetInfo.vue';
import NetworkManagement from '@/screens/wallet&asset/NetworkManagement.vue';
import BuyPopup from '@/screens/wallet&asset/BuyPopup.vue';
import BaseApi from '@/util/BaseApi';
import { NETWORKS_GROUPS } from '@/consts/networks';
import { isNetworkGroup } from '@/helpers/common/index';
import { IS_POPUP } from '@/consts/globalClient';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import {
  getLegacyCrowdloanEvidence,
  isLegacyCrowdloanAssetContext,
  type LegacyCrowdloanAssetContext,
} from '@/portfolio/legacyCrowdloan';
import { getBalancePrice, getCanonicalAssetId, holdingBalance, sharedAssetPrice, type AssetPriceDecision } from '@/portfolio/assetIdentity';
import { findAssetGroup, getAssetPageBalances } from '@/helpers/currencies';
import { FPNumber } from '@/sora/number';

export default defineComponent({
  name: 'Asset',
  components: {
    AssetInfo,
    BuyPopup,
    HistoryDetailsForm,
    NetworkManagementButton,
    NetworkManagement,
  },
  data() {
    return {
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
      historyElement: null,
      showBuyPopup: false,
      showTipPopup: false,
      filterValue: '',
    };
  },
  computed: {
    historyContext() {
      return JSON.stringify([
        this.accountsStore.selectedWallet.address, this.selectedAssetId, this.selectedLocalNetwork,
        this.networksStore.getNetwork(this.selectedLocalNetwork)?.chainId,
      ]);
    },
    showHistoryDetailsForm() {
      return this.historyElement !== null;
    },
    isGroupIcon() {
      return isNetworkGroup(this.accountsStore.selectedNetwork);
    },
    selectedNetworkIcon() {
      if (this.isGroupIcon) return 'all-networks';

      return this.networksStore.getNetwork(this.accountsStore.selectedNetwork).icon;
    },
    selectedLocalNetwork() {
      return this.$route.params.selectedNetwork ?? '';
    },
    isHistoryPage() {
      if (!NETWORKS_GROUPS.includes(this.accountsStore.selectedNetwork)) return false;

      return this.selectedLocalNetwork === '';
    },
    providers() {
      return this.currentCurrency.providers ?? [];
    },
    mainNetwork() {
      const currency = this.currentCurrency.balances?.find((network) => network.isUtility || network.isNative);

      return currency ? currency.name : '';
    },
    currentCurrency() {
      return (
        findAssetGroup(
          this.accountsStore.balances,
          String(this.selectedAssetId),
          String(this.selectedLocalNetwork)
        )! ?? {}
      );
    },
    selectedNetworkAsset() {
      const onNetwork = (balance) =>
        balance.name.toLowerCase() === String(this.selectedLocalNetwork).toLowerCase();
      const balances = this.currentCurrency.balances ?? [];

      // The registry id names one asset; a group or on-chain id is only the fallback of older links.
      return (
        balances.find((balance) => onNetwork(balance) && balance.id === this.selectedAssetId) ??
        balances.find(
          (balance) =>
            onNetwork(balance) &&
            (this.currentCurrency.groupId === this.selectedAssetId ||
              getCanonicalAssetId(balance) === this.selectedAssetId)
        ) ??
        {}
      );
    },
    legacyCrowdloanContext(): LegacyCrowdloanAssetContext {
      const networkAsset = this.selectedNetworkAsset;
      const utilityAsset = this.accountsStore.balances
        .flatMap(({ balances }) => balances)
        .find(
          ({ name, isNative, isUtility }) =>
            (isUtility || isNative) && name.toLowerCase() === String(this.selectedLocalNetwork).toLowerCase()
        );

      return {
        networkName: networkAsset.name ?? String(this.selectedLocalNetwork),
        assetId: networkAsset.id ? getCanonicalAssetId(networkAsset) : '',
        utilityAssetId: utilityAsset ? getCanonicalAssetId(utilityAsset) : '',
        isNative: networkAsset.isNative === true,
        isUtility: networkAsset.isUtility === true,
        walletAddress: this.accountsStore.selectedWallet.address ?? '',
      };
    },
    legacyCrowdloanContextKey() {
      if (!isLegacyCrowdloanAssetContext(this.legacyCrowdloanContext)) return '';

      const context = this.legacyCrowdloanContext;

      return `${context.networkName.toLowerCase()}:${context.assetId}:${context.walletAddress}`;
    },
    legacyCrowdloanHistory() {
      if (!this.legacyCrowdloanContextKey) return [];

      return (
        this.networksStore.getHistory(
          this.legacyCrowdloanContext.assetId,
          this.legacyCrowdloanContext.networkName.toLowerCase()
        )?.nodes ?? []
      );
    },
    legacyCrowdloanEvidence() {
      return getLegacyCrowdloanEvidence(this.legacyCrowdloanContext, this.legacyCrowdloanHistory);
    },
    legacyCrowdloanDetail() {
      const { contributionCount, recoveryCount } = this.legacyCrowdloanEvidence;

      if (contributionCount > 0 && recoveryCount > 0) {
        return this.$t('assets.legacyCrowdloanContributionAndRecovery', { contributionCount, recoveryCount });
      }
      if (contributionCount > 0) {
        return this.$t('assets.legacyCrowdloanContribution', { count: contributionCount });
      }

      return this.$t('assets.legacyCrowdloanRecovery', { count: recoveryCount });
    },
    displayAddressByNetwork() {
      if (this.isHistoryPage) return BaseApi.formatAddress(this.accountsStore.selectedWallet, this.mainNetwork);

      return BaseApi.formatAddress(this.accountsStore.selectedWallet, this.selectedLocalNetwork);
    },
    selectedAssetId() {
      return this.$route.params.assetId ?? '';
    },
    selectedAsset() {
      return this.currentCurrency.symbol?.toLowerCase() ?? '';
    },
    iconPosition() {
      return `top: 24px; right:${IS_POPUP ? '67px' : '131px'};`;
    },
    selectedAssetUpper() {
      return this.selectedAsset.toUpperCase();
    },
    headerCurrency() {
      if (!this.selectedLocalNetwork) return this.currentCurrency;
      const asset = this.selectedNetworkAsset;
      return { ...this.currentCurrency, balances: asset.id ? [asset] : [] };
    },
    /** Use the same selection as the header. A zero holding cannot veto the price of a funded member. */
    pricedBalances(): BalanceItem[] {
      const { counted: balances } = getAssetPageBalances(
        this.headerCurrency, this.selectedLocalNetwork || this.accountsStore.selectedNetwork
      );
      const held = balances.filter((balance) => new FPNumber(holdingBalance(balance)).isGreaterThan(FPNumber.ZERO));

      return held.length ? held : balances;
    },
    /**
     * The price the portfolio trusts for exactly this asset, as the wallet's list shows it (`getBalancePrice`), or
     * `null`: the page then says the price is unavailable rather than showing $0.00. A token group's price id is not a
     * price for its members, and neither is a price of 0. Across networks one price is shown only when every network
     * has that same trusted price: a group never lends one network's price to another (portfolio contract §3).
     */
    assetPrice(): { price: number; priceChange: number | null } | null {
      const { tokenPriceMap, tokenPriceChange } = this.networksStore.assetsPrice;
      const decisions = this.pricedBalances.map((balance): AssetPriceDecision | undefined => {
        const network = this.networksStore.getNetwork(balance.name);

        return network
          ? getBalancePrice({
              network,
              balance,
              group: this.currentCurrency,
              prices: tokenPriceMap,
              priceChanges: tokenPriceChange,
            })
          : undefined;
      });
      const quote = sharedAssetPrice(decisions);

      if (!quote) return null;

      return {
        price: Number(quote.unitPrice),
        priceChange: quote.priceChangePercent === null ? null : Number(quote.priceChangePercent) / 100,
      };
    },
  },
  watch: {
    historyContext: { handler: 'closeHistoryDetailsForm', flush: 'sync' },
    legacyCrowdloanContextKey: {
      handler: 'loadLegacyCrowdloanEvidence',
      immediate: true,
    },
  },
  methods: {
    loadLegacyCrowdloanEvidence() {
      if (!this.legacyCrowdloanContextKey) return;

      void this.networksStore
        .fetchHistory({
          networkName: this.legacyCrowdloanContext.networkName,
          assetId: this.legacyCrowdloanContext.assetId,
        })
        .catch(() => undefined);
    },
    toggleVisible(value = true) {
      this.showBuyPopup = value;
    },
    handlerFilter(value: string) {
      this.filterValue = value;
    },
    openHistoryDetailsForm(historyElement: HistoryElement) {
      this.historyElement = historyElement;
    },
    closeHistoryDetailsForm() {
      this.historyElement = null;
    },
  },
});
</script>

<style lang="scss" scoped>
.asset {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  height: 450px;

  .legacy-crowdloan {
    min-height: 48px;
    padding: 8px 14px;
    border: 1px solid $fw-asset-detail-edge;
    border-radius: 12px;
    background: $secondary-background-color;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;

    &__title {
      color: $default-white;
      font-size: 0.875rem;
      font-weight: 600;
    }

    &__detail,
    &__network {
      color: $gray-color;
      font-size: 0.6875rem;
    }

    &__network {
      flex-shrink: 0;
    }
  }

  .popup-tip {
    position: absolute;
    display: flex;
    flex-flow: column;
    align-items: flex-end;
    height: 100px;
    width: 100%;
    gap: 10px;

    .controls {
      display: flex;
      flex-flow: row nowrap;
      align-items: center;
      gap: 15px;
    }

    .background-ellipse {
      display: flex;
      align-items: center;
      height: 32px;
      padding: 12px;
      font-size: 0.75rem;
      line-height: 18px;
      border-radius: 20px;
      background-color: $default-background-color;
      user-select: none;
    }

    .popup-tip__message {
      width: 260px;
    }

    .popup__button-width {
      width: 42px;
    }

    .icon-arrow-tip {
      display: flex;
      flex-flow: column;
      width: 100%;
      align-items: flex-end;
      padding-right: 60px;
      gap: 20px;
    }

    .icon__close {
      height: 18px;
      width: 18px;
    }
  }
}
</style>
