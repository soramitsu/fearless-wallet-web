<template>
  <div>
    <SelectInput
      text="assets.sendButtonText"
      :totalAmount="transferableAmount1"
      :value="value1"
      :priceUnavailable="assetPrice1 === null"
      :asset="asset1"
      :assetId="assetId1"
      :amount="syncedAmount1"
      :isRotate="false"
      :showIcon="false"
      :showOriginValue="syncedIsExchangeB"
      @update:amount="updateAmount1"
      @setMax="setMax(false)"
    />

    <SelectInput
      class="input-to"
      text="assets.receiveButtonText"
      :totalAmount="transferableAmount2"
      :value="value2"
      :priceUnavailable="assetPrice2 === null"
      :asset="asset2"
      :assetId="assetId2"
      :amount="syncedAmount2"
      :isRotate="false"
      :showIcon="false"
      :showOriginValue="!syncedIsExchangeB"
      @update:amount="updateAmount2"
      @setMax="setMax(true)"
    />

    <div class="plus-icon">
      <Icon icon="plus-pink" class="img" :hover="false" />
    </div>

    <template v-if="isRemoveLiquidity">
      <div class="slider-info">
        <div class="slider-value" data-testid="sliderValue">{{ percent }}%</div>

        <EllipseButton text="common.max" :disabled="percentIsMax" @click="updatePercent()" />
      </div>

      <Slider :value="percent" class="percent-slider" @updateValue="updatePercent" />
    </template>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import type { TokenGroup } from '@extension-base/background/types/types';
import { FPNumber } from '@/sora/number';
import { poolMarkerForPercent, poolWithdrawal } from '@/sora/pools';
import { isAmountInputText } from '@/helpers/amountInput';
import { withTimeout } from '@/util/endpointFailover';
import { calcTransferableSendMinusFee, getTransferAssetPrice } from '@/helpers/currencies';

import { getCostOfAssets } from '@/helpers/transfers';
import { getAmountPoolValue } from '@/extension/messaging';
import { useNetworksStore } from '@/stores/networks';

function tokenPrecision(currency: Partial<TokenGroup> | undefined, network: string): number {
  return currency?.balances?.find(({ name }) => name.toLowerCase() === network.toLowerCase())?.precision ?? 18;
}

export default defineComponent({ name: 'InputsForm',
  props: {
    poolParams: { type: Object },
    currency1: { type: Object },
    currency2: { type: Object },
    fee: { type: String },
    extrinsicType: String,
    amount1: { type: String },
    amount2: { type: String },
    isExchangeB: { type: Boolean },
    withdrawalPercent: Number,
  },
  data() {
    return {
      networksStore: useNetworksStore(),
      percent: this.withdrawalPercent ?? 0,
      quoteRequest: 0,
      disposed: false,
      isPercentChanging: this.withdrawalPercent !== undefined,
    };
  },
  computed: {
    isRemoveLiquidity() {
      return this.extrinsicType === 'removeLiquidity';
    },
    isAddLiquidity() {
      return this.extrinsicType === 'addLiquidity';
    },
    transferableAmount1() {
      return this.isRemoveLiquidity ? this.poolParams.asset1.tokenBalance : this.poolParams.asset1.transferableAmount;
    },
    transferableAmount2() {
      return this.isRemoveLiquidity ? this.poolParams.asset2.tokenBalance : this.poolParams.asset2.transferableAmount;
    },
    assetId1() {
      return this.poolParams.asset1.id;
    },
    assetId2() {
      return this.poolParams.asset2.id;
    },
    asset1() {
      return this.poolParams.asset1.name;
    },
    asset2() {
      return this.poolParams.asset2.name;
    },
    poolNetwork() {
      return this.networksStore.getNetwork(this.poolParams.network);
    },
    // The portfolio's trusted price of each pool asset on the pool's network (getTransferAssetPrice), or `null`: the
    // input then says "Price unavailable". A token group's price id is never lent to an asset the portfolio does not trust.
    assetPrice1(): number | null {
      return getTransferAssetPrice(this.currency1, this.poolNetwork, this.networksStore.assetsPrice?.tokenPriceMap ?? {});
    },
    assetPrice2(): number | null {
      return getTransferAssetPrice(this.currency2, this.poolNetwork, this.networksStore.assetsPrice?.tokenPriceMap ?? {});
    },
    value1() {
      if (this.assetPrice1 === null) return '';

      return getCostOfAssets(+(this.syncedAmount1 ?? 0), this.assetPrice1);
    },
    value2() {
      if (this.assetPrice2 === null) return '';

      return getCostOfAssets(+(this.syncedAmount2 ?? 0), this.assetPrice2);
    },
    percentIsMax() {
      return this.percent === 100;
    },
    precision1(): number {
      return tokenPrecision(this.currency1, this.poolParams.network);
    },
    precision2(): number {
      return tokenPrecision(this.currency2, this.poolParams.network);
    },
    // Only the edited side is an input. Clearing or filling the other field must not restart a quote.
    quoteKey(): string {
      const { network, asset1, asset2 } = this.poolParams;
      return JSON.stringify([
        network, asset1.assetKey, asset2.assetKey, asset1.id, asset2.id, this.extrinsicType,
        asset1.reserve, asset2.reserve, this.precision1, this.precision2,
        ...(this.isRemoveLiquidity ? [asset1.tokenBalance, asset2.tokenBalance, this.poolParams.position] : []),
        this.syncedIsExchangeB, this.isPercentChanging,
        this.isPercentChanging ? null : this.syncedIsExchangeB ? this.syncedAmount2 : this.syncedAmount1,
      ]);
    },
    syncedAmount1: {
      get() {
        return this.amount1;
      },
      set(value) {
        this.$emit('update:amount1', value);
      },
    },
    syncedAmount2: {
      get() {
        return this.amount2;
      },
      set(value) {
        this.$emit('update:amount2', value);
      },
    },
    syncedIsExchangeB: {
      get() {
        return this.isExchangeB;
      },
      set(value) {
        this.$emit('update:isExchangeB', value);
      },
    },
  },
  watch: {
    quoteKey: 'refreshAmounts',
  },
  beforeUnmount() { this.disposed = true; this.quoteRequest += 1; },
  methods: {
    setMaxLiquidity() {
      const position = this.poolParams.position;
      // Derive both outputs from one burn. Scaling rounded token balances independently loses LP units.
      const marker = position ? poolMarkerForPercent(position.available, this.percent) : undefined;
      const output = (reserve: string, fallback: string, precision: number) => {
        if (marker !== undefined && position.supply !== '0') {
          return FPNumber.fromCodecValue(poolWithdrawal(marker, reserve, position.supply), precision).toString();
        }
        return new FPNumber(fallback, precision).mul(new FPNumber(this.percent).div(100)).toString();
      };
      const first = output(position?.reserveA, this.transferableAmount1, this.precision1);
      const second = output(position?.reserveB, this.transferableAmount2, this.precision2);
      if (first !== this.syncedAmount1) this.syncedAmount1 = first;
      if (second !== this.syncedAmount2) this.syncedAmount2 = second;
    },
    async refreshAmounts() {
      const request = ++this.quoteRequest;
      if (this.isRemoveLiquidity && this.isPercentChanging) {
        this.setMaxLiquidity();
        return;
      }

      const isExchangeB = this.syncedIsExchangeB;
      const updateOther = (value: string) => {
        if (isExchangeB) this.syncedAmount1 = value;
        else this.syncedAmount2 = value;
      };
      const inputScale = isExchangeB ? this.precision2 : this.precision1;
      const outputScale = isExchangeB ? this.precision1 : this.precision2;
      const text = (isExchangeB ? this.syncedAmount2 : this.syncedAmount1) || '0';
      const amount = new FPNumber(text, inputScale);
      const valid = amount.isFinity() && amount.isGteZero() && isAmountInputText(text) && amount.eq(text);

      if (this.isAddLiquidity) {
        const { asset1, asset2 } = this.poolParams;
        const reserve = new FPNumber(isExchangeB ? asset2.reserve : asset1.reserve, inputScale);
        const other = new FPNumber(isExchangeB ? asset1.reserve : asset2.reserve, outputScale);
        // Both amounts are independent while creating a new pool.
        if (reserve.isZero() && other.isZero()) return;
        if (!valid || !reserve.isFinity() || !other.isFinity() || !reserve.gt(0) || !other.gt(0)) {
          updateOther('');
          return;
        }
        // Keep the full product until the division, then floor once to an output token unit.
        const units = amount.toCodecBigInt() * other.toCodecBigInt() / reserve.toCodecBigInt();
        updateOther(FPNumber.fromCodecValue(units, outputScale).toString());
        return;
      }

      this.percent = 0;
      const balance = new FPNumber(isExchangeB ? this.transferableAmount2 : this.transferableAmount1, inputScale);
      if (!valid || !amount.gt(0) || !balance.isFinity() || amount.gt(balance)) {
        updateOther(valid && amount.isZero() ? '0' : '');
        return;
      }

      const key = this.quoteKey;
      updateOther('');
      try {
        const value = await withTimeout(getAmountPoolValue({
          amount1: isExchangeB ? '' : text,
          amount2: isExchangeB ? text : '',
          assetId1: this.poolParams.asset1.registryId ?? this.assetId1,
          assetId2: this.poolParams.asset2.registryId ?? this.assetId2,
          networkName: this.poolParams.network,
          isExchangeB,
        }), 30_000, () => new Error('Pool quote timed out'));
        if (this.disposed || request !== this.quoteRequest || key !== this.quoteKey) return;
        if (typeof value !== 'string' || !isAmountInputText(value)) return;
        const quoted = new FPNumber(value, outputScale);
        if (!quoted.isFinity() || !quoted.isGteZero() || !quoted.eq(value)) return;
        updateOther(quoted.toString());
        // A partial position must leave Max available even at 99.99%.
        const percent = new FPNumber(amount).div(balance).mul(FPNumber.HUNDRED).toNumber();
        this.percent = amount.eq(balance) ? 100 : Math.min(Math.round(percent), 99);
      } catch {
        // The derived amount was cleared synchronously. A failed or stale quote must never restore it.
      }
    },
    updateAmount1(value: string) {
      this.updateAmount(value, false);
    },
    updateAmount2(value: string) {
      this.updateAmount(value, true);
    },
    updateAmount(value: string, isExchangeB: boolean) {
      if (!this.isPercentChanging && this.syncedIsExchangeB === isExchangeB &&
          value === (isExchangeB ? this.syncedAmount2 : this.syncedAmount1)) return;
      this.quoteRequest += 1;
      const balance = isExchangeB ? this.transferableAmount2 : this.transferableAmount1;
      if (this.isRemoveLiquidity && new FPNumber(balance).gt(0) && new FPNumber(value).gte(balance)) {
        this.updatePercent();
        return;
      }
      if (isExchangeB) this.syncedAmount2 = value;
      else this.syncedAmount1 = value;
      this.syncedIsExchangeB = isExchangeB;
      this.isPercentChanging = false;
      this.$emit('update:withdrawalPercent', undefined);
    },
    setMax(isExchangeB: boolean) {
      if (this.isRemoveLiquidity) {
        this.updatePercent();
        return;
      }
      const currency = isExchangeB ? this.currency2 : this.currency1;
      this.updateAmount(calcTransferableSendMinusFee(currency, this.poolParams.network, this.fee), isExchangeB);
    },
    updatePercent(percent = 100) {
      this.quoteRequest += 1;
      this.percent = Number.isFinite(percent) ? Math.max(0, Math.min(percent, 100)) : 0;
      this.isPercentChanging = true;
      this.$emit('update:withdrawalPercent', this.percent);
      this.syncedIsExchangeB = false;
      this.setMaxLiquidity();
    },
  },
});
</script>

<style lang="scss" scoped>
.input-to {
  margin: 7px 0 14px;
}

.plus-icon {
  border-radius: 50%;
  background-color: rgb(29, 29, 29);
  width: 46px;
  height: 46px;
  display: flex;
  justify-content: center;
  align-items: center;
  margin: -46px auto 0;
  border: $secondary-border;
  opacity: 1;
  position: relative;
  top: -92px;
  cursor: pointer;

  .img {
    height: 20px;
    width: 20px;
  }
}

.slider-info {
  display: flex;
  justify-content: space-between;
  padding: 0 5px;

  .slider-value {
    font-size: 1.5em;
    font-weight: 700;
    text-align: left;
    color: $pink-color;
  }
}

.percent-slider {
  width: 503px;
  margin: auto;
}
</style>
