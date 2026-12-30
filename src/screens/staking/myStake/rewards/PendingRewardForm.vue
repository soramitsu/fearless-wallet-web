<template>
  <AboveForm
    :fullScreen="true"
    :showBackIcon="showBackIcon"
    :header="header"
    @handlerBack="handlerBack"
    @closeHandler="closeForm"
  >
    <div class="pending-rewards">
      <div>
        <ContentForm v-if="step === 1" :height="380" :isStaticHeight="true" :bottomRightCorner="true">
          <Loader v-if="showLoader" />

          <div v-show="!showLoader" class="form-layout">
            <Scroll>
              <p v-if="recoveryOnly" class="descriptions" :lang="$i18n.locale === 'ru-RU' ? 'ru' : 'en'" role="note">{{ recoveryRewardsDescription }}</p>
              <div v-if="loadError" class="descriptions" role="alert">
                {{ loadError }}
                <button v-if="!noDestination" type="button" data-testid="retryRewards" @click="loadRewards">{{ $t('ux.retry') }}</button>
              </div>
              <p v-else-if="!showLoader && !myRewards.length" role="status" data-testid="noRewards">{{ $t('stakingRewards.empty') }}</p>
              <div class="descriptions" data-testid="validatorsPayoutRewards">
                {{ $t('staking.validatorsPayoutRewards') }}
              </div>

              <fieldset v-if="rewards.individual" class="claim-pages">
                <legend>{{ $t('stakingRewards.singleClaim') }}</legend>
                <label v-for="(claim, index) in rewards.individual" :key="index">
                  <input
                    type="radio"
                    name="reward-page"
                    :data-testid="`claimPage-${index}`"
                    :checked="selectedPage === index"
                    @change="selectPage(index)"
                  />
                  <span>
                    {{ pageLabel(claim.payouts[0]) }}
                    <ValidatorItem
                      :validator="namedReward(claim.validators[0])"
                      :rewardedCurrency="rewardedCurrency"
                      :rewardPrice="rewardedAssetPrice"
                    />
                  </span>
                </label>
              </fieldset>
              <template v-else>
                <ValidatorItem
                  v-for="validator in myRewards"
                  :key="validator.address"
                  :validator="validator"
                  :rewardedCurrency="rewardedCurrency"
                  :rewardPrice="rewardedAssetPrice"
                />
              </template>
            </Scroll>
          </div>
        </ContentForm>

        <div v-else-if="step === 2">
          <p v-if="recoveryOnly" class="descriptions" :lang="$i18n.locale === 'ru-RU' ? 'ru' : 'en'" role="note">{{ recoveryRewardsDescription }}</p>
          <p v-if="rewards.individual" class="descriptions" data-testid="reviewedPage">
            {{ pageLabel(claim.payouts[0]) }} · {{ $t('stakingRewards.validator') }}<br />
            {{ claim.validators[0].address }}
          </p>
          <FInput
            :value="selectedAccountName"
            placeholder="accounts.account"
            data-testid="account"
            size="big"
            :readonly="true"
          />

          <SelectInput
            class="amount-input"
            text="assets.amount"
            :value="summaryRewardsValue"
            :priceUnavailable="rewardedAssetPrice == null"
            :asset="rewardedAssetName"
            :assetId="rewardedAssetId"
            :amount="summaryRewards"
            :showBalance="false"
            :readonly="true"
          />

          <div class="destination" data-testid="setPayee">
            <div class="destination-label">
              {{ $t('staking.setPayee') }}
              <strong v-if="payeeName && payeeName !== payeeAddress"> · {{ payeeName }}</strong>
            </div>
            <div data-testid="rewardDestination">{{ payeeAddress }}</div>
          </div>
        </div>

        <InfoRow
          v-if="fee"
          text="assets.networkFee"
          :value="`${fee} ${stakingAssetName}`"
          :price="feeValueString"
          borderType="default"
          icon="info"
          :iconClasses="['network-fee']"
        />

        <Tooltip v-if="fee" text="staking.stakingFee" target=".network-fee" placement="right" />
      </div>

      <FButton
        width="100%"
        size="big"
        fontSize="big"
        data-testid="confirmBtn"
        :disabled="disabledBtn"
        :text="btnText"
        @click="confirm"
      />
    </div>

    <WarningPopup
      v-if="showWarningPopup"
      :handlerAccept="handlerAccept"
      :handlerClose="closeWarningPopup"
      :message="warningMessage"
      :acceptDisabled="disabledBtn"
    />

    <ConfirmationPasswordPopup
      v-if="approvedClaim"
      v-bind="approvedClaim"
      @close="confirmationPasswordPopupClose"
    />
  </AboveForm>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import type { PayoutRewards, RewardClaim, RewardsResponse, ValidatorReward } from '@extension-base/services/staking-service/types';
import { FPNumber } from '@/sora/number';
import ConfirmationPasswordPopup from '@/screens/wallet&asset/ConfirmationPasswordPopup.vue';
import { cut } from '@/helpers';
import ValidatorItem from '@/screens/staking/myStake/rewards/ValidatorItem.vue';
import WarningPopup from '@/screens/staking/myStake/rewards/WarningPopup.vue';
import { getPayoutsFee, getRewards } from '@/extension/messaging';
import { canPayStakingFee, type StakingConfirmation } from '@/helpers/staking';
import { STAKING_CLAIM_ADVICE } from '@/consts/stakingRewards';
import { useStakingStore } from '@/stores/staking';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import { useWalletRecovery } from '@/util/useWalletRecovery';
import { legacyWalletUpgradeMessages } from '@/locales/legacyWalletUpgrade';

const emptyRewards = (): RewardsResponse => ({ validators: [], payouts: [], sum: '0' });

export default defineComponent({ name: 'PendingRewardForm',
  setup: () => ({ recoveryOnly: useWalletRecovery() }),
  components: {
    WarningPopup,
    ValidatorItem,
    ConfirmationPasswordPopup,
  },
  props: {
    stakingCurrency: { type: Object },
    rewardedCurrency: { type: Object },
    stakingNetwork: { type: Object },
  },
  data() {
    return {
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
      approvedClaim: null as StakingConfirmation<PayoutRewards> | null,
      requestId: 0,
      showWarningPopup: false,
      step: 1,
      fee: '',
      showLoader: false,
      loadError: '',
      rewards: emptyRewards(),
      selectedPage: 0,
      stakingStore: useStakingStore(),
    };
  },
  computed: {
    recoveryRewardsDescription() {
      return legacyWalletUpgradeMessages[this.$i18n.locale === 'ru-RU' ? 'ru-RU' : 'en-EN'].recoveryRewards;
    },
    network() {
      return this.stakingNetwork.network;
    },
    selectedAccountName() {
      return this.accountsStore.selectedWallet.name;
    },
    claimContext() {
      const position = this.stakingNetwork;
      return JSON.stringify([this.accountsStore.selectedWallet.address, this.network,
        this.networksStore.getNetwork(this.network)?.chainId, position.stashAddress, position.controllerAddress,
        position.payee, position.payeeAddress, position.isController, position.isOtherController,
        this.recoveryOnly, this.stakingCurrency.groupId, this.rewardedAssetId]);
    },
    showConfirmationPasswordPopup() {
      return this.approvedClaim !== null;
    },
    btnText() {
      if (this.step === 1) return this.rewards.individual ? 'stakingRewards.claimSelected' : 'staking.payoutAll';
      if (!this.isValidAmountAsset)
        return { text: 'assets.insufficientBalance', localeProps: { asset: this.stakingAssetName } };
      return 'common.confirm';
    },
    disabledBtn() {
      if (this.showLoader || this.loadError || !this.fee || this.approvedClaim) return true;
      if (!this.claim.payouts.length || !this.claim.validators.length) return true;
      return this.step === 2 && !this.isValidAmountAsset;
    },
    isValidAmountAsset() {
      return canPayStakingFee(this.stakingCurrency, this.network, this.fee);
    },
    noDestination() {
      return !this.recoveryOnly && (this.stakingNetwork.payee === 'None' || !this.payeeAddress);
    },
    // Recovery for a wallet controlling the ledger sets the payee to the stash.
    // A separately controlled stash keeps its existing transferable destination.
    paysStash() {
      const position = this.stakingNetwork;
      return this.recoveryOnly && (position.isController || (!position.isOtherController && position.controllerAddress) ||
        position.payeeAddress?.toLowerCase() === 'stash');
    },
    payeeAddress() {
      if (this.paysStash) return this.stakingNetwork.stashAddress || this.accountsStore.selectedWallet.address;
      const address = this.stakingNetwork.payeeAddress;
      return address?.toLowerCase() === 'controller' ? this.stakingNetwork.controllerAddress : address;
    },
    payeeName() {
      if (this.paysStash) return this.stakingNetwork.stashName || this.payeeAddress;
      if (this.stakingNetwork.payeeAddress?.toLowerCase() === 'controller')
        return this.stakingNetwork.controllerName || this.payeeAddress;
      return this.stakingNetwork.payeeName || this.payeeAddress;
    },
    claim(): RewardClaim {
      return this.rewards.individual ? this.rewards.individual[this.selectedPage] ?? emptyRewards() : this.rewards;
    },
    validatorNames() {
      return new Map((this.stakingNetwork.validators ?? []).map(({ address, name }) => [address, name]));
    },
    myRewards() {
      return this.claim.validators.map(this.namedReward);
    },
    summaryRewards() {
      return this.claim.sum;
    },
    feeValueString() {
      return this.stakingAssetPrice == null ? '—' : this.accountsStore.fiatSymbol + this.$n(+this.feeValue, 'price');
    },
    stakingAssetName() {
      return this.stakingCurrency.symbol.toUpperCase();
    },
    rewardedAssetName() {
      return this.rewardedCurrency.symbol;
    },
    showBackIcon() {
      return this.step !== 1;
    },
    header() {
      return this.step === 1 ? 'staking.pendingRewards' : 'common.confirmation';
    },
    rewardedAssetId() {
      return this.rewardedCurrency.groupId;
    },
    stakingAssetPrice() {
      return this.price(this.stakingCurrency.priceId);
    },
    rewardedAssetPrice() {
      return this.price(this.rewardedCurrency.priceId);
    },
    warningMessage() {
      if (!this.fee) return '';
      if (this.stakingAssetPrice == null || this.rewardedAssetPrice == null) return 'stakingRewards.comparisonUnavailable';
      const reward = new FPNumber(this.summaryRewardsValue, 64);
      if (reward.eq(this.feeValue)) return 'stakingRewards.equalFee';
      return reward.lt(this.feeValue) ? 'staking.rewardLess' : '';
    },
    feeValue() {
      return this.stakingAssetPrice == null || !this.fee ? '' : new FPNumber(this.fee, 64).mul(this.stakingAssetPrice).toString();
    },
    summaryRewardsValue() {
      return this.rewardedAssetPrice == null ? '' : new FPNumber(this.summaryRewards, 64).mul(this.rewardedAssetPrice).toString();
    },
  },
  watch: {
    claimContext: { immediate: true, flush: 'sync', handler: 'loadRewards' },
    warningMessage: {
      flush: 'sync',
      handler() {
        this.showWarningPopup = false;
      },
    },
  },
  beforeUnmount() {
    this.requestId++;
  },
  methods: {
    price(id?: string): number | undefined {
      if (!id) return;
      const quote = this.networksStore.getAssetPrice(id);
      if (quote.isExist && Number.isFinite(quote.price) && quote.price > 0) return quote.price;
    },
    namedReward(row: ValidatorReward) {
      return { ...row, name: this.validatorNames.get(row.address) || cut(row.address) };
    },
    pageLabel(payout: RewardClaim['payouts'][number]) {
      return this.$t('stakingRewards.page', { era: payout.era, page: (payout.page ?? 0) + 1 });
    },
    async selectPage(index: number) {
      if (this.step !== 1 || this.approvedClaim || !this.rewards.individual?.[index]) return;
      this.selectedPage = index;
      this.fee = '';
      this.loadError = '';
      await this.quoteClaim(++this.requestId);
    },
    async loadRewards() {
      if (this.approvedClaim) return;
      const request = ++this.requestId;
      this.showLoader = true;
      this.step = 1;
      this.showWarningPopup = false;
      this.fee = '';
      this.loadError = '';
      this.selectedPage = 0;
      this.rewards = emptyRewards();
      // Invalidate immediately, but make just one read for all changes in this tick.
      await this.$nextTick();
      if (request !== this.requestId) return;
      const network = this.network;
      const address = this.stakingNetwork.stashAddress || this.accountsStore.selectedWallet.address;
      try {
        const rewards = await getRewards({ address, network });
        if (request !== this.requestId) return;
        this.rewards = rewards;
        await this.quoteClaim(request);
      } catch {
        if (request === this.requestId) this.loadError = this.$t('stakingRewards.unavailable');
      } finally {
        if (request === this.requestId) this.showLoader = false;
      }
    },
    async quoteClaim(request: number) {
      try {
        if (!this.claim.payouts.length || !this.claim.validators.length) return;
        if (this.noDestination) {
          this.loadError = this.$t('stakingRewards.noDestination');
          return;
        }
        const fee = await getPayoutsFee({ payouts: this.claim.payouts, network: this.network });
        if (request !== this.requestId) return;
        if (typeof fee !== 'string' || !/^\d+(?:\.\d+)?$/u.test(fee) || !Number.isFinite(+fee)) {
          this.loadError = this.$t('common.estimateFeeError');
          return;
        }
        this.fee = fee;
      } catch (error) {
        if (request !== this.requestId) return;
        // Keep the recovery service's actionable guidance. Any other text can come from a node, and name its URL.
        this.loadError = Object.values(STAKING_CLAIM_ADVICE).find((advice) => error instanceof Error && error.message === advice)
          ?? this.$t('common.estimateFeeError');
      }
    },
    closeForm() {
      this.$emit('closeForm');
    },
    confirmationPasswordPopupClose(closeForm: boolean) {
      const claim = this.approvedClaim;
      this.approvedClaim = null;
      if (closeForm) {
        if (claim?.tx.from === this.accountsStore.selectedWallet.address)
          void this.stakingStore.getMyStakingInfo({ network: claim.tx.networkName })
            .catch(() => console.warn('Unable to refresh staking details'));
        this.closeForm();
      } else void this.loadRewards();
    },
    handlerBack() {
      if (this.showWarningPopup) this.closeWarningPopup();
      else if (!this.approvedClaim) this.step = 1;
    },
    handlerAccept() {
      if (!this.showWarningPopup || this.disabledBtn || this.step !== 2) return;
      this.closeWarningPopup();
      this.approve();
    },
    closeWarningPopup() {
      this.showWarningPopup = false;
    },
    confirm() {
      if (this.disabledBtn || this.showWarningPopup) return;
      if (this.step === 1) {
        this.step = 2;
        return;
      }
      if (this.warningMessage) {
        this.showWarningPopup = true;
        return;
      }
      this.approve();
    },
    approve() {
      // Keep the submitted amount, signer and fee together for the lifetime of the receipt.
      this.approvedClaim = {
        extrinsicType: 'payoutRewards',
        tx: { payouts: this.claim.payouts, from: this.accountsStore.selectedWallet.address, networkName: this.network },
        amount: this.summaryRewards, fee: this.fee, feeSymbol: this.stakingAssetName,
        currency: { symbol: this.rewardedAssetName }, firstIcon: this.rewardedAssetId,
      };
    },
  },
});
</script>

<style lang="scss" scoped>
.pending-rewards {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-height: 100%;

  .claim-pages {
    margin: 12px 0;
    padding: 0;
    border: 0;
    min-width: 0;
    font-size: 0.875rem;
    text-align: left;

    label {
      display: flex;
      align-items: center;
      gap: 8px;
      padding-top: 10px;
      border-bottom: $default-border;
      cursor: pointer;
    }

    span {
      flex: 1;
      min-width: 0;
    }
  }

  .descriptions {
    overflow-wrap: anywhere;
    font-size: 0.875em;
    color: $default-white;
    text-align: left;
    margin-bottom: 5px;
  }

  .form-layout {
    height: 100%;
    padding: $default-padding;
  }

  .destination {
    text-align: left;
    font-size: 0.875rem;
    overflow-wrap: anywhere;

    .destination-label {
      font-size: 0.8rem;
      color: $gray-color;
      margin-bottom: 4px;
    }
  }

  .amount-input {
    margin: 10px 0;
  }
}
</style>
