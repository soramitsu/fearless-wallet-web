<template>
  <AboveForm
    :fullScreen="true"
    :showBackIcon="showBackIcon"
    :header="header"
    @handlerBack="handlerBack"
    @closeHandler="closeForm"
  >
    <div class="your-validators">
      <ValidatorInfo
        v-if="showValidatorInfo"
        :validator="selectedValidator"
        :stakingNetwork="stakingNetwork"
        :stakingCurrency="stakingCurrency"
      />

      <YourValidators v-else-if="step === 1" :stakingNetwork="stakingNetwork" @openValidatorInfo="openValidatorInfo" />

      <div v-else-if="step === 6">
        <FInput
          :value="selectedAccountName"
          placeholder="accounts.account"
          size="big"
          data-testid="accountName"
          :readonly="true"
        />

        <InfoRow
          text="staking.selectedValidators"
          data-testid="selectedValidators"
          :value="`${selectedValidatorsLength} (${$t('common.max')} ${maxNominations})`"
          borderType="default"
        />

        <InfoRow
          text="assets.networkFee"
          data-testid="networkFee"
          :value="fee ? `${fee} ${stakingAssetName}` : '—'"
          :isLoading="feePending"
          :price="feeValueString"
          borderType="default"
          icon="info"
          :iconClasses="['network-fee']"
        />

        <Tooltip text="staking.stakingFee" target=".network-fee" placement="right" />

        <div v-if="!feePending && !fee" role="alert">
          {{ $t('common.estimateFeeError') }}
          <button type="button" data-testid="retryNomination" @click="estimateFee">{{ $t('ux.retry') }}</button>
        </div>
      </div>

      <SelectionValidatorsForm
        v-else
        :step="step"
        :validators="validators"
        :maxNominations="maxNominations"
        :stakingCurrency="stakingCurrency"
        :stakingNetwork="stakingNetwork"
        :selectedValidator="selectedValidator"
        @openValidatorList="openValidatorList"
        @updateSelectedValidators="updateSelectedValidators"
        @openValidatorInfo="openValidatorInfo"
      />

      <FButton
        v-if="showConfirmButton"
        size="big"
        fontSize="big"
        width="100%"
        data-testid="confirmBtn"
        :text="buttontext"
        :disabled="confirmBtnDisabled"
        @click="openSelectionValidatorsForm"
      />

      <ConfirmationPasswordPopup
        v-if="approved"
        v-bind="approved"
        @close="confirmationPasswordPopupClose"
      />
    </div>
  </AboveForm>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import type { FWValidatorInfoFull, RequestNominate } from '@extension-base/services/staking-service/types';
import { canPayStakingFee, recommendedValidatorAddresses, type StakingConfirmation } from '@/helpers/staking';
import SelectionValidatorsForm from '@/screens/staking/myStake/validators/SelectionValidatorsForm.vue';
import YourValidators from '@/screens/staking/myStake/validators/YourValidators.vue';
import ValidatorInfo from '@/screens/staking/myStake/validators/ValidatorInfo.vue';
import ConfirmationPasswordPopup from '@/screens/wallet&asset/ConfirmationPasswordPopup.vue';
import { getNominateNetworkFee } from '@/extension/messaging';
import { getCostOfAssets } from '@/helpers/transfers';
import { useStakingStore } from '@/stores/staking';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';

export default defineComponent({ name: 'YourValidatorsManagement',
  components: {
    ValidatorInfo,
    YourValidators,
    SelectionValidatorsForm,
    ConfirmationPasswordPopup,
  },
  props: {
    stakingNetwork: { type: Object },
    stakingCurrency: { type: Object },
  },
  data() {
    return {
      networksStore: useNetworksStore(),
      stakingStore: useStakingStore(),
      accountsStore: useAccountsStore(),
      selection: new Set<string>(),
      approved: null as StakingConfirmation<RequestNominate> | null,
      step: 1,
      isSuggested: false,
      selectedValidator: null,
      fee: '',
      feePending: false,
      feeRequest: 0,
    };
  },
  computed: {
    selectedAccountName() {
      return this.accountsStore.selectedWallet.name;
    },
    network() {
      return this.stakingNetwork.network;
    },
    stakingAssetName() {
      return this.stakingCurrency.symbol;
    },
    stakingAssetId() {
      return this.stakingCurrency.groupId;
    },
    stakingAssetPrice() {
      const priceId = this.stakingCurrency?.priceId ?? '';
      return this.networksStore.getAssetPrice(priceId).price;
    },
    feeValueString() {
      if (!this.fee || !this.stakingAssetPrice) return '';
      return `${this.accountsStore.fiatSymbol}${this.$n(+this.feeValue, 'price')}`;
    },
    showConfirmButton() {
      return this.step !== 2 && !this.showValidatorInfo && !this.approved;
    },
    isValidAmountAsset() {
      // Nomination fees are charged to the signer, including a controller acting for a separate stash.
      return canPayStakingFee(this.stakingCurrency, this.network, this.fee);
    },
    confirmBtnDisabled() {
      if (this.step < 4) return false;
      return !this.selectedValidatorsLength || this.selectedValidatorsLength > this.maxNominations ||
        this.fullMatchValidators || (this.step === 6 && !this.isValidAmountAsset);
    },
    fullMatchValidators() {
      const current = this.stakingNetwork.myValidators;
      return current.length > 0 && current.length === this.selection.size &&
        current.every(({ address }) => this.selection.has(address));
    },
    buttontext() {
      if (this.step === 1) return 'common.edit';
      if ((this.step === 4 || this.step === 5) && this.fullMatchValidators) return 'staking.validatorsAlreadyNominated';
      if (this.step === 6 && this.fee && !this.isValidAmountAsset) {
        return { text: 'assets.insufficientBalance', localeProps: { asset: this.stakingAssetName.toUpperCase() } };
      }
      return 'common.confirm';
    },
    showBackIcon() {
      return this.step !== 1 || this.showValidatorInfo;
    },
    feeValue() {
      return getCostOfAssets(this.fee, this.stakingAssetPrice).toString();
    },
    header() {
      if (this.showValidatorInfo) return 'staking.validatorInfo';
      if (this.step === 1) return 'staking.yourValidators';
      if (this.step === 2) return 'staking.validators';
      if (this.step === 3) return 'common.warning';
      if (this.step === 4) return 'staking.recommended';
      if (this.step === 5) return 'staking.yourself';
      if (this.step === 6) return 'common.confirmation';
      return '';
    },
    maxNominations() {
      const limit = this.stakingNetwork.maxNominations;
      return Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, this.validators.length) : 0;
    },
    showValidatorInfo() {
      return this.selectedValidator !== null;
    },
    eligibleValidators(): FWValidatorInfoFull[] {
      // Staking.nominate permits a blocked target only when retaining an existing nomination.
      const current = new Set(this.stakingNetwork.myValidators.map(({ address }) => address));
      return this.stakingNetwork.validators.filter(({ address, blocked }) => !blocked || current.has(address));
    },
    validators() {
      return this.eligibleValidators.map((validator) => ({
        ...validator, isSelect: this.selection.has(validator.address),
      }));
    },
    selectedValidatorsLength() {
      return this.selection.size;
    },
    selectedValidators(): string[] {
      return Array.from(this.selection);
    },
    nominationContext() {
      const { stashAddress, myValidators, maxNominations } = this.stakingNetwork;
      return JSON.stringify([
        this.accountsStore.selectedWallet.address, this.network, stashAddress, maxNominations,
        myValidators.map(({ address }) => address).sort(), this.eligibleValidators.map(({ address }) => address).sort(),
      ]);
    },
    tx() {
      return {
        from: this.accountsStore.selectedWallet.address,
        networkName: this.network,
        validators: this.selectedValidators,
      } as RequestNominate;
    },
  },
  watch: {
    nominationContext: {
      flush: 'sync',
      handler() {
        this.invalidateFee();
        this.step = 1;
        this.selectedValidator = null;
        this.isSuggested = false;
        this.selection.clear();
        // Catalogue updates invalidate a draft, but cannot cancel an already
        // submitted nomination. A different signer or network ends this view.
        if (this.approved && (this.approved.tx.from !== this.accountsStore.selectedWallet.address ||
          this.approved.tx.networkName !== this.network)) this.approved = null;
      },
    },
  },
  beforeUnmount() {
    this.feeRequest++;
  },
  methods: {
    invalidateFee() {
      this.feeRequest++;
      this.feePending = false;
      this.fee = '';
    },
    async estimateFee() {
      if (this.step !== 6 || this.feePending) return;
      const request = ++this.feeRequest;
      this.fee = '';
      this.feePending = true;
      try {
        const fee = await getNominateNetworkFee({ validators: this.selectedValidators, network: this.network });
        if (request === this.feeRequest && typeof fee === 'string' && /^\d+(?:\.\d+)?$/.test(fee) && Number.isFinite(+fee)) {
          this.fee = fee;
        }
      } catch {
        // Keep the selection available for retry without accepting a previous quote.
      } finally {
        if (request === this.feeRequest) this.feePending = false;
      }
    },
    closeForm() {
      this.$emit('closeForm');
    },
    confirmationPasswordPopupClose(closeForm: boolean) {
      this.approved = null;
      if (closeForm) {
        void this.stakingStore.getMyStakingInfo({ network: this.network })
          .catch((error) => console.warn('Unable to refresh staking details', error));
        this.closeForm();
      }
    },
    openValidatorList(isSuggested = false) {
      this.selection = isSuggested ? recommendedValidatorAddresses(this.validators, this.maxNominations) : new Set<string>();
      this.isSuggested = isSuggested;
      this.step = isSuggested ? 3 : 5;
    },
    updateSelectedValidators(value: boolean, address: string) {
      if (this.step !== 4 && this.step !== 5) return;
      if (!value) this.selection.delete(address);
      else if (this.selection.size < this.maxNominations && this.eligibleValidators.some((validator) => validator.address === address)) {
        this.selection.add(address);
      }
    },
    openSelectionValidatorsForm() {
      if (!this.showConfirmButton || this.confirmBtnDisabled) return;
      if (this.step === 6) {
        this.approved = {
          tx: this.tx, extrinsicType: 'nominate', fee: this.fee,
          currency: { symbol: this.stakingAssetName }, firstIcon: this.stakingAssetId,
        };
        return;
      }
      this.step = this.step === 4 ? 6 : this.step + 1;
      if (this.step === 6) void this.estimateFee();
    },
    openValidatorInfo(validator: FWValidatorInfoFull) {
      this.selectedValidator = validator;
    },
    handlerBack() {
      if (this.showValidatorInfo) {
        this.selectedValidator = null;
      } else if (this.step === 6) {
        this.invalidateFee();
        this.step = this.isSuggested ? 4 : 5;
      } else if (this.step === 5) {
        this.step = 2;
      } else if (this.step > 1) {
        this.step--;
      }
    },
  },
});
</script>

<style lang="scss" scoped>
.your-validators {
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}
</style>
