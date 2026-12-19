<template>
  <AboveForm
    :fullScreen="true"
    :showBackIcon="showBackIcon"
    :header="header"
    @handlerBack="handlerBack"
    @closeHandler="closeForm"
  >
    <div class="staking-management">
      <Scroll>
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
          @setRecipient="setRecipient"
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

        <template v-else>
          <div v-if="showWalletName" class="controller-description row" data-testid="controllerDescription">
            {{ $t('staking.separateAccountController') }}
          </div>

          <FInput
            v-if="showWalletName"
            :value="accountName"
            placeholder="accounts.account"
            size="big"
            data-testid="accountName"
            :readonly="true"
          />

          <SelectInput
            v-if="showAmountInput"
            class="amount-input"
            text="assets.amount"
            data-testid="inputAmount"
            :totalAmount="totalAmount"
            :value="amountValue"
            :asset="stakingAssetName"
            :assetId="stakingAssetId"
            :amount="amount"
            :showIcon="false"
            :readonly="isRedeem"
            @update:amount="updateAmount"
            @setMax="setMax"
          />

          <BondExtra v-if="isBondExtra" :stakingCurrency="stakingCurrency" :fee="fee" />

          <Unbond v-else-if="isUnbond" :stakingCurrency="stakingCurrency" :stakingNetwork="stakingNetwork" :fee="fee" />

          <WithdrawUnbonded v-else-if="isRedeem" :stakingCurrency="stakingCurrency" :fee="fee" />

          <Rebond v-else-if="isRebond" :stakingCurrency="stakingCurrency" :fee="fee" :amount="amount" />

          <ControllerAccount
            v-else-if="isControllerAccount"
            :step="step"
            :fee="fee"
            :network="network"
            :stakingNetwork="stakingNetwork"
            :stakingCurrency="stakingCurrency"
            :controllerAddress="controllerAddress"
            :alreadyControlling="controllerStatus === 'inUse'"
            :aria-busy="controllerStatus === 'checking'"
            @update:controllerAddress="updateControllerAddress"
          >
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
          </ControllerAccount>

          <Payee
            v-else-if="isPayee"
            :step="step"
            :fee="fee"
            :network="network"
            :stakingNetwork="stakingNetwork"
            :stakingCurrency="stakingCurrency"
            :payoutAddress="payoutAddress"
            @update:payoutAddress="setPayoutAddress"
          >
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
          </Payee>

          <button
            v-if="isControllerAccount && controllerStatus === 'unavailable'"
            type="button"
            data-testid="retryController"
            @click="checkController(controllerAddress)"
          >
            {{ $t('staking.setController') }} · {{ $t('ux.retry') }}
          </button>

          <p v-if="!hasFee && (showAmountInput || step === 2)" role="alert">{{ $t('common.estimateFeeError') }}</p>
          <p v-if="pasteFailed" role="alert">{{ $t('assets.pasteFailed') }}</p>
        </template>
      </Scroll>

      <FButton
        v-if="showBtn"
        width="100%"
        size="big"
        fontSize="big"
        data-testid="confirmBtn"
        :text="btnText"
        :disabled="confirmBtnDisabled"
        @click="confirm"
      />
    </div>

    <ConfirmationPasswordPopup
      v-if="approved"
      v-bind="approved"
      @close="confirmationPasswordPopupClose"
    />
  </AboveForm>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import type { TokenGroup } from '@extension-base/background/types/types';
import type { StakingOperationParams } from '@/interfaces';
import WithdrawUnbonded from '@/screens/staking/myStake/stakingForms/WithdrawUnbonded.vue';
import Unbond from '@/screens/staking/myStake/stakingForms/Unbond.vue';
import Rebond from '@/screens/staking/myStake/stakingForms/Rebond.vue';
import BondExtra from '@/screens/staking/myStake/stakingForms/BondExtra.vue';
import ControllerAccount from '@/screens/staking/myStake/stakingForms/ControllerAccount.vue';
import Payee from '@/screens/staking/myStake/stakingForms/Payee.vue';
import ConfirmationPasswordPopup from '@/screens/wallet&asset/ConfirmationPasswordPopup.vue';
import { getCostOfAssets, walletChoices, type WalletChoice } from '@/helpers/transfers';
import { calcTransferableSendMinusFee, isValidAmountAsset } from '@/helpers/currencies';
import { canPayStakingFee, type StakingConfirmation } from '@/helpers/staking';
import BaseApi from '@/util/BaseApi';
import { checkController } from '@/extension/messaging';
import WalletInfo from '@/screens/main/WalletInfo.vue';
import EditAddressBook from '@/screens/wallet&asset/EditAddressBook.vue';
import HistoryBook from '@/screens/wallet&asset/HistoryBook.vue';
import { readClipboard } from '@/helpers';
import { useStakingStore } from '@/stores/staking';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';

export default defineComponent({ name: 'MainStakingForm',
  components: {
    Payee,
    Rebond,
    Unbond,
    BondExtra,
    WalletInfo,
    HistoryBook,
    EditAddressBook,
    WithdrawUnbonded,
    ControllerAccount,
    ConfirmationPasswordPopup,
  },
  props: {
    stakingCurrency: { type: Object },
    rewardedCurrency: { type: Object },
    stakingNetwork: { type: Object },
    type: { type: String },
  },
  data() {
    return {
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
      stakingStore: useStakingStore(),
      approved: null as StakingConfirmation<StakingOperationParams> | null,
      isSuggested: false,
      showHistoryBook: false,
      showMyWallets: false,
      controllerStatus: 'idle' as 'idle' | 'checking' | 'valid' | 'inUse' | 'unavailable',
      controllerCheckId: 0,
      formDisposed: false,
      showEditAddressBook: false,
      amount: '',
      step: 1,
      controllerAddress: '',
      pasteRevision: 0,
      pasteFailed: false,
      payoutAddress: '',
      newAddress: '',
    };
  },
  computed: {
    showConfirmationPasswordPopup() {
      return this.approved !== null;
    },
    pasteContext() {
      return [
        this.accountsStore.selectedWallet.address, this.network, this.type, this.controllerAddress, this.payoutAddress,
        this.step, this.showHistoryBook, this.showMyWallets, this.showConfirmationPasswordPopup,
      ];
    },
    fee() {
      if (!this.networksStore.soraFees) return '';

          const {
            StakingBondExtra,
            StakingRebond,
            StakingUnbond,
            StakingSetController,
            StakingWithdrawUnbonded,
            StakingSetPayee,
          } = this.networksStore.soraFees;

          if (this.isBondExtra) return StakingBondExtra;
          else if (this.isUnbond) return StakingUnbond;
          else if (this.isRebond) return StakingRebond;
          else if (this.isRedeem) return StakingWithdrawUnbonded;
          else if (this.isControllerAccount) return StakingSetController;
          else if (this.isPayee) return StakingSetPayee;

          return '';
    },
    showMyWalletsButton() {
      return this.recipientWallets.length !== 0;
    },
    showBtn() {
      return !this.showHistoryBook && !this.showEditAddressBook && !this.showMyWallets;
    },
    showBackIcon() {
      return this.showMyWallets || this.showHistoryBook || this.showEditAddressBook;
    },
    network() {
      return this.stakingNetwork.network;
    },
    btnText() {
      if (this.isControllerAccount || this.isPayee) {
            if (this.step === 1) return 'common.edit';
            else if (
              (this.controllerAddress !== '' && !this.isValidControllerAddress) ||
              (this.payoutAddress !== '' && !this.isValidPayoutAddress)
            )
              return this.$t('accounts.invalidAccountAddress');
          }

          if (!this.isValidAmountAsset)
            return { text: 'assets.insufficientBalance', localeProps: { asset: this.stakingAssetName.toUpperCase() } };

          return 'common.confirm';
    },
    showAmountInput() {
      if (this.isControllerAccount || this.isPayee) return false;

          return this.step === 1;
    },
    header() {
      if (this.showEditAddressBook) return 'assets.addContact';

          if (this.showHistoryBook) return 'assets.chooseFromHistory';

          if (this.showMyWallets) return 'assets.wallets';

          return `staking.${this.type}`;
    },
    isBondExtra() {
      return this.type === 'bondExtra';
    },
    isUnbond() {
      return this.type === 'unbond';
    },
    isRedeem() {
      return this.type === 'redeem';
    },
    isRebond() {
      return this.type === 'rebond';
    },
    isControllerAccount() {
      return this.type === 'setController';
    },
    showWalletName() {
      if (this.isControllerAccount || this.isPayee) return this.step === 2;

          return this.step === 1;
    },
    recipientWallets() {
      if (!this.isPayee && !this.isControllerAccount) return [];
      return walletChoices(this.accountsStore.allAcountsEcosystem, this.network);
    },
    isPayee() {
      return this.type === 'setPayee';
    },
    recipientContext() {
      return JSON.stringify([this.type, this.network, this.stakingNetwork.stashAddress, this.accountsStore.selectedWallet.address]);
    },
    isValidController() {
      return this.controllerStatus === 'valid';
    },
    isValidControllerAddress() {
      if (this.controllerAddress === '') return false;

          return BaseApi.validateAddress(this.controllerAddress, this.network);
    },
    isValidPayoutAddress() {
      if (this.payoutAddress === '') return false;

          return BaseApi.validateAddress(this.payoutAddress, this.network);
    },
    hasFee() {
      // calcStaticNetworkFees uses zero when the operation could not be quoted.
      return typeof this.fee === 'string' && Number.isFinite(+this.fee) && +this.fee > 0;
    },
    confirmBtnDisabled() {
      if ((this.isControllerAccount || this.isPayee) && this.step === 1) return false;
      if (!this.hasFee) return true;
      if (this.isControllerAccount) return !this.isValidController || !this.isValidControllerAddress || !this.isValidAmountAsset;
      if (this.isPayee) return !this.isValidPayoutAddress || !this.isValidAmountAsset;
      if (!Number.isFinite(Number(this.amount)) || Number(this.amount) <= 0) return true;
      return !this.isValidAmountAsset;
    },
    isValidAmountAsset() {
      // The selected account pays the fee even when it manages another stash.
      // Only a top-up also draws the requested amount from liquid funds.
      if (this.isRedeem && this.amount !== this.stakingNetwork.redeemAmount) return false;
      if (this.isUnbond || this.isRebond) {
        const available = this.isUnbond ? this.stakingNetwork.activeStake : this.stakingNetwork.unbond.sum;
        const stake: TokenGroup = {
          ...this.stakingCurrency,
          balances: this.stakingCurrency.balances.map(item => ({ ...item, transferable: available })),
        };
        if (!isValidAmountAsset(stake, this.network, '0', this.amount)) return false;
      }
      return this.isBondExtra
        ? isValidAmountAsset(this.stakingCurrency, this.network, this.fee, this.amount)
        : canPayStakingFee(this.stakingCurrency, this.network, this.fee);
    },
    stakingAssetId() {
      return this.stakingCurrency?.groupId;
    },
    stakingAssetName() {
      return this.stakingCurrency?.symbol;
    },
    totalAmount() {
      if (this.isUnbond) return this.stakingNetwork.activeStake;

          if (this.isRebond) return this.stakingNetwork.unbond.sum;

          if (this.isRedeem) return this.stakingNetwork.redeemAmount;

          // isBondExtra;
          return this.stakingNetwork.transferableAmount;
    },
    stakingAssetPrice() {
      const priceId = this.stakingCurrency?.priceId ?? '';

          return this.networksStore.getAssetPrice(priceId).price;
    },
    amountValue() {
      return getCostOfAssets(this.amount, this.stakingAssetPrice).toString();
    },
    accountName() {
      return this.accountsStore.selectedWallet.name;
    },
    tx() {
      return {
            amount: this.amount,
            from: this.accountsStore.selectedWallet.address,
            networkName: this.network,
            controllerAddress: this.controllerAddress,
            payee: this.payoutAddress,
          } as StakingOperationParams;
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
    'stakingNetwork.redeemAmount'(amount: string) {
      if (this.isRedeem) this.amount = amount;
    },
    recipientContext: {
      flush: 'sync',
      handler() {
        this.pasteRevision++;
        this.controllerCheckId++;
        this.controllerStatus = 'idle';
        this.controllerAddress = '';
        this.payoutAddress = '';
        this.newAddress = '';
        this.showMyWallets = false;
        this.showHistoryBook = false;
        this.showEditAddressBook = false;
      },
    },
    controllerAddress: { handler: 'checkController', flush: 'sync' },
  },
  beforeUnmount() {
    this.pasteRevision += 1;
    this.formDisposed = true;
    this.controllerCheckId += 1;
  },
  mounted() {
    if (this.isRebond) {
      const unlocking = this.stakingNetwork.unbond.unlocking;
      this.amount = unlocking[unlocking.length - 1]?.value ?? '';
    } else if (this.isRedeem) this.amount = this.stakingNetwork.redeemAmount;
  },
  methods: {
    async checkController(value: string) {
      const requestId = ++this.controllerCheckId;
      this.controllerStatus = 'idle';
      if (!this.isControllerAccount || !this.isValidControllerAddress) return;
      this.controllerStatus = 'checking';
      let valid: boolean | undefined;
      try {
        valid = await checkController({ address: value });
      } catch {
        // Transport failures are retryable. Only an explicit rejection means the controller is busy.
      }
      if (this.formDisposed || requestId !== this.controllerCheckId || value !== this.controllerAddress) return;
      this.controllerStatus = valid === true ? 'valid' : valid === false ? 'inUse' : 'unavailable';
    },
    toggleEditBook(address: string = '') {
      this.showEditAddressBook = !this.showEditAddressBook;
          this.showHistoryBook = !this.showHistoryBook;
          this.newAddress = address;
    },
    updateControllerAddress(value: string) {
      this.controllerAddress = value;
    },
    handlerBack() {
      if (this.showHistoryBook) this.toggleHistoryBookVisibility();
          else if (this.showEditAddressBook) this.toggleEditBook();
          else if (this.showMyWallets) this.toggleMyWalletsVisibility();
    },
    closeForm() {
      this.$emit('closeForm');
    },
    confirm() {
      if (!this.showBtn || this.showConfirmationPasswordPopup || this.confirmBtnDisabled) return;
      if ((this.isControllerAccount || this.isPayee) && this.step === 1) {
        this.step += 1;
        return;
      }
      this.approved = {
        tx: this.tx, extrinsicType: this.type, amount: this.amount, fee: this.fee,
        currency: { symbol: this.stakingAssetName }, firstIcon: this.stakingAssetId,
      };
    },
    confirmationPasswordPopupClose(closeForm: boolean) {
      const { from, networkName } = this.approved?.tx ?? this.tx;
      this.approved = null;
      if (!closeForm) return;
      if (from === this.accountsStore.selectedWallet.address)
        void this.stakingStore.getMyStakingInfo({ network: networkName }).catch((error) => console.warn('Unable to refresh staking details', error));
      this.closeForm();
    },
    updateAmount(amount: string) {
      this.amount = amount;
    },
    calcTransferableSendMinusFee() {
      return calcTransferableSendMinusFee(this.stakingCurrency, this.network, this.fee);
    },
    async setMax() {
      if (!this.stakingCurrency) return;

          if (this.isBondExtra) this.amount = this.calcTransferableSendMinusFee();

          if (this.isUnbond) this.amount = this.stakingNetwork.activeStake;

          if (this.isRebond) this.amount = this.stakingNetwork.unbond.sum;

          if (this.isRedeem) this.amount = this.stakingNetwork.redeemAmount;
    },
    toggleHistoryBookVisibility() {
      this.showHistoryBook = !this.showHistoryBook;
    },
    async paste() {
      const request = ++this.pasteRevision;
      const address = (await readClipboard().catch(() => '')).replace(/\s+/g, '');
      if (request !== this.pasteRevision) return;
      this.pasteFailed = !address;
      if (address) this.setRecipient(address);
    },
    toggleMyWalletsVisibility() {
      this.showMyWallets = !this.showMyWallets;
    },
    getStatusWallet(address: string) {
      const recipient = this.isControllerAccount ? this.controllerAddress : this.payoutAddress;
      return !!recipient && address === BaseApi.formatAddress({ address: recipient, ethereumAddress: recipient }, this.network);
    },
    setWallet(choice: WalletChoice) {
      if (!this.showMyWallets || !this.recipientWallets.includes(choice)) return;
      this.setRecipient(choice.recipient);
      this.showMyWallets = false;
    },
    setPayoutAddress(value = '') {
      this.payoutAddress = value;
    },
    setRecipient(value = '') {
      if (this.isControllerAccount) this.controllerAddress = value;
          else if (this.isPayee) this.payoutAddress = value;
    },
  },
});
</script>

<style lang="scss" scoped>
.staking-management {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  height: 100%;

  .amount-input {
    margin-top: 10px;
  }

  .controller-description {
    font-size: 0.875em;
    text-align: left;
    color: $default-white;
    margin-bottom: 15px;
    margin-left: 15px;
  }

  .wallet {
    margin-bottom: 12px !important;
  }

  .activity-buttons {
    display: flex;
    user-select: none;
    margin-bottom: 15px;
  }
}
</style>
