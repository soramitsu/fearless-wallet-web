<template>
  <div class="validator">
    <div class="left-part">
      <Identicon :address="validator.address" data-testid="address" class="ident" />

      <div data-testid="validatorName">{{ validator.name }}</div>
    </div>

    <div class="right-part">
      <div data-testid="rewards">{{ rewards }} {{ rewardedAsset }}</div>

      <div class="price" data-testid="fiatPrice">{{ price }}</div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import { formatTransferAmount } from '@/helpers/numbers';
import { useAccountsStore } from '@/stores/accounts';

export default defineComponent({ name: 'ValidatorItem' ,
  props: {
    validator: { type: Object },
    rewardedCurrency: { type: Object },
    rewardPrice: Number,
  },
  data() {
    return {
      accountsStore: useAccountsStore(),
    };
  },
  computed: {
    rewards() {
      return formatTransferAmount(this.validator.rewards, this.$i18n?.locale);
    },
    rewardedAsset() {
      return this.rewardedCurrency.symbol.toUpperCase();
    },
    price() {
      if (this.rewardPrice == null) return '—';
      return this.accountsStore.fiatSymbol + this.$n(+this.validator.rewards * this.rewardPrice, 'price');
    },
  },
});
</script>

<style lang="scss" scoped>
.validator {
  padding: 10px 0;
  border-bottom: $default-border;
  display: flex;
  justify-content: space-between;
  color: $default-white;
  width: 100%;

  &:last-child {
    border: none;
  }

  .left-part {
    display: flex;
    align-items: center;
    min-width: 0;
    overflow-wrap: anywhere;

    .ident {
      margin: 0 10px;
    }

    .validator-checkbox {
      height: 36px;
    }
  }

  .right-part {
    display: flex;
    align-items: flex-end;
    min-width: 0;
    overflow-wrap: anywhere;
    text-transform: uppercase;
    flex-direction: column;

    .price {
      color: $gray-color;
      margin-top: 3px;
      font-size: 0.75rem;
    }
  }
}
</style>
