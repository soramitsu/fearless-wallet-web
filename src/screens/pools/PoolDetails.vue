<template>
  <AboveForm :fullScreen="true" @closeHandler="closeForm">
    <template v-slot:header>
      <PolkaswapSettingsHeader
        :showSettings="showSettings"
        :showPolkaswapIcon="showPolkaswapIcon"
        :showBackIcon="showBackIcon"
        :showCloseIcon="showCloseIcon"
        :showBackMock="step === 1"
        :settingHide="step !== 2"
        :header="header"
        @back="handlerBack"
        @toggleSettingsVisibility="toggleSettingsVisibility"
        @closeForm="closeForm"
      />
    </template>

    <Scroll>
      <div class="pool-details">
        <div>
          <PoolHeader v-if="step === 1 || step === 3 || step === 4" :poolParams="poolParams" :step="step" />

          <PolkaswapSettings
            v-if="showSettings"
            :slippage="slippage"
            :temporarySlippage="temporarySlippage"
            @update:temporarySlippage="updateSlippage"
          />

          <InputsForm
            v-else-if="step === 2"
            :poolParams="poolParams"
            :amount1="amount1"
            :amount2="amount2"
            :currency1="currency1"
            :currency2="currency2"
            :fee="fee"
            :extrinsicType="extrinsicType"
            :withdrawalPercent="withdrawalPercent"
            :isExchangeB="isExchangeB"
            @update:withdrawalPercent="withdrawalPercent = $event"
            @update:amount1="updateAmount1"
            @update:amount2="updateAmount2"
            @update:isExchangeB="updateIsExchangeB"
          />

          <Alert v-if="showLiquidityWarning" message="pools.emptyLiquidityWarning" />

          <PoolDescription
            v-if="!showSettings && (step === 1 || step === 2 || step === 4)"
            :extrinsicType="step === 2 ? extrinsicType : ''"
            :poolParams="poolParams"
            :amount1="amount1"
            :amount2="amount2"
            :slippage="slippage"
            :showAdditionalInfo="step === 2 || step === 4"
            :fee="fee"
            :withdrawalPercent="withdrawalPercent"
            :isExchangeB="isExchangeB"
          />

          <div v-if="step === 3">
            <DirectionContentForm
              :asset1="asset1"
              :asset2="asset2"
              :amount1="amount1"
              :amount2="amount2"
              :value1="amount1Value"
              :value2="amount2Value"
              :icon="extrinsicType === 'removeLiquidity' ? 'unbond' : 'plus-pink'"
            />

            <ContentForm :height="225" :isStaticHeight="true" :bottomRightCorner="true">
              <PoolDescription
                :poolParams="poolParams"
                :amount1="amount1"
                :amount2="amount2"
                :showAdditionalInfo="true"
                :withdrawalPercent="withdrawalPercent"
                :isExchangeB="isExchangeB"
                :slippage="slippage"
                :fee="fee"
                :extrinsicType="extrinsicType"
              />
            </ContentForm>

            <Alert message="assets.slippageWarning" class="warning" />

            <Alert v-if="extrinsicType === 'removeLiquidity'" message="pools.removeWarning" class="warning" />
          </div>

          <div v-else-if="step === 4">
            <InfoRow :text="asset1PooledStr" :value="asset1MyAmount" />

            <InfoRow :text="asset2PooledStr" :value="asset2MyAmount" />
          </div>
        </div>

        <div>
          <PolkaswapAlert v-if="!showSettings" class="warning" />

          <div class="activity-buttons">
            <FButton
              v-if="showSecondBtn"
              :width="showPrimaryBtn ? '260px' : '530px'"
              size="big"
              fontSize="big"
              class="remove-button"
              data-testid="activityBtn"
              :text="btnSecondText"
              type="secondary"
              :border="false"
              @click="secondBtnHandler"
            />

            <FButton
              v-if="showPrimaryBtn"
              :width="widthConfirmBtn"
              size="big"
              fontSize="big"
              data-testid="supplyBtn"
              :text="btnText"
              :disabled="confirmBtnDisabled"
              @click="supply"
            />
          </div>
        </div>
      </div>
    </Scroll>

    <ConfirmationPasswordPopup
      v-if="showConfirmationPasswordPopup && (!recoveryOnly || extrinsicType === 'removeLiquidity')"
      :currency="currency1"
      :amount="amount1"
      :value="amount1Value ?? ''"
      :priceUnavailable="amount1AssetPrice === null || utilityAssetPrice === null"
      :fee="fee"
      :feeValue="feeValue"
      :firstIcon="icon1"
      :secondIcon="icon2"
      :tx="review?.tx ?? tx"
      :extrinsicType="extrinsicType"
      @close="confirmationPasswordPopupClose"
    />
  </AboveForm>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import type { TokenGroup } from '@extension-base/background/types/types';
import PoolDescription from '@/screens/pools/PoolDescription.vue';
import PoolHeader from '@/screens/pools/PoolHeader.vue';
import InputsForm from '@/screens/pools/InputsForm.vue';
import { type RequestPool } from '@/extension/background/extension-base/src/services/pools-service/types';
import { getCostOfAssets } from '@/helpers/transfers';
import { getTransferAssetPrice, getUtilityAsset } from '@/helpers/currencies';
import { formatTransferAmount } from '@/helpers/numbers';
import { FPNumber } from '@/sora/number';
import PolkaswapSettingsHeader from '@/screens/polkaswap/PolkaswapSettingsHeader.vue';
import PolkaswapSettings from '@/screens/polkaswap/PolkaswapSettings.vue';
import PolkaswapAlert from '@/screens/polkaswap/PolkaswapAlert.vue';
import { isSameString } from '@/helpers';
import ConfirmationPasswordPopup from '@/screens/wallet&asset/ConfirmationPasswordPopup.vue';
import { usePoolsStore } from '@/stores/pools';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import { useWalletRecovery } from '@/util/useWalletRecovery';

function positiveAmount(value: string | undefined, precision: number): FPNumber | undefined {
  if (!value || !/^\d*(?:\.\d*)?$/u.test(value) ||
      !Number.isInteger(precision) || precision < 0 || precision > 255) return;
  const amount = new FPNumber(value, precision);
  if (amount.isFinity() && amount.gt(0) && amount.eq(value)) return amount;
}

export default defineComponent({ name: 'PoolDetails',
  setup: () => ({ recoveryOnly: useWalletRecovery() }),
  components: {
    InputsForm,
    PoolHeader,
    PolkaswapAlert,
    PoolDescription,
    PolkaswapSettings,
    PolkaswapSettingsHeader,
    ConfirmationPasswordPopup,
  },
  data() {
    return {
      accountsStore: useAccountsStore(),
      networksStore: useNetworksStore(),
      poolsStore: usePoolsStore(),
      step: 1,
      review: undefined as { tx: RequestPool; key: string } | undefined,
      amount1: '',
      amount2: '',
      extrinsicType: '',
      slippage: 0.5,
      temporarySlippage: 0.5,
      showSettings: false,
      showConfirmationPasswordPopup: false,
      isExchangeB: false,
      withdrawalPercent: undefined as number | undefined,
    };
  },
  computed: {
    showPrimaryBtn() {
      return !this.recoveryOnly || this.showSettings ||
        (this.step !== 1 && this.step !== 4 && this.extrinsicType === 'removeLiquidity');
    },
    fee() {
      if (!this.networksStore.soraFees) return '';

          return this.extrinsicType === 'addLiquidity'
            ? this.networksStore.soraFees?.AddLiquidity
            : this.networksStore.soraFees?.RemoveLiquidity;
    },
    poolParams() {
      const asset1Key = Array.isArray(this.$route.query.asset1Key)
        ? this.$route.query.asset1Key[0]
        : this.$route.query.asset1Key;
      const asset2Key = Array.isArray(this.$route.query.asset2Key)
        ? this.$route.query.asset2Key[0]
        : this.$route.query.asset2Key;

      if (!asset1Key || !asset2Key) return undefined;

      return [...this.poolsStore.poolsItems, ...this.poolsStore.myPoolsItems].find(
            ({ asset1, asset2 }) => asset1.assetKey === asset1Key && asset2.assetKey === asset2Key
          );
    },
    showLiquidityWarning() {
      return this.step === 2 && this.poolParams?.asset1.reserve === '0' && this.poolParams?.asset2.reserve === '0';
    },
    asset1() {
      return this.poolParams?.asset1.name ?? '';
    },
    asset2() {
      return this.poolParams?.asset2.name ?? '';
    },
    showPolkaswapIcon() {
      return this.step === 2 && !this.showSettings;
    },
    network() {
      return this.poolParams?.network ?? '';
    },
    asset1MyAmount() {
      const asset = this.poolParams?.asset1;
      return formatTransferAmount(asset?.pooledBalance ?? asset?.tokenBalance ?? '0', this.$i18n?.locale);
    },
    asset2MyAmount() {
      const asset = this.poolParams?.asset2;
      return formatTransferAmount(asset?.pooledBalance ?? asset?.tokenBalance ?? '0', this.$i18n?.locale);
    },
    asset1PooledStr() {
      return this.$t('pools.yourPooled', { asset: this.asset1.toUpperCase() });
    },
    asset2PooledStr() {
      return this.$t('pools.yourPooled', { asset: this.asset2.toUpperCase() });
    },
    utilityCurrency() {
      return getUtilityAsset(this.accountsStore.balances, this.network);
    },
    poolNetwork() {
      return this.network ? this.networksStore.getNetwork(this.network) : undefined;
    },
    tokenPrices(): Record<string, number> {
      return this.networksStore.assetsPrice?.tokenPriceMap ?? {};
    },
    // The fee is paid in the network's utility asset, priced by its own decision, or `null`.
    utilityAssetPrice(): number | null {
      return getTransferAssetPrice(this.utilityCurrency, this.poolNetwork, this.tokenPrices, ({ isUtility }) =>
        Boolean(isUtility)
      );
    },
    // '' without a trusted price for the fee asset.
    feeValue() {
      if (this.utilityAssetPrice === null) return '';

      return getCostOfAssets(this.fee, this.utilityAssetPrice).toString();
    },
    currency1() {
      return this.accountsStore.balances.find(({ groupId }) => isSameString(groupId, this.poolParams?.asset1.id));
    },
    currency2() {
      return this.accountsStore.balances.find(({ groupId }) => isSameString(groupId, this.poolParams?.asset2.id));
    },
    // The portfolio's trusted price of each pool asset on the pool's network (getTransferAssetPrice), or `null`. A
    // token group's price id is never lent to an asset the portfolio does not trust.
    amount1AssetPrice(): number | null {
      return getTransferAssetPrice(this.currency1, this.poolNetwork, this.tokenPrices);
    },
    amount2AssetPrice(): number | null {
      return getTransferAssetPrice(this.currency2, this.poolNetwork, this.tokenPrices);
    },
    // The fiat value of each amount, or `null` without a trusted price: the review then says "Price unavailable".
    amount1Value(): string | null {
      if (this.amount1AssetPrice === null) return null;

      return getCostOfAssets(this.amount1, this.amount1AssetPrice).toString();
    },
    amount2Value(): string | null {
      if (this.amount2AssetPrice === null) return null;

      return getCostOfAssets(this.amount2, this.amount2AssetPrice).toString();
    },
    selectionKey(): string {
      const pool = this.poolParams;
      return JSON.stringify([this.accountsStore.selectedWallet?.address, this.network,
        pool?.asset1.assetKey, pool?.asset2.assetKey, pool?.asset1.id, pool?.asset2.id]);
    },
    reviewKey(): string {
      return JSON.stringify([this.selectionKey, this.extrinsicType, this.amount1, this.amount2, this.fee,
        this.slippage, this.isExchangeB, this.withdrawalPercent, this.tx.assetId1, this.tx.assetId2]);
    },
    canReview(): boolean {
      const pool = this.poolParams;
      if (!pool || pool.loading || !this.accountsStore.selectedWallet?.address ||
          !Number.isFinite(this.slippage) || this.slippage < 0 || this.slippage >= 100) return false;
      if (this.extrinsicType === 'removeLiquidity') {
        if (!pool.isMyPool || !pool.position) return false;
      } else if (this.extrinsicType !== 'addLiquidity' || this.recoveryOnly) return false;

      const xor = this.utilityCurrency?.balances?.find(item => item.isUtility && isSameString(item.name, this.network));
      if (!xor) return false;
      const fee = positiveAmount(this.fee, xor.precision);
      if (!fee || !new FPNumber(xor.transferable, xor.precision).gte(fee)) return false;

      return this.canSpend(this.currency1, this.amount1, pool.asset1.tokenBalance, fee) &&
        this.canSpend(this.currency2, this.amount2, pool.asset2.tokenBalance, fee);
    },
    confirmBtnDisabled(): boolean {
      if (this.showSettings) return false;
      if (this.step === 1 || this.step === 4) return !this.poolParams || !!this.poolParams.loading;
      return !this.canReview || (this.step === 3 && this.review?.key !== this.reviewKey);
    },
    btnSecondText() {
      if (this.showSettings) return 'assets.resetToDefault';

          return 'pools.remove';
    },
    btnText() {
      if (this.showSettings) return 'common.save';

          if (this.step === 1) return 'pools.supply';

          if (this.step === 2) return 'assets.preview';

          if (this.step === 3) return 'common.confirm';

          return 'pools.supply';
    },
    widthConfirmBtn() {
      return this.showSecondBtn ? '260px' : '530px';
    },
    showCloseIcon() {
      if (this.showSettings) return true;

          return this.step !== 2;
    },
    showBackIcon() {
      if (this.showSettings) return false;

          if (this.step === 4) return false;

          return this.step !== 1;
    },
    showSecondBtn() {
      if (this.showSettings) return true;

          return this.poolParams?.isMyPool && this.step === 4;
    },
    icon1() {
      return this.poolParams?.asset1.icon;
    },
    icon2() {
      return this.poolParams?.asset2.icon;
    },
    header() {
      if (this.showSettings) return this.$t('assets.poolSettings');

          if (this.step === 1 || this.step === 4) return this.$t('pools.poolDetails');

          if (this.step === 2) {
            if (this.extrinsicType === 'addLiquidity') return this.$t('pools.supplyLiquidity');

            return this.$t('pools.removeLiquidity');
          }

          if (this.step === 3) return this.$t(this.extrinsicType === 'removeLiquidity' ? 'pools.removeLiquidity' : 'pools.confirmSupply');

          return '';
    },
    tx(): RequestPool {
      return {
            walletAddress: this.accountsStore.selectedWallet?.address,
            position: this.extrinsicType === 'removeLiquidity' && this.poolParams?.position
              ? { ...this.poolParams.position } : undefined,
            amount1: this.amount1,
            amount2: this.amount2,
            assetId1: this.poolParams?.asset1.registryId ?? this.poolParams?.asset1.id,
            assetId2: this.poolParams?.asset2.registryId ?? this.poolParams?.asset2.id,
            networkName: this.network,
            slippage: this.slippage,
            isExchangeB: this.isExchangeB,
            withdrawalPercent: this.withdrawalPercent,
            expectedFee: this.fee,
          } as RequestPool;
    },
  },
  watch: {
    selectionKey() {
      this.resetSelection();
    },
    recoveryOnly(restricted) {
      if (restricted && this.extrinsicType !== 'removeLiquidity') this.resetSelection();
    },
    reviewKey() {
      if (this.step === 3 && this.review && this.review.key !== this.reviewKey) {
        this.showConfirmationPasswordPopup = false;
        this.review = undefined;
        this.step = 2;
      }
    },
  },
  async created() {
    if (this.poolsStore.poolsItems.length === 0 && this.poolsStore.myPoolsItems.length === 0)
          await this.poolsStore.getPoolsParams();

        if (this.poolParams?.isMyPool) this.step = 4;
  },
  methods: {
    canSpend(group: TokenGroup | undefined, value: string, pooled: string, fee: FPNumber): boolean {
      const balance = group?.balances.find(item => isSameString(item.name, this.network));
      if (!balance) return false;
      const amount = positiveAmount(value, balance.precision);
      if (!amount) return false;
      const removing = this.extrinsicType === 'removeLiquidity';
      const available = new FPNumber(removing ? pooled : balance.transferable, balance.precision);
      const required = !removing && balance.isUtility ? amount.add(fee) : amount;
      return available.isFinity() && available.gte(required);
    },
    resetSelection() {
      this.showConfirmationPasswordPopup = false;
      this.showSettings = false;
      this.step = this.poolParams?.isMyPool ? 4 : 1;
      this.amount1 = '';
      this.amount2 = '';
      this.isExchangeB = false;
      this.withdrawalPercent = undefined;
      this.extrinsicType = '';
      this.review = undefined;
    },
    toggleSettingsVisibility() {
      if (this.step !== 2) this.closeForm();
          else if (this.step === 2) {
            this.showSettings = !this.showSettings;
            this.temporarySlippage = this.slippage;
          }
    },
    handlerBack() {
      if (this.showSettings || this.step === 1) return;

      if (this.step === 2) this.resetSelection();
      else {
        this.review = undefined;
        this.step -= 1;
      }
    },
    closeForm() {
      if (this.showSettings) {
            this.toggleSettingsVisibility();

            return;
          }

          this.$router.back();
    },
    secondBtnHandler() {
      if (this.showSettings) {
            this.temporarySlippage = 0.5;
            this.supply();

            return;
          }

          this.step = 2;
          this.extrinsicType = 'removeLiquidity';
    },
    updateIsExchangeB(value: boolean) {
      this.isExchangeB = value;
    },
    updateAmount1(value: string) {
      this.amount1 = value;
    },
    updateAmount2(value: string) {
      this.amount2 = value;
    },
    supply() {
      if (this.confirmBtnDisabled || (this.recoveryOnly && !this.showPrimaryBtn)) return;
      if (this.showSettings) {
            this.slippage = this.temporarySlippage;
            this.showSettings = false;

            return;
          }

          if (this.step === 1 || this.step === 4) {
            this.step = 2;
            this.extrinsicType = 'addLiquidity';

            return;
          }

      if (this.step === 3) {
        this.showConfirmationPasswordPopup = true;
      } else {
        // Fields accept intermediate text such as .5 and 01. Sign only canonical decimals.
        this.amount1 = new FPNumber(this.amount1, 255).toString();
        this.amount2 = new FPNumber(this.amount2, 255).toString();
        this.review = { tx: this.tx, key: this.reviewKey };
        this.step = 3;
      }
    },
    confirmationPasswordPopupClose(closeForm: boolean) {
      this.showConfirmationPasswordPopup = false;

          if (closeForm) this.closeForm();
    },
    updateSlippage(value: number) {
      this.temporarySlippage = value;
    },
  },
});
</script>

<style lang="scss" scoped>
.pool-details {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  height: 100%;

  .activity-buttons {
    display: flex;
    margin: 15px 0 1px;
  }

  .remove-button {
    margin-right: 10px;
  }

  .warning {
    margin-top: 10px;
  }
}
</style>
