<template>
  <Popup headerText="assets.lockedDetails" :showBorder="true" @handlerClose="$emit('closePopup')" sizeWidth="big">
    <div class="content">
      <div v-for="{ name, value, fiat } in detailsBalance" :key="name" class="balance-row" data-testid="balanceRow">
        <div class="label" data-testid="labelBalanceDetails">{{ $t(`assets.${name}`) }}</div>

        <div class="count">
          <div class="value" data-testid="valueBalanceDetails">
            {{ $n(value, 'decimalPrecise') }} {{ assetNameUpper }}
          </div>

          <div v-if="getFiatValueVisible(fiat)" class="fiat-value" data-testid="fiatValue">
            {{ prepFiatValue(fiat) }}
          </div>
        </div>
      </div>
    </div>
  </Popup>
</template>

<script lang="ts">
import { defineComponent } from 'vue';
import { getAssetBalanceTotals, getAssetPageBalances } from '@/helpers/currencies';
import { useAccountsStore } from '@/stores/accounts';

export default defineComponent({
  name: 'LockedDetailsPopup',
  props: {
    network: String,
    currency: Object,
    /** The price the portfolio trusts for the asset (AssetInfo), or `null`: then no line shows a fiat value. */
    assetPrice: Object,
  },
  data() {
    return {
      accountsStore: useAccountsStore(),
    };
  },
  computed: {
    assetNameUpper() {
      return this.currency.symbol.toUpperCase();
    },
    detailsBalance() {
      const { counted } = getAssetPageBalances(this.currency, this.network);
      const totals = getAssetBalanceTotals(counted);
      const price = Number(this.assetPrice?.price ?? 0) || 0;

      return Object.entries(totals).map(([name, amount]) => {
        const value = Number(amount);
        return { name, value, fiat: value * price };
      });
    },
  },
  methods: {
    prepFiatValue(fiat: number) {
      return `${this.accountsStore.fiatSymbol}${this.$n(fiat, 'price')} `;
    },
    getFiatValueVisible(value: number) {
      return value.toString() !== '0';
    },
  },
});
</script>

<style lang="scss" scoped>
.content {
  .balance-row {
    display: flex;
    justify-content: space-between;
    padding: 8px 0;
    border-bottom: $default-border;
    margin: 0 16px;
    color: $default-white;
    min-height: 57px;

    &:last-child {
      border-bottom: none;
    }

    .label {
      text-transform: capitalize;
      margin: auto 0;
    }

    .count {
      display: flex;
      flex-direction: column;
      justify-content: center;
      text-align: right;
      max-width: 250px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;

      .value {
        font-weight: 600;
        line-height: 20px;
      }

      .fiat-value {
        font-size: 0.75rem;
        line-height: 20px;
        color: $grayish-white;
      }
    }
  }
}
</style>
