<template>
  <AboveForm
    :fullScreen="true"
    :showBackIcon="showBackIcon"
    :header="header"
    @handlerBack="handlerBack"
    @closeHandler="closeForm"
  >
    <Scroll>
      <div class="bond-form">
        <EditAddressBook
          v-if="showEditAddressBook"
          :network="network"
          :_address="newAddress"
          @toggleEditBook="toggleEditBook"
        />

        <HistoryBook
          v-else-if="showHistoryBook"
          :network="network"
          :assetId="stakingAssetId"
          @toggleHistoryBookVisibility="toggleHistoryBookVisibility"
          @setRecipient="setPayoutAddress"
          @toggleEditBook="toggleEditBook"
        />

        <div v-else-if="showMyWallets">
          <WalletInfo
            v-for="choice in recipientWallets"
            :key="choice.address"
            :name="choice.name"
            :isSelected="getStatusWallet(choice.recipient)"
            :isMobile="choice.isMobile"
            :address="choice.address"
            :showMenu="false"
            class="wallet"
            @setWallet="setWallet(choice)"
          />
        </div>

        <div v-else>
          <template v-if="step === 1">
            <FInput
              :value="accountName"
              placeholder="accounts.account"
              size="big"
              data-testid="account"
              :readonly="true"
            />

            <SelectInput
              v-if="showAmountInput"
              class="amount-input"
              text="assets.amount"
              :totalAmount="transferableAmount"
              :value="amountValue"
              :asset="stakingAssetName"
              :assetId="stakingAssetId"
              :amount="amount"
              :showIcon="false"
              @update:amount="updateAmount"
              @setMax="setMax"
            />

            <Hint class="hint" iconName="notification" :text="textMinHint" />

            <InputWithIcon
              :value="payoutAddressCut"
              icon="close"
              placeholder="staking.payoutAccount"
              data-testid="payoutAccount"
              @click="setPayoutAddress"
            />

            <Hint class="hint" iconName="notification" text="staking.defaultPayout" />

            <div class="activity-buttons">
              <BadgeButton text="assets.history" data-testid="historyBtn" @click="toggleHistoryBookVisibility" />

              <BadgeButton text="common.paste" data-testid="pasteBtn" @click="paste" />

              <BadgeButton
                v-if="showMyWalletsButton"
                text="assets.myWallets"
                data-testid="myWalletsBtn"
                @click="toggleMyWalletsVisibility"
              />
            </div>

            <p v-if="pasteFailed" role="alert">{{ $t('assets.pasteFailed') }}</p>

            <p v-if="!validators.length" role="status">{{ $t('staking.validators') }} · {{ $t('common.nothingFound') }}</p>
            <InfoRow
              v-else
              text="assets.networkFee"
              borderType="default"
              icon="info"
              :value="`${feeMax} ${stakingAssetName}`"
              :price="feeMaxValueString"
              :iconClasses="['staking-fee']"
            />
          </template>

          <SelectionValidatorsForm
            v-else-if="showSelectionValidatorsForm"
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

          <template v-if="step === 6">
            <div class="asset-logo">
              <Icon icon="asset-background" class="asset-background" :hover="false" />

              <AssetHighlightIcon
                v-if="stakingCurrency"
                :icon="stakingCurrency.icon"
                :shadowColor="stakingCurrency.color"
                class="asset-highlight"
              />
            </div>

            <ContentForm :height="200" :isStaticHeight="true" :bottomRightCorner="true">
              <InfoRow
                text="staking.selectedValidators"
                data-testid="selectedValidators"
                :value="`${selectedValidatorsLength} (${$t('common.max')} ${maxNominations})`"
                borderType="default"
              />

              <InfoRow
                text="assets.amount"
                data-testid="amount"
                :value="amountString"
                borderType="default"
                :price="amountValueString"
              />

              <InfoRow
                text="accounts.account"
                data-testid="account"
                :value="selectedAccountName"
                borderType="default"
              />

              <InfoRow
                text="assets.networkFee"
                borderType="default"
                icon="info"
                data-testid="networkFee"
                :value="`${fee} ${stakingAssetName}`"
                :price="feeValueString"
                :isIconPrepend="false"
                :iconClasses="['staking-fee']"
              />
            </ContentForm>
          </template>

          <div v-if="step === 6" class="review-payout" data-testid="reviewPayout">
            <strong>{{ $t('staking.payoutAccount') }}</strong>
            <div>{{ payoutAddress || accountsStore.selectedWallet.address }}</div>
          </div>

          <template v-if="(step === 1 && validators.length) || step === 6">
            <Tooltip text="staking.stakingFee" target=".staking-fee" placement="right" />
          </template>

          <template v-if="step === 6">
            <div v-if="stakingNetwork.eraHours > 0" class="descriptions-row" data-testid="descriptionRowStaked">
              <Icon icon="gift" class="icon" />

              <div>
                {{ $t('staking.stakedTokens', { value: `${stakingNetwork.eraHours}h` }) }}
              </div>
            </div>

            <div class="descriptions-row" data-testid="descriptionRowUnstake">
              <Icon icon="information-rectangle" class="icon" />

              <div>
                {{ $t('staking.unstakeTokens', days) }}
              </div>
            </div>

            <div class="descriptions-row" data-testid="descriptionRowDisclaimers1">
              <Icon icon="wallet-remove" class="icon" />

              <div>
                {{ $t('staking.unstakingDisclaimers1') }}
              </div>
            </div>

            <div class="descriptions-row" data-testid="descriptionRowDisclaimers2">
              <Icon icon="logout" class="icon" />

              <div>
                {{ $t('staking.unstakingDisclaimers2') }}
              </div>
            </div>
          </template>
        </div>

        <div v-if="showBtn && feeFailed" role="alert">
          {{ $t('common.estimateFeeError') }}
          <button type="button" data-testid="retryBondFee" @click="refreshFeeQuotes">{{ $t('ux.retry') }}</button>
        </div>
        <FButton
          v-if="showBtn"
          width="100%"
          size="big"
          fontSize="big"
          :text="btnText"
          :disabled="confirmBtnDisabled"
          data-testid="confirmBtn"
          @click="confirm"
        />
      </div>
    </Scroll>

    <ConfirmationPasswordPopup
      v-if="approved"
      v-bind="approved"
      @close="confirmationPasswordPopupClose"
    />
  </AboveForm>
</template>

<script lang="ts">
import { defineComponent } from 'vue';
import type { RequestBond, FWValidatorInfoFull } from '@extension-base/services/staking-service/types';
import { recommendedValidatorAddresses, type StakingConfirmation } from '@/helpers/staking';

import HistoryBook from '@/screens/wallet&asset/HistoryBook.vue';
import SelectValidator from '@/screens/staking/myStake/validators/SelectValidator.vue';
import FiltersPopup from '@/screens/staking/myStake/validators/FiltersPopup.vue';
import SelectionValidatorsForm from '@/screens/staking/myStake/validators/SelectionValidatorsForm.vue';
import { getBondAndNominateNetworkFee } from '@/extension/messaging';
import { calcTransferableSendMinusFee, getUtilityAsset, isValidAmountAsset } from '@/helpers/currencies';
import { getCostOfAssets, walletChoices, type WalletChoice } from '@/helpers/transfers';
import BaseApi from '@/util/BaseApi';
import { cut, readClipboard } from '@/helpers';
import ConfirmationPasswordPopup from '@/screens/wallet&asset/ConfirmationPasswordPopup.vue';
import EditAddressBook from '@/screens/wallet&asset/EditAddressBook.vue';
import WalletInfo from '@/screens/main/WalletInfo.vue';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';

function validFee(fee: string): boolean {
  return typeof fee === 'string' && !!fee.trim() && Number.isFinite(+fee) && +fee >= 0;
}

export default defineComponent({ name: 'Bond',
  components: {
    WalletInfo,
    HistoryBook,
    FiltersPopup,
    SelectValidator,
    EditAddressBook,
    SelectionValidatorsForm,
    ConfirmationPasswordPopup,
  },
  props: {
    stakingNetwork: { type: Object },
  },
  data() {
    return {
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
      state: {},
      selectedValidator: null,
      pasteRevision: 0,
      pasteFailed: false,
      payoutAddress: '',
      step: 1,
      isSuggested: false,
      approved: null as StakingConfirmation<RequestBond> | null,
      showHistoryBook: false,
      showMyWallets: false,
      showEditAddressBook: false,
      fee: '',
      feeMax: '',
      feeRequest: 0,
      maxFeeRequest: 0,
      feeRefreshQueued: false,
      maximumFailed: false,
      actualFailed: false,
      maxRequested: false,
      disposed: false,
      amount: '',
      newAddress: '',
    };
  },
  computed: {
    showConfirmationPasswordPopup() {
      return this.approved !== null;
    },
    pasteContext() {
      return [
        this.accountsStore.selectedWallet.address, this.network, this.payoutAddress,
        this.step, this.showHistoryBook, this.showMyWallets, this.showConfirmationPasswordPopup,
      ];
    },
    isValidPayoutAddress() {
      if (this.payoutAddress === '') return true;

          return BaseApi.validateAddress(this.payoutAddress, this.network);
    },
    payoutAddressCut() {
      return cut(this.payoutAddress);
    },
    showBtn() {
      return this.step !== 2 && !this.selectedValidator && !this.showHistoryBook && !this.showEditAddressBook && !this.showMyWallets;
    },
    network() {
      return this.stakingNetwork.network;
    },
    stakingAssetId() {
      if (this.accountsStore.balances.length === 0) return '';

      return getUtilityAsset(this.accountsStore.balances, this.network)?.groupId ?? '';
    },
    stakingCurrency() {
      return this.accountsStore.balances.find(({ groupId }) => groupId === this.stakingAssetId);
    },
    accountName() {
      return this.accountsStore.selectedWallet.name;
    },
    recipientWallets() {
      return walletChoices(this.accountsStore.acountsEcosystem, this.network);
    },
    showMyWalletsButton() {
      return this.recipientWallets.length !== 0;
    },
    stakingCurrencyBalance() {
      return this.stakingCurrency?.balances.find(({ name }) => name.toLowerCase() === this.network.toLowerCase());
    },
    amountValue() {
      return getCostOfAssets(this.amount, this.stakingAssetPrice).toString();
    },
    transferableAmount() {
      return +(this.stakingCurrencyBalance?.transferable ?? 0);
    },
    btnText() {
      if (this.step === 1) {
            if (this.transferableAmount === 0)
              return { text: 'assets.insufficientBalance', localeProps: { asset: this.stakingAssetName.toUpperCase() } };

            return 'common.next';
          }

          if (this.step === 3) return 'common.iAgree';

          return 'common.confirm';
    },
    isValidAmountAsset() {
      return isValidAmountAsset(this.stakingCurrency, this.network, this.step === 1 ? this.feeMax : this.fee, this.amount);
    },
    confirmBtnDisabled() {
      const fee = this.step === 1 ? this.feeMax : this.fee;
      if (!Number.isFinite(+this.amount) || +this.amount <= 0 || +this.amount < +this.stakingNetwork.minBond ||
          !validFee(fee) || !this.isValidAmountAsset || !this.isValidPayoutAddress) return true;
      if (this.step === 4 || this.step === 5 || this.step === 6)
        return this.selectedValidatorsLength === 0 || this.selectedValidatorsLength > this.maxNominations;
      return false;
    },
    showAmountInput() {
      return this.step === 1;
    },
    header() {
      if (this.selectedValidator) return 'staking.validatorInfo';
      if (this.showEditAddressBook) return 'assets.addContact';

          if (this.showHistoryBook) return 'assets.chooseFromHistory';

          if (this.showMyWallets) return 'assets.wallets';

          if (this.step === 1) return 'staking.bond';

          if (this.step === 2) return 'staking.validators';

          if (this.step === 3) return 'common.warning';

          if (this.step === 4) return 'staking.recommended';

          if (this.step === 5) return 'staking.yourself';

          if (this.step === 6) return 'common.confirmation';

          return '';
    },
    showBackIcon() {
      return this.step !== 1 || this.showMyWallets || this.showHistoryBook || this.showEditAddressBook;
    },
    showSelectionValidatorsForm() {
      return this.step !== 1 && this.step !== 6;
    },
    selectedAccountName() {
      return this.accountsStore.selectedWallet.name;
    },
    textMinHint() {
      return {
            text: 'staking.minimumStake',
            localeProps: {
              value: this.stakingNetwork.minBond,
              asset: this.stakingAssetName.toUpperCase(),
            },
          };
    },
    stakingAssetName() {
      return this.stakingCurrency?.symbol ?? '';
    },
    stakingAssetPrice() {
      const priceId = this.stakingCurrency?.priceId ?? '';

          return this.networksStore.getAssetPrice(priceId).price;
    },
    amountString() {
      return `${this.amount} ${this.stakingAssetName.toUpperCase()}`;
    },
    amountValueString() {
      const value = +this.amount * this.stakingAssetPrice;

          return `${this.accountsStore.fiatSymbol}${this.$n(+value, 'price')}`;
    },
    feeMaxValueString() {
      const value = +this.feeMax * this.stakingAssetPrice;

          return `${this.accountsStore.fiatSymbol}${this.$n(+value, 'price')}`;
    },
    feeValueString() {
      const value = +this.fee * this.stakingAssetPrice;

          return `${this.accountsStore.fiatSymbol}${this.$n(+value, 'price')}`;
    },
    maxNominations() {
      const maxNominations = this.stakingNetwork.maxNominations;

          // Если количество валидаторов в сети меньше, чем maxNominations, то отображаем количество валидаторов как maxNominations
          if (this.validators.length < maxNominations) return this.validators.length;

          return maxNominations;
    },
    selectedValidators() {
      return Object.values(this.state)
            .filter(({ isSelect }) => isSelect)
            .map(({ address }) => address);
    },
    selectedValidatorsLength() {
      return this.selectedValidators.length;
    },
    days() {
      return { value: this.stakingNetwork.unbondPeriod };
    },
    tx() {
      return {
            amount: this.amount,
            from: this.accountsStore.selectedWallet.address,
            networkName: this.network,
            payoutAddress: this.payoutAddress,
            validators: this.selectedValidators,
          } as RequestBond;
    },
    validators() {
      return Object.values(this.state);
    },
    eligibleValidators(): FWValidatorInfoFull[] {
      // A new bond has no existing nominations to retain.
      return this.stakingNetwork.validators.filter(({ blocked }) => !blocked);
    },
    maximumQuote() {
      // Before the first edit, quote the full balance so Max can reserve the fee.
      return {
        ...this.tx,
        amount: this.amount || this.stakingCurrencyBalance?.transferable || '',
        validators: this.validators.slice(0, this.maxNominations).map(({ address }) => address),
      };
    },
    feeQuoteKey() {
      return JSON.stringify([this.tx, this.maximumQuote]);
    },
    feeFailed() {
      return this.step === 1 ? this.maximumFailed : this.actualFailed;
    },
  },
  watch: {
    showMyWalletsButton(available: boolean) {
      if (!available) this.showMyWallets = false;
    },
    pasteContext: {
      flush: 'sync',
      handler() {
        this.pasteRevision += 1;
        this.pasteFailed = false;
      },
    },
    feeQuoteKey: {
      handler() { this.refreshFeeQuotes(); },
      flush: 'sync',
    },
    eligibleValidators: {
      immediate: true,
      flush: 'sync',
      handler(validators: FWValidatorInfoFull[]) {
        const selected = new Set(this.selectedValidators);
        const available = new Set(validators.map(({ address }) => address));
        if (this.selectedValidator && !available.has(this.selectedValidator.address)) this.selectedValidator = null;
        // Never silently submit a reduced list when a reviewed target becomes unavailable.
        if (this.selectedValidators.some(address => !available.has(address))) {
          selected.clear();
          this.selectedValidator = null;
          if (this.step > 2) this.step = 2;
        }
        this.state = Object.fromEntries(validators.map(info => [
          info.address, { ...info, isSelect: selected.has(info.address) },
        ]));
      },
    },
  },
  mounted() {
    this.refreshFeeQuotes();
  },
  beforeUnmount() {
    this.pasteRevision += 1;
    this.disposed = true;
  },
  methods: {
    refreshFeeQuotes() {
      // Invalidate synchronously; only the RPC work is batched.
      this.feeRequest += 1;
      this.maxFeeRequest += 1;
      this.fee = '';
      this.feeMax = '';
      this.maximumFailed = false;
      this.actualFailed = false;
      if (this.disposed || this.feeRefreshQueued) return;
      this.feeRefreshQueued = true;
      void this.$nextTick(() => {
        this.feeRefreshQueued = false;
        if (this.disposed || !this.isValidPayoutAddress) return;
        if (this.selectedValidatorsLength && +this.amount > 0) void this.estimateFee(false);
        if (this.maximumQuote.validators.length && +this.maximumQuote.amount > 0) void this.estimateFee(true);
      });
    },
    async estimateFee(maximum: boolean) {
      const request = maximum ? this.maxFeeRequest : this.feeRequest;
      const tx = maximum ? this.maximumQuote : this.tx;
      let fee = '';
      try {
        const quote = await getBondAndNominateNetworkFee(tx);
        if (validFee(quote)) fee = quote;
      } catch {
        // Keep confirmation blocked and allow the user to request a fresh quote.
      }
      if (this.disposed || request !== (maximum ? this.maxFeeRequest : this.feeRequest)) return;
      if (maximum) {
        this.feeMax = fee;
        this.maximumFailed = !fee;
        if (fee && this.maxRequested) this.applyMax();
      } else {
        this.fee = fee;
        this.actualFailed = !fee;
      }
    },
    openValidatorList(isSuggested = false) {
      const recommended = isSuggested ? recommendedValidatorAddresses(this.validators, this.maxNominations) : new Set<string>();
      this.validators.forEach((validator) => {
        this.state[validator.address].isSelect = recommended.has(validator.address);
      });

          this.isSuggested = isSuggested;
          this.step = isSuggested ? 3 : 5;
    },
    updateAmount(amount: string) {
      this.maxRequested = false;
      this.amount = amount;
    },
    toggleEditBook(address: string = '') {
      this.showEditAddressBook = !this.showEditAddressBook;
          this.showHistoryBook = !this.showHistoryBook;
          this.newAddress = address;
    },
    openValidatorInfo(validator: FWValidatorInfoFull) {
      this.selectedValidator = validator;
    },
    toggleHistoryBookVisibility() {
      this.showHistoryBook = !this.showHistoryBook;
    },
    updateSelectedValidators(value: boolean, address: string) {
      if (!this.state[address] || (value && this.selectedValidatorsLength >= this.maxNominations)) return;
      this.state[address].isSelect = value;
    },
    handlerBack() {
      if (this.selectedValidator) {
            this.selectedValidator = null;

            return;
          }

          if (this.step === 1) {
            if (this.showHistoryBook) this.toggleHistoryBookVisibility();
            else if (this.showEditAddressBook) this.toggleEditBook();
            else if (this.showMyWallets) this.toggleMyWalletsVisibility();

            return;
          }

          if (this.step === 6 && this.isSuggested) this.step -= 1;
          else if (this.step === 5) this.step -= 2;

          this.step -= 1;
    },
    async paste() {
      const request = ++this.pasteRevision;
      const address = (await readClipboard().catch(() => '')).replace(/\s+/g, '');
      if (request !== this.pasteRevision) return;
      this.pasteFailed = !address;
      if (address) this.setPayoutAddress(address);
    },
    confirm() {
      if (!this.showBtn || this.approved || this.confirmBtnDisabled) return;
      if (this.step === 4) this.step += 1;

      if (this.step === 6) {
        this.approved = {
          tx: this.tx, extrinsicType: 'bond', amount: this.amount, fee: this.fee,
          currency: { symbol: this.stakingAssetName }, firstIcon: this.stakingAssetId,
        };
      } else this.step += 1;
    },
    confirmationPasswordPopupClose(closeForm: boolean) {
      this.approved = null;
      if (closeForm) this.closeForm(true);
    },
    closeForm(updated = false) {
      this.$emit('closeBond', null, updated);
    },
    calcTransferableSendMinusFee() {
      return calcTransferableSendMinusFee(this.stakingCurrency, this.network, this.feeMax);
    },
    setPayoutAddress(address = '') {
      this.payoutAddress = address;
    },
    setMax() {
      if (!this.stakingCurrency || !this.isValidPayoutAddress) return;
      if (validFee(this.feeMax)) {
        this.applyMax();
        return;
      }
      this.maxRequested = true;
      if (this.maximumFailed) this.refreshFeeQuotes();
    },
    applyMax() {
      this.maxRequested = false;
      this.amount = this.calcTransferableSendMinusFee();
    },
    toggleMyWalletsVisibility() {
      this.showMyWallets = !this.showMyWallets;
    },
    getStatusWallet(address: string) {
      const recipient = this.payoutAddress;
      return !!recipient && address === BaseApi.formatAddress({ address: recipient, ethereumAddress: recipient }, this.network);
    },
    setWallet(choice: WalletChoice) {
      if (!this.showMyWallets || !this.recipientWallets.includes(choice)) return;
      this.setPayoutAddress(choice.recipient);
      this.showMyWallets = false;
    },
  },
});
</script>

<style lang="scss" scoped>
.bond-form {
  display: flex;
  flex-direction: column;
  height: 100%;
  justify-content: space-between;

  .review-payout {
    margin: 12px 0;
    overflow-wrap: anywhere;
    font-size: 0.875rem;
  }

  .hint {
    padding: $default-padding;
  }

  .activity-buttons {
    display: flex;
    user-select: none;
    margin-bottom: 5px;
  }

  .amount-input {
    margin-top: 10px;
  }

  .descriptions-row {
    display: flex;
    align-items: center;
    color: $default-white;
    text-align: left;
    line-height: 20px;
    margin: 20px 16px 16px;
    font-size: 0.875em;

    .icon {
      margin-right: 10px;
      max-width: 20px;
      height: 20px;
    }
  }

  .asset-logo {
    display: flex;
    align-items: center;
    margin-bottom: 30px;
    height: 200px;

    .asset-background {
      position: relative;
      height: 200px;
      left: 115px;
    }

    .asset-highlight {
      position: relative;
      left: -83px;
    }
  }

  .wallet {
    margin-bottom: 12px !important;
  }
}
</style>
