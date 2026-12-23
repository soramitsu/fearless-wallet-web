<template>
  <div>
    <InfoRow v-if="showAdditionalInfo && marketType" text="assets.market" :value="marketType" />

    <InfoRow v-if="showAdditionalInfo && isActivityForm" text="assets.slippage" :value="`${slippage}%`" />

    <InfoRow text="pools.rewardsPayout" :value="rewardAsset" iconValue="polkaswap" />

    <InfoRow v-if="showAdditionalInfo" text="pools.yourPoolShare" :value="yourShare" />

    <template v-if="showAdditionalInfo && isActivityForm">
      <Tooltip text="assets.networkFeeSora" target=".network-fee" placement="right" />

      <InfoRow
        text="assets.networkFee"
        :value="fee ? `${fee} ${soraMainAsset}` : undefined"
        :price="feePrice"
        icon="info"
        :iconClasses="['network-fee']"
      />
    </template>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import { getShareOfPool } from '@/extension/messaging';
import { getTransferAssetPrice, getUtilityAsset } from '@/helpers/currencies';
import { getCostOfAssets } from '@/helpers/transfers';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';

export default defineComponent({ name: 'PoolDescription' ,
  props: {
    poolParams: { type: Object },
    showAdditionalInfo: Boolean,
    slippage: Number,
    isExchangeB: Boolean,
    withdrawalPercent: Number,
    marketType: String,
    amount1: String,
    amount2: String,
    fee: String,
    extrinsicType: String,
  },
  data() {
    return {
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
      estimatedYourShare: '',
      shareRequest: 0,
    };
  },
  computed: {
    soraMainAsset() {
      return this.currencyXOR?.symbol ?? 'XOR';
    },
    currencyXOR() {
      return getUtilityAsset(this.accountsStore.balances, this.poolParams?.network ?? '');
    },
    // The fee is paid in XOR, priced by the portfolio's trusted decision for it on the pool's network, or "Price
    // unavailable".
    feePrice() {
      const price = getTransferAssetPrice(
        this.currencyXOR,
        this.poolParams?.network ? this.networksStore.getNetwork(this.poolParams.network) : undefined,
        this.networksStore.assetsPrice?.tokenPriceMap ?? {},
        item => !!item.isUtility
      );

      if (price === null) return this.$t('portfolioPage.priceUnavailable');

      return `${this.accountsStore.fiatSymbol} ${this.$n(getCostOfAssets(this.fee ?? 0, price) as number, 'price')}`;
    },
    rewardAsset() {
      return this.poolParams?.rewardAsset;
    },
    yourShare() {
      const share = this.isActivityForm ? this.estimatedYourShare : this.poolParams?.yourShare;
      return share && Number.isFinite(+share) ? `${this.$n(+share, 'decimalPrecise')}%` : '—';
    },
    isActivityForm() {
      return this.extrinsicType === 'addLiquidity' || this.extrinsicType === 'removeLiquidity';
    },
    shareKey(): string {
      const pool = this.poolParams;
      return JSON.stringify([this.accountsStore.selectedWallet?.address, pool?.network, pool?.asset1.id, pool?.asset2.id,
        pool?.asset1.reserve, pool?.asset2.reserve, pool?.position, this.amount1, this.amount2, this.extrinsicType, this.isExchangeB, this.withdrawalPercent]);
    },
  },
  watch: {
    shareKey: { handler: 'calculateShare', immediate: true },
  },
  beforeUnmount() {
    this.shareRequest++;
  },
  methods: {
    async calculateShare() {
      const request = ++this.shareRequest;
      const pool = this.poolParams;
      this.estimatedYourShare = '';
      if (!pool || !this.isActivityForm || !this.amount1 || !this.amount2 ||
          !(+this.amount1 > 0) || !(+this.amount2 > 0)) return;

      try {
        const share = await getShareOfPool({
          amount1: this.amount1,
          amount2: this.amount2,
          assetId1: pool.asset1.registryId ?? pool.asset1.id,
          assetId2: pool.asset2.registryId ?? pool.asset2.id,
          networkName: pool.network,
          type: this.extrinsicType === 'removeLiquidity' ? 'removeLiquidity' : 'addLiquidity',
          isExchangeB: this.isExchangeB,
          withdrawalPercent: this.withdrawalPercent,
        });
        if (request === this.shareRequest) this.estimatedYourShare = share;
      } catch {
        // An unavailable estimate must not be presented as zero or full ownership.
      }
    },
  },
});
</script>
