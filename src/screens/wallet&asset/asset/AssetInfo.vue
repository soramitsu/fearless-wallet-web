<template>
    <ContentForm :height="160" :isStaticHeight="true" :bottomRightCorner="true">
      <div class="asset-info">
        <div class="asset__icon">
          <ExternalLogo :name="icon" :width="82" class="asset-logo" />
        </div>

        <div class="asset-info__content">
          <div class="asset__price">
            <!-- Only a price the portfolio trusts for this asset: without one there is no change and no "1 X =" line. -->
            <div v-if="hasPriceChange" class="asset__price-item asset__price-item-change" data-testid="assetPriceChange">
              <span :class="changePriceClasses">{{ priceChangeString }}</span>
              <span :class="changePriceClasses">{{ fiatPriceChangeString }}</span>
            </div>

            <span v-if="hasPrice" class="asset__price-item" data-testid="assetUnitPrice">{{ assetPriceString }}</span>

            <div v-if="showSettingsPopup" @click="toggleDetailsPopup">
              <Icon icon="three-dots-vertical" className="asset__price-details" />
            </div>
          </div>

          <Shimmer v-if="showShimmers" height="14px" width="120px" />

          <div v-else-if="emptySelection" class="asset__balance asset__balance--unpriced">
            {{ $t('portfolioPage.noBalanceInView') }}
          </div>

          <!-- A balance no provider could load is unknown, not zero. -->
          <div v-else-if="balanceUnavailable" class="asset__balance asset__balance--failed" data-testid="assetBalanceUnavailable">
            {{ $t('portfolioPage.balanceStatus.failed') }}
          </div>

          <div v-else class="asset__balance" data-testid="assetBalance">{{ countAssetsString }}</div>

          <Shimmer v-if="showShimmers" height="14px" width="120px" />

          <!-- The last amount a provider confirmed, marked as out of date. -->
          <span v-else-if="balanceFailed && !balanceUnavailable" class="asset__failed" data-testid="assetBalanceFailed">
            {{ heldFiatBalanceString }} · {{ $t('portfolioPage.balanceStatus.failed') }}
          </span>

          <!-- Without a trusted price this says so, as the wallet's list does: never $0.00, which reads as worthless. -->
          <span
            v-else-if="hasAmount"
            class="asset__balance asset__balance--fiat"
            :class="{ 'asset__balance--unpriced': !hasPrice }"
            data-testid="fiatAssetBalance"
          >
            {{ heldFiatBalanceString }}
          </span>

          <div v-if="hasAmount" class="asset__locked" @click="toggleBalanceDetailsPopup">
            <div class="asset__locked-content">
              <span class="asset__locked-title">{{ $t('assets.locked') }}</span>

              <span data-testid="lockedBalance">{{ lockedBalanceString }} </span>

              <Icon icon="info" class="details-icon" data-testid="lockedDetails" />
            </div>
          </div>
        </div>
      </div>
    </ContentForm>

    <BalanceDetailsPopup
      v-if="showBalanceDetailsPopup && hasAmount"
      :network="pickedNetwork"
      :currency="currency"
      :assetPrice="price"
      @closePopup="toggleBalanceDetailsPopup"
    />

    <AccountSettingsPopup
      v-if="showDetailsPopup"
      :selectedNetwork="selectedAssetNetwork"
      :showNodeSwitch="true"
      :showCopyAddress="false"
      :showExport="false"
      :showReplaceAccount="false"
      @handlerClose="toggleDetailsPopup"
    />
</template>
<script lang="ts">
import { defineAsyncComponent, defineComponent, type PropType } from 'vue';


import { APIItemState } from '@extension-base/api/types/networks';

import { getAssetBalanceTotals, getAssetPageBalances } from '@/helpers/currencies';
import { formatDecimalString } from '@/helpers/numbers';
import { FPNumber } from '@/sora/number';
import { isNetworkGroup } from '@/helpers/common';
import { previousFiatValue } from '@/portfolio/assetIdentity';
import BalanceDetailsPopup from '@/screens/wallet&asset/BalanceDetailsPopup.vue';
import { useAccountsStore } from '@/stores/accounts';

export default defineComponent({ name: 'AssetInfo',
  components: {
    BalanceDetailsPopup,
    AccountSettingsPopup: defineAsyncComponent(() => import('@/screens/accounts/AccountSettingsPopup.vue')),
  },
  props: {
    /**
     * The price the portfolio trusts for the asset on screen (Asset.vue), its change as a fraction. `null` when there
     * is none: the page then says the price is unavailable and shows no value, no unit price and no change.
     */
    price: {
      type: Object as PropType<{ price: number; priceChange?: number | null } | null>,
      default: null,
    },
    currency: Object,
  },
  data() {
    return {
      accountsStore: useAccountsStore(),
      showBalanceDetailsPopup: false,
      showDetailsPopup: false,
    };
  },
  computed: {
    selectedAssetNetwork() {
      return this.$route.params.selectedNetwork;
    },
    pickedNetwork() {
      return this.selectedAssetNetwork || this.accountsStore.selectedNetwork;
    },
    pageBalances() {
      return getAssetPageBalances(this.currency, this.pickedNetwork);
    },
    balanceTotals() {
      return getAssetBalanceTotals(this.pageBalances.counted);
    },
    heldAssetBalance() {
      return this.balanceTotals.total;
    },
    emptySelection() {
      return Boolean(this.currency?.balances?.length) && !this.pageBalances.selected.length;
    },
    hasAmount() {
      return !this.emptySelection && !this.showShimmers && !this.balanceUnavailable;
    },
    showShimmers() {
      if (this.emptySelection || this.balanceFailed) return false;

      return !navigator.onLine || !this.pageBalances.selected.some(({ state }) => state === APIItemState.READY);
    },
    /** Nothing on screen loaded and the last update failed: that is said, not shown as a load that never ends. */
    balanceFailed() {
      return (
        navigator.onLine &&
        !this.pageBalances.selected.some(({ state }) => state === APIItemState.READY) &&
        this.pageBalances.selected.some(({ state }) => state === APIItemState.ERROR)
      );
    },
    /**
     * The failed balance has no amount a provider confirmed before (a network group adds up loaded balances only),
     * so any amount would be a guess such as 0.
     */
    balanceUnavailable() {
      if (!this.balanceFailed) return false;
      if (isNetworkGroup(this.pickedNetwork)) return true;

      return this.pageBalances.selected.every(({ transferable, total, free }) =>
        [transferable, total, free].every((value) => value === undefined || value === null)
      );
    },
    icon() {
      return this.currency?.icon ?? '';
    },
    showSettingsPopup() {
      if (this.accountsStore.selectedWallet.isTon) return false;

          return this.selectedAssetNetwork !== '' && this.selectedAssetNetwork !== undefined;
    },
    /** A price above 0: 0 is how a price nobody knows used to arrive, and it is not one. */
    hasPrice(): boolean {
      const price = Number(this.price?.price);

      return Number.isFinite(price) && price > 0;
    },
    hasPriceChange(): boolean {
      return this.hasAmount && this.hasPrice && Number.isFinite(this.priceChange) && this.priceChange > -1;
    },
    priceChange(): number {
      return Number(this.price?.priceChange ?? Number.NaN);
    },
    priceChangeString() {
      return this.$n(this.priceChange, 'percent');
    },
    fiatPriceChangeString() {
      const current = new FPNumber(this.heldFiatBalance);
      const previous = previousFiatValue(current, new FPNumber(this.priceChange));
      return `(${this.accountsStore.fiatSymbol}${this.$n(Number(current.sub(previous).toString()), 'price')})`;
    },
    changePriceClasses() {
      const classes = ['price-change'];

          if (this.priceChange > 0) classes.push('up-price');
          else if (this.priceChange < 0) classes.push('down-price');

          return classes;
    },
    assetPriceString() {
      return `1 ${this.selectedAssetUpper} = ${this.accountsStore.fiatSymbol}${this.$n(Number(this.price?.price), 'price')}`;
    },
    lockedBalanceString() {
      return `${this.$n(Number(this.balanceTotals.totalLocked), 'decimal')} ${this.selectedAssetUpper}`;
    },
    // The amount and its value are what the portfolio list shows for this asset: the total, staked and locked funds
    // included, rounded down to 4 decimals with a nonzero amount never shown as 0. They used to show the transferable
    // amount, rounded half up.
    heldFiatBalance() {
      return new FPNumber(this.heldAssetBalance).mul(new FPNumber(this.hasPrice ? Number(this.price?.price) : 0)).toString();
    },
    heldFiatBalanceString() {
      if (!this.hasPrice) return this.$t('portfolioPage.priceUnavailable');
      if (!this.currency) return `${this.accountsStore.fiatSymbol} 0`;

          return `${this.accountsStore.fiatSymbol} ${formatDecimalString(this.heldFiatBalance, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    },
    countAssetsString() {
      if (!this.currency) return `0 ${this.selectedAssetUpper}`;

          const total = formatDecimalString(this.heldAssetBalance, {
            minimumFractionDigits: 4,
            maximumFractionDigits: 4,
            preserveSmallValue: true,
          });

          return `${total} ${this.selectedAssetUpper}`;
    },
    selectedAsset() {
      return this.currency.symbol?.toLowerCase() ?? '';
    },
    selectedAssetUpper() {
      return this.selectedAsset.toUpperCase();
    },
  },
  watch: {
    hasAmount(available: boolean) {
      if (!available) this.showBalanceDetailsPopup = false;
    },
  },
  methods: {
    toggleBalanceDetailsPopup() {
      this.showBalanceDetailsPopup = !this.showBalanceDetailsPopup;
    },
    toggleDetailsPopup() {
      this.showDetailsPopup = !this.showDetailsPopup;
    },
  },
});
</script>

<style lang="scss" scoped>
.asset-info {
  display: flex;
  align-items: center;
  height: 100%;
  gap: 20px;

  .asset__icon {
    background: $secondary-background-color;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 14px;
    margin: 16px;

    .asset-logo {
      border-radius: 50%;
    }
  }

  .asset-info__content {
    display: flex;
    justify-content: space-between;
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;

    &:hover {
      cursor: pointer;
    }

    .asset__price {
      display: flex;
      flex-flow: row nowrap;
      color: $gray-color;
      line-height: 1px;

      .asset__price-item {
        font-size: 0.75rem;
        font-weight: 400;
        border-right: solid 1px transparent;
        padding: 4px;
      }

      .asset__price-details {
        width: 24px;
        height: 24px;
        position: absolute;
        top: 15px;
        right: 10px;
        color: $default-white;
      }

      // The change, when there is one, is set off from the unit price that follows it.
      .asset__price-item-change {
        display: flex;
        flex-flow: row nowrap;
        gap: 4px;
        border-right: solid 1px $gray-color;
      }

      > :first-child {
        line-height: 1px;
        padding-left: 0px;
      }
    }

    .asset__balance {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 1.375em;
      font-style: normal;
      font-weight: 700;

      &--fiat {
        font-size: 1.125em;
      }

      // "Price unavailable" stands where the value would be, quieter than an amount.
      &--unpriced {
        color: $gray-color;
        font-size: 0.875em;
        font-weight: 600;
      }

      &--failed {
        color: $simple-orange-color;
        font-size: 1.125em;
      }
    }

    // An out-of-date amount reads as a warning next to its value.
    .asset__failed {
      color: $simple-orange-color;
      font-size: 0.875em;
      font-weight: 600;
    }

    .asset__locked-content {
      display: flex;
      gap: 6px;
      align-items: center;

      .asset__locked-title {
        color: $default-white;
      }

      .details-icon {
        width: 14px;
        height: 14px;
        min-height: 14px;
        min-width: 14px;
        color: $grayish-white;

        &:hover {
          color: $default-white;
        }
      }
    }
  }
}
</style>
