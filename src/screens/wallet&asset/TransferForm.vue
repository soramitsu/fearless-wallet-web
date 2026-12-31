<template>
  <div>
    <AboveForm
      :header="formHeader"
      :fullScreen="true"
      :showBackIcon="showBackIcon"
      @handlerBack="handlerBack"
      @closeHandler="$emit('closeForm')"
    >
      <Scroll>
        <EditAddressBook
          v-if="showEditAddressBook"
          :network="targetNetwork"
          :_address="newAddress"
          @toggleEditBook="toggleEditBook"
        />

        <HistoryBook
          v-else-if="showHistoryBook"
          :network="targetNetwork"
          :assetId="syncedAssetId"
          @toggleHistoryBookVisibility="toggleHistoryBookVisibility"
          @setRecipient="setRecipient"
          @toggleEditBook="toggleEditBook"
        />

        <div v-else-if="showMyWallets">
          <WalletInfo
            v-for="wallet in recipientWallets"
            :key="wallet.address"
            :name="wallet.name"
            :isSelected="getStatusWallet(wallet)"
            :isMobile="wallet.isMobile"
            :address="wallet.address"
            :showMenu="false"
            class="wallet"
            @setWallet="setWallet(wallet)"
          />
        </div>

        <div v-else class="transfer-form">
          <div>
            <template v-if="step === 1">
              <button
                v-if="isTransfer"
                type="button"
                class="network-transfer-link"
                @click="$router.push({ name: 'CrossChain' })"
              >
                {{ $t('ux.transferNetworks') }} →
              </button>
              <InputWithIcon
                v-if="isTransfer"
                :value="syncedNetwork"
                class="row"
                icon="rotate"
                :placeholder="placeholderNetwork"
                :isActiveRotate="showSelectNetworkPopup"
                data-testid="transferNetwork"
                @click="toggleValue('showSelectNetworkPopup')"
              />

              <FInput
                v-else
                :value="syncedNetwork"
                class="row"
                size="big"
                :placeholder="placeholderNetwork"
                :readonly="true"
                data-testid="network"
              />

              <SelectInput
                class="row"
                text="assets.amount"
                :totalAmount="transferableAmount"
                :balanceUnavailable="balanceUnavailable"
                :value="syncedValue"
                :priceUnavailable="assetPrice === null"
                :asset="sendAssetName"
                :assetId="transferAssetId"
                :amount="syncedAmount"
                :isRotate="showSelectedAssetPopup"
                :disableSelection="lockRouteSelection"
                :showMax="true"
                :maxActive="isMaxAmount"
                @update:amount="updateAmount"
                @setMax="setMax"
                @togglePopupVisibility="toggleValue('showSelectedAssetPopup')"
              />

              <FInput
                v-if="isCrossChain && lockRouteSelection"
                :value="syncedDestNet"
                class="row"
                size="big"
                placeholder="assets.destNet"
                :readonly="true"
                data-testid="destNet"
              />

              <InputWithIcon
                v-else-if="isCrossChain"
                :value="syncedDestNet"
                class="row"
                icon="rotate"
                placeholder="assets.destNet"
                data-testid="destNet"
                :isActiveRotate="showDestNetPopup"
                @click="toggleValue('showDestNetPopup')"
              />

              <RecipientInput
                class="row"
                :value="syncedRecipient"
                :isError="isRecipientError"
                @update="updateRecipient"
              />

              <div class="activity-buttons row">
                <BadgeButton text="assets.history" data-testid="historyBtn" @click="toggleHistoryBookVisibility" />

                <BadgeButton text="common.paste" data-testid="pasteBtn" @click="paste" />

                <BadgeButton
                  v-if="showMyWalletsButton"
                  text="assets.myWallets"
                  data-testid="myWalletsBtn"
                  @click="toggleMyWalletsVisibility"
                />
              </div>

              <p v-if="pasteFailed" class="send-note" role="alert" data-testid="pasteFailed">
                {{ $t('assets.pasteFailed') }}
              </p>

              <template v-if="isTonTransfer">
                <FInput
                  class="row"
                  size="big"
                  :value="tonMemo"
                  placeholder="assets.tonMemo"
                  :isError="!!tonMemoProblem"
                  describedBy="ton-memo-hint"
                  data-testid="tonMemo"
                  @change="updateTonMemo"
                />
                <p id="ton-memo-hint" class="send-note" :role="tonMemoRequired ? 'alert' : undefined" data-testid="tonMemoHint">
                  {{ $t(tonMemoRequired ? 'assets.tonMemoRequiredHint' : 'assets.tonMemoHint') }}
                </p>
              </template>

              <p v-if="showGroupNetworkWarning" class="send-note" data-testid="sendGroupNetworkWarning">
                {{ $t('assets.sendGroupNetworkWarning', { symbol: sendAssetName?.toUpperCase(), network: originNet?.name ?? syncedNetwork }) }}
              </p>

              <p v-if="bitcoinRecipientHint" class="send-note" data-testid="bitcoinRecipientTypes">
                {{ $t('assets.bitcoinSupportedAddresses', { prefixes: bitcoinRecipientHint }) }}
              </p>

              <Alert v-if="isScamAddress" :message="scamMessage" headerText="common.warning" />

              <slot name="step1Warning"></slot>

              <InfoRow
                class="transfer-fee"
                :text="`assets.${isTransfer ? 'networkFee' : 'originalNetworkFee'}`"
                :value="canRetryFeeQuote ? $t('common.estimateFeeError') : syncedFeeCut"
                :price="canRetryFeeQuote ? '' : fiatFeeCut"
                :iconClasses="['origin-fee']"
                :isLoading="isFetchingFees"
                icon="info"
              />

              <InfoRow
                v-if="isCrossChain"
                class="transfer-fee"
                text="assets.crossChainFee"
                :value="destNetFeeCut"
                :price="destNetFiatFeeCut"
                :iconClasses="['cross-chain-fee']"
                icon="info"
              />

              <InfoRow
                v-if="isCrossChain && crossChainRuntimeMinimum"
                text="crossChainPage.minimum"
                :value="`${crossChainRuntimeMinimum} ${sendAssetName?.toUpperCase()}`"
              />

              <template v-if="isTransfer">
                <InfoRow
                  v-if="bitcoinQuote"
                  text="assets.bitcoinFeeRate"
                  :value="$t('assets.bitcoinFeeRateValue', { rate: $n(bitcoinQuote.feeRateSatPerVbyte, 'decimalPrecise') })"
                  data-testid="bitcoinFeeRate"
                />
                <p v-if="bitcoinQuote?.includesWrapped" class="send-note">{{ $t('assets.bitcoinRecoverySpend') }}</p>
                <InfoRow
                  v-if="solanaAccountCreationDeposit"
                  text="assets.solanaAccountCreation"
                  :value="`${$n(+solanaAccountCreationDeposit, 'decimalPrecise')} SOL`"
                  data-testid="solanaAccountCreation"
                />
                <p v-if="solanaAccountCreationDeposit" class="send-note">
                  {{ $t('assets.solanaAccountCreationHint', { asset: sendAssetName?.toUpperCase() }) }}
                </p>
                <p v-if="bitcoinAwaitingConfirmation" class="send-note" data-testid="bitcoinAwaitingConfirmation">
                  {{ $t('assets.bitcoinAwaitingConfirmation', { amount: bitcoinAwaitingConfirmation }) }}
                </p>
                <p v-if="bitcoinPreviousSendNote" class="send-note" data-testid="bitcoinPreviousSend">
                  {{ bitcoinPreviousSendNote }}
                </p>
              </template>

              <Tooltip text="assets.feeDescription" target=".origin-fee" placement="right" />
              <Tooltip text="assets.feeDescription" target=".cross-chain-fee" placement="right" />
            </template>

            <template v-else-if="step === 2">
              <slot name="step2"></slot>

              <div v-if="reviewedTonTx?.tonTransferPlan?.tonMemo" class="ton-memo" data-testid="tonMemoReview">
                <span>{{ $t('assets.tonMemoReview') }}</span>
                <strong><bdi>{{ reviewedTonTx.tonTransferPlan.tonMemo }}</bdi></strong>
              </div>

              <div v-if="reviewedTonTx?.tonTransferPlan?.kind === 'jetton'" class="send-note token-sources" data-testid="tonJettonReview">
                {{ $t('crossChainPage.asset') }}
                <bdi>{{ reviewedTonTx.tonTransferPlan.assetId }}</bdi>
                {{ $t('assets.walletAddress') }}
                <bdi>{{ reviewedTonTx.tonTransferPlan.wallet }}</bdi>
              </div>

              <p v-if="isTransfer && bitcoinQuote?.includesWrapped" class="send-note">{{ $t('assets.bitcoinRecoverySpend') }}</p>
              <InfoRow
                v-if="isTransfer && bitcoinQuote"
                text="assets.bitcoinFeeRate"
                :value="$t('assets.bitcoinFeeRateValue', { rate: $n(bitcoinQuote.feeRateSatPerVbyte, 'decimalPrecise') })"
              />
              <InfoRow
                v-if="isTransfer && solanaAccountCreationDeposit"
                text="assets.solanaAccountCreation"
                :value="`${$n(+solanaAccountCreationDeposit, 'decimalPrecise')} SOL`"
              />
            </template>

            <template v-if="isTransfer && solanaQuote">
              <p v-if="solanaQuote.tokenSourceLimitReached" class="send-note">{{ $t('assets.solanaSourceLimit') }}</p>
              <details
                v-if="syncedAmount && solanaQuote.tokenPlan && solanaQuote.tokenPlan.debits.length > 1"
                class="send-note token-sources"
                data-testid="solanaTokenSources"
              >
                <summary>{{ $t('assets.solanaSplitPayment', { accounts: solanaQuote.tokenPlan.debits.length }) }}</summary>
                <ul>
                  <li v-for="debit in solanaQuote.tokenPlan.debits" :key="debit.address">
                    <strong>{{ debit.amount }} {{ sendAssetName?.toUpperCase() }}</strong>
                    <bdi>{{ debit.address }}</bdi>
                  </li>
                </ul>
              </details>
            </template>
          </div>

          <FButton
            size="big"
            class="button"
            :disabled="buttonDisabled"
            :iconName="isFetchingFees ? 'loader' : ''"
            :iconType="isFetchingFees ? 'loading' : ''"
            :text="isFetchingFees ? '' : buttonText"
            data-testid="continueBtn"
            @click="handlerContinueButton"
          />
        </div>
      </Scroll>
    </AboveForm>

    <SelectPopup
      v-if="showSelectPopup"
      :placeholder="placeholderSelectPopup"
      verticalPlacement="top"
      class="transfer-select-popup"
      :value="selectPopupValue"
      :showBlur="false"
      :showBackground="false"
      :top="top"
      :left="left"
      :height="285"
      :options="options"
      @handlerFilter="handlerFilter"
      @toggleValue="toggleSelectedNetwork"
      @handlerClose="handlerCloseSelectPopup"
    />

    <ConfirmationPasswordPopup
      v-if="showConfirmationPasswordPopup"
      v-bind="submittedTransfer ?? confirmationDetails"
      @close="confirmationPasswordPopupClose"
    />

    <ExistentialPopup
      v-if="showExistentialPopup"
      @handlerClose="handlerCloseExistentialPopup"
      @handlerAccept="handlerAcceptExistentialPopup"
    />

    <WarningAddressPopup
      v-if="!isValidAddressByNetwork"
      @handlerAccept="formatAddress"
      @handlerClose="handlerCloseWarningAddressPopup"
    />
  </div>
</template>

<script lang="ts">
import { Address as TonAddress } from '@ton/core';
import { defineComponent } from 'vue';

import { APIItemState } from '@extension-base/api/types/networks';
import { getNativeAssetName, getSubstrateEvmAssetName } from '@extension-base/background/handlers/utils';
import { Reasons } from '@extension-base/services/scam-service/types';
import ConfirmationPasswordPopup from './ConfirmationPasswordPopup.vue';
import ExistentialPopup from './ExistentialPopup.vue';
import WarningAddressPopup from './WarningAddressPopup.vue';
import type {
  AccountJson,
  RequestCheckTransfer,
  RequestCheckCrossChain,
  ResponseBitcoinTransferQuote,
  ResponseSolanaTransferQuote,
  TonTransferPlan,
} from '@extension-base/background/types/types';
import { FPNumber } from '@/sora/number';
import EditAddressBook from '@/screens/wallet&asset/EditAddressBook.vue';
import HistoryBook from '@/screens/wallet&asset/HistoryBook.vue';
import RecipientInput from '@/screens/wallet&asset/RecipientInput.vue';
import BaseApi from '@/util/BaseApi';
import {
  calcTransferableSendMinusFee,
  findTransferAssetGroup,
  getTransferAssetOptions,
  getTransferAssetPrice,
  getTransferAssetOptionValue,
  isValidAmountAsset,
  getUtilityAsset,
  parseTransferAssetOptionValue,
} from '@/helpers/currencies';
import { isSameString, isTonNetwork, readClipboard } from '@/helpers';
import { isValidTonRecipient } from '@/helpers/recipientAddress';
import { formatTransferAmount } from '@/helpers/numbers';
import {
  VALID_SUBSTRATE_ADDRESS,
  VALID_ETHEREUM_ADDRESS,
  CHAIN_IDS,
  POPULAR_NETWORKS,
  FAVORITE_NETWORKS,
} from '@/consts/networks';
import {
  getCostOfAssets,
  getTransactionAddress,
  getTransferWalletRecipient,
  isTransferWalletRecipient,
} from '@/helpers/transfers';
import { ESTIMATE_FEE_ERROR, getTransferErrorLocaleKey, IROHA_RECIPIENT_FORMAT_KEYS } from '@/helpers/transferErrors';
import { withTimeout } from '@/util/endpointFailover';
import { checkTransfer, checkCrossChain, checkScamAddress } from '@/extension/messaging';
import WalletInfo from '@/screens/main/WalletInfo.vue';
import { isNetworkGroup } from '@/helpers/common';
import { isPopularNetwork } from '@/helpers/networkSelection';
import { IS_POPUP } from '@/consts/globalClient';
import { IS_EXTENSION } from '@/consts/global';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import { useSendKillSwitchStore } from '@/stores/sendKillSwitch';
import { createAssetKey, getCanonicalAssetId } from '@/portfolio/assetIdentity';
import { canonicalGroupIndexFor, canonicalGroupOf } from '@/portfolio/tokenGroups';
import { isNetworkTransferEnabled } from '@/util/releaseFeatures';
import { jettonUnits, tonWalletRaw } from '@/util/tonTransferPlan';
import { isTonMemo, tonMemoText } from '@/util/tonMemo';

// Keep the rate used to compute Max just long enough to quote the resulting transfer.
const MAX_RATE_HINT_MS = 60_000;
// The longest the form waits for a fee quote before it offers to ask again; past every limit the background applies.
const FEE_QUOTE_TIMEOUT_MS = 45_000;

function quoteWithin<T>(quote: Promise<T>): Promise<T> {
  return withTimeout(quote, FEE_QUOTE_TIMEOUT_MS, () => new Error('fee_quote_timeout'));
}

const VALID_BITCOIN_ADDRESS = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const VALID_BITCOIN_TESTNET_ADDRESS = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

export default defineComponent({
  name: 'TransferForm',
  components: {
    WalletInfo,
    HistoryBook,
    RecipientInput,
    EditAddressBook,
    ExistentialPopup,
    WarningAddressPopup,
    ConfirmationPasswordPopup,
  },
  props: {
    header: String,
    extrinsicType: String,
    isDisableBtn: { default: false },
    recipient: { default: '' },
    assetId: { type: String },
    selectedNetwork: { type: String },
    destinationNetwork: { type: String, default: '' },
    amount: { type: String },
    value: { type: String },
    partialFee: { type: String },
    destNetFee: { type: String, default: '0' },
    canonicalAssetKey: { type: String, default: '' },
    reviewedRouteId: { type: String, default: '' },
    reviewedRouteProviderId: { type: String, default: '' },
    lockRouteSelection: { type: Boolean, default: false },
  },
  data() {
    return {
      networksStore: useNetworksStore(),
      sendKillSwitchStore: useSendKillSwitchStore(),
      accountsStore: useAccountsStore(),
      timeoutSubscription: undefined as ReturnType<typeof setTimeout> | undefined,
      showSelectedAssetPopup: false,
      showSelectNetworkPopup: false,
      showDestNetPopup: false,
      showExistentialPopup: false,
      showConfirmationPasswordPopup: false,
      submittedTransfer: null,
      showMyWallets: false,
      showHistoryBook: false,
      showEditAddressBook: false,
      newAddress: '',
      filterValue: '',
      isFetchingFees: false,
      feeQuoteRevision: 0,
      estimateFeeError: false,
      estimateFeeErrorMessage: '',
      crossChainExecutionFingerprint: '',
      crossChainQuoteToken: '',
      crossChainRuntimeMinimum: '',
      bitcoinQuote: null as ResponseBitcoinTransferQuote | null,
      solanaQuote: null as ResponseSolanaTransferQuote | null,
      tonTransferPlan: null as TonTransferPlan | null,
      reviewedTonTx: null as RequestCheckTransfer | null,
      tonMemo: '',
      // The recipient of the quoted payment credits payments only by their memo, and none is entered.
      tonMemoRequired: false,
      maxRateHint: null as { key: string; at: number; bitcoinRate?: number; solanaPrice?: number } | null,
      // Max stays on until the amount is edited. Where Max is the balance less the fee, the amount follows each new
      // fee; an exact maximum the quote returned (Bitcoin, Solana) is kept as quoted.
      isMaxAmount: false,
      maxFollowsFee: false,
      // The amount Max last set from the fee a transfer was just quoted at; that quote already prices it.
      pricedMaxAmount: '',
      isScamAddress: false,
      recipientCheckRevision: 0,
      pasteRevision: 0,
      pasteFailed: false,
      scamInfo: null,
      step: 1,
    };
  },
  computed: {
    scamMessage() {
      const key =
        this.scamInfo?.reason === Reasons.Donation
          ? 'isDonationAddress'
          : this.scamInfo?.reason === Reasons.Exchange
            ? 'isExchangeAddress'
            : this.scamInfo?.reason === Reasons.Sanctions
              ? 'isSanctionsAddress'
              : 'isScamAddress';

      return {
        text: `assets.${key}`,
        localeProps: { asset: this.sendAssetName?.toUpperCase() },
      };
    },
    isRecipientError() {
      return this.syncedRecipient !== '' && !this.isValidRecipientAddress;
    },
    // A quote that failed for no specific reason (a node that did not answer, a lost background) can be asked again.
    canRetryFeeQuote() {
      return this.step === 1 && this.estimateFeeError && this.estimateFeeErrorMessage === ESTIMATE_FEE_ERROR;
    },
    recipientWallets() {
      const network = this.targetNetwork;
      if (!network) return [];
      return (this.accountsStore.accounts ?? []).filter((wallet) =>
        (this.isCrossChain || !wallet.active) && getTransferWalletRecipient(wallet, network)
      );
    },
    formHeader() {
      if (this.showEditAddressBook) return 'assets.addContact';

      if (this.showHistoryBook) return 'assets.chooseFromHistory';

      if (this.showMyWallets) return 'assets.wallets';

      return this.header;
    },
    showMyWalletsButton() {
      return this.recipientWallets.length !== 0;
    },
    isTransfer() {
      return this.extrinsicType === 'transfer';
    },
    isCrossChain() {
      return this.extrinsicType === 'crossChain';
    },
    originalNetworkUtilityAsset() {
      return this.utilityAsset?.symbol ?? '';
    },
    // The fee is paid in the network's utility asset: its own trusted price, or `null`.
    originalAssetPrice() {
      return getTransferAssetPrice(
        this.utilityAsset,
        this.originNet,
        this.networksStore.assetsPrice?.tokenPriceMap ?? {},
        ({ isUtility }) => Boolean(isUtility)
      );
    },
    syncedFeeCut() {
      const text = this.isTonNetwork ? `< ` : '';

      return `${text}${formatTransferAmount(this.syncedFee, this.$i18n?.locale)} ${this.originalNetworkUtilityAsset.toUpperCase()}`;
    },
    fiatFeeCut() {
      if (this.originalAssetPrice === null) return this.$t('portfolioPage.priceUnavailable');

      return `${this.accountsStore.fiatSymbol}${this.$n(+this.syncedFee * this.originalAssetPrice, 'price')}`;
    },
    destNetFeeCut() {
      return `${formatTransferAmount(this.syncedDestNetFee, this.$i18n?.locale)} ${this.sendAssetName?.toUpperCase()}`;
    },
    destNetFiatFeeCut() {
      if (this.assetPrice === null) return this.$t('portfolioPage.priceUnavailable');

      return `${this.accountsStore.fiatSymbol}${this.$n(+this.syncedDestNetFee * this.assetPrice, 'price')}`;
    },
    firstIcon() {
      return this.isTransfer ? this.syncedAssetId : this.syncedNetwork;
    },
    // An earlier Bitcoin send whose outcome is not settled: waiting in the mempool, so
    // nothing new is sent until it confirms, or unknown, so its coins are reused.
    bitcoinPreviousSendNote() {
      const previous = this.bitcoinQuote?.previousSend;

      if (!previous) return '';

      const shorten = (value: string | undefined, tail: number) =>
        value && value.length > 20 ? `${value.slice(0, 8)}…${value.slice(-tail)}` : value ?? '—';
      const details = {
        amount: previous.amount ? `${previous.amount} BTC` : '—',
        recipient: shorten(previous.recipient, 6),
        txid: shorten(previous.txid, 8),
      };

      if (previous.inMempool) return this.$t('assets.bitcoinPreviousSendOnNetwork', details);
      if (this.bitcoinQuote?.pendingPreviousSend) return this.$t('assets.bitcoinPreviousSendReused', details);

      return '';
    },
    placeholderSelectPopup() {
      return this.showSelectedAssetPopup ? 'common.searchAmongAssets' : 'common.searchNetwork';
    },
    // The trusted price of exactly the asset being sent (the portfolio's decision), or `null`: it then has no fiat value.
    assetPrice() {
      return getTransferAssetPrice(this.currency, this.originNet, this.networksStore.assetsPrice?.tokenPriceMap ?? {});
    },
    // What the amount's fiat value depends on. A new asset is left out: `updateSelectedNetwork` clears its amount.
    amountPricing(): [string | undefined, number | null] {
      return [this.syncedAssetId, this.assetPrice];
    },
    placeholderNetwork() {
      return this.isTransfer ? 'assets.network' : 'assets.originNet';
    },
    showSelectPopup() {
      return this.showSelectedAssetPopup || this.showSelectNetworkPopup || this.showDestNetPopup;
    },
    targetNetwork() {
      return this.isTransfer ? this.syncedNetwork : this.syncedDestNet;
    },
    pasteContext() {
      return [
        this.accountsStore.selectedWallet.address, this.syncedNetwork, this.syncedDestNet, this.syncedAssetId,
        this.syncedRecipient, this.step, this.showHistoryBook, this.showMyWallets, this.showExistentialPopup,
      ];
    },
    recipientToCheck() {
      if (!this.syncedRecipient || !this.targetNetwork || !this.isValidRecipientAddress || !this.isValidAddressByNetwork)
        return null;

      return { address: this.syncedRecipient, network: this.targetNetwork };
    },
    isValidAddressByNetwork() {
      if (!this.isValidRecipientAddress || this.syncedNetwork === '') return true;
      if (this.isTonNetwork) return true; // The TON address check already covers the test-only flag.

      return BaseApi.validateAddressByNetwork(this.syncedRecipient, this.targetNetwork);
    },
    top() {
      if (!IS_EXTENSION) return 120;

      if (this.showSelectedAssetPopup) return 220;

      if (this.showSelectNetworkPopup) return 150;

      return IS_POPUP ? 42 : 332;
    },
    left() {
      if (!IS_EXTENSION) return 0;

      if (this.showSelectedAssetPopup || (this.showDestNetPopup && IS_POPUP)) return 160;

      return -160;
    },
    selectPopupValue() {
      if (this.showSelectedAssetPopup) {
        const network = this.networksStore.getNetwork(this.syncedNetwork)?.name ?? this.syncedNetwork;

        return getTransferAssetOptionValue(this.transferAssetId, network);
      }

      if (this.showSelectNetworkPopup) return this.syncedNetwork;

      return this.syncedDestNet;
    },
    showBackIcon() {
      return this.step === 2 || this.showHistoryBook || this.showMyWallets || this.showEditAddressBook;
    },
    buttonText() {
      if (!navigator.onLine) return 'common.offlineStatus';

      if (this.isBitcoinTransferDisabled) {
        return BaseApi.isSolanaNetwork(this.syncedNetwork) ? 'common.featureOff' : this.originNet?.ecosystem === 'iroha' ? 'assets.irohaTransfersDisabled' : 'assets.bitcoinTransfersDisabled';
      }

      if (!this.currency) return '';

      if (this.step === 2) {
        if (this.isTransfer) return 'assets.sendButtonText';

        return 'common.confirm';
      }

      if (this.tonMemoProblem) return this.tonMemoProblem;

      if (this.canRetryFeeQuote) return 'ux.retry';

      if (this.estimateFeeError) return this.estimateFeeErrorMessage || ESTIMATE_FEE_ERROR;

      if (this.isSameAddress) return 'assets.isSameAddress';

      if (!this.isValidRecipientAddress && this.syncedRecipient !== '') {
        return IROHA_RECIPIENT_FORMAT_KEYS[BaseApi.irohaAddressFormat(this.syncedRecipient, this.targetNetwork) ?? ''] ?? 'assets.incorrectAddress';
      }

      // An unknown balance is not an insufficient one: the amount check below would read it as 0.
      if (this.balanceUnavailable || this.utilityBalanceUnavailable) return 'assets.balanceNotLoaded';

      if (!this.isValidSendAsset)
        return { text: 'assets.insufficientBalance', localeProps: { asset: this.sendAssetName?.toUpperCase() } };

      if (!this.isValidTransferByUtility)
        return { text: 'assets.insufficientBalance', localeProps: { asset: this.originalNetworkUtilityAsset.toUpperCase() } };

      return 'common.continue';
    },
    utilityAsset() {
      return getUtilityAsset(this.accountsStore.balances, this.syncedNetwork);
    },
    utilityBalance() {
      return this.utilityAsset?.balances.find(({ isUtility, name }) => isUtility && isSameString(name, this.syncedNetwork));
    },
    utilityBalanceUnavailable() {
      return !!this.currencyBalance && !this.currencyBalance.isUtility && this.utilityBalance?.transferable == null;
    },
    isTonNetwork() {
      return isTonNetwork(this.syncedNetwork);
    },
    isTonTransfer() {
      return this.isTransfer && this.isTonNetwork;
    },
    tonMemoProblem() {
      if (!this.isTonTransfer) return '';
      if (!isTonMemo(tonMemoText(this.tonMemo))) return 'assets.tonMemoTooLong';

      return this.tonMemoRequired ? 'assets.tonMemoRequired' : '';
    },
    tonBalance() {
      if (!this.isTonTransfer) return;

      const rows = (this.accountsStore.balances ?? []).flatMap(({ balances }) =>
        balances.filter(({ name, id }) => isSameString(name, this.syncedNetwork) && id === this.syncedAssetId)
      );

      return rows.length === 1 && rows[0] === this.currencyBalance ? rows[0] : undefined;
    },
    // A balance subscription replaces whole snapshots. Invalidate only when the identity,
    // display or scale of the selected TON balance changes, even if the amount stays fixed.
    evmAssetKey() {
      if (!this.isTransfer || this.originNet?.ecosystem !== 'ethereum') return '';
      const row = this.currencyBalance;

      return JSON.stringify([this.originNet.chainId, row?.id, row?.precision, !!row?.isUtility]);
    },
    tonAssetKey() {
      if (!this.isTonTransfer) return '';

      const row = this.tonBalance;
      const native = this.originNet?.assets?.[0];

      return JSON.stringify([
        this.originNet?.name, this.originNet?.ecosystem, native?.id, native?.isUtility, native?.precision,
        this.currency?.symbol, this.currency?.relayChain, row?.type === 'jetton' ? row.state : undefined,
        row?.id, row?.type, row?.symbol, row?.address, row?.precision, row?.isUtility,
        row?.walletAddress !== undefined, tonWalletRaw(row?.walletAddress),
      ]);
    },
    tonReviewInvalid() {
      if (this.step !== 2 || (!this.isTonTransfer && !this.reviewedTonTx)) return false;

      return !this.isTonTransfer || !this.tonTransferPlan || this.reviewedTonTx?.tonTransferPlan !== this.tonTransferPlan ||
        !this.matchesTonPlan(this.tonTransferPlan, this.syncedFee);
    },
    buttonDisabled() {
      if (this.isDisableBtn) return true;

      if (this.isBitcoinTransferDisabled) return true;

      if (this.isFetchingFees || !navigator.onLine) return true;

      if (this.tonMemoProblem) return true;

      if (this.estimateFeeError) return !this.canRetryFeeQuote;

      if (this.balanceUnavailable || this.utilityBalanceUnavailable) return true;

      if (this.tonReviewInvalid || (this.isTonTransfer && !this.matchesTonPlan(this.tonTransferPlan, this.syncedFee))) return true;

      return !this.isAllFieldsCorrect || +this.syncedAmount === 0 || this.syncedFee === '';
    },
    isAllFieldsCorrect() {
      if (!this.currency || this.isBitcoinTransferDisabled) return false;

      return (
        !!this.syncedAssetId &&
        !!this.syncedNetwork &&
        !!this.syncedAmount &&
        this.isValidSendAsset &&
        this.isValidTransferByUtility &&
        this.isValidRecipientAddress
      );
    },
    isSameAddress() {
      if (this.isTonNetwork) {
        try {
          const primary = this.accountsStore.selectedWallet.address;
          const account = this.accountsStore.accounts?.find(({ address }) => address === primary);
          const own = account?.tonAddress || this.accountsStore.selectedWallet.tonAddress || primary;
          return TonAddress.parse(own).equals(TonAddress.parse(this.syncedRecipient));
        } catch {
          return false;
        }
      }

      // для CrossChain транзакций эта проверка не нужна, поэтому всегда возвращаем false
      if (this.isCrossChain) return false;

      return BaseApi.isSameAddress(this.accountsStore.selectedWallet, this.syncedRecipient, this.syncedNetwork);
    },
    isBitcoinTransferDisabled() {
      if (!this.isTransfer) return false;

      return !this.isTransferEnabled(this.networksStore.getNetwork(this.syncedNetwork));
    },
    isValidRecipientAddress() {
      if (!this.syncedRecipient || this.isSameAddress) return false;

      if (this.isTonNetwork) return isValidTonRecipient(this.syncedRecipient, this.syncedNetwork);

      if (this.isCrossChain && this.syncedDestNet === '') return false;

      return BaseApi.validateAddress(this.syncedRecipient, this.targetNetwork);
    },
    currency() {
      if (this.canonicalAssetKey) {
        return this.accountsStore.balances?.find(({ balances }) =>
          balances.some((balance) => {
            if (!isSameString(balance.name, this.syncedNetwork)) return false;

            const network = this.networksStore.getNetwork(balance.name);
            if (!network) return false;

            return (
              createAssetKey({
                ecosystem: String(network.ecosystem ?? balance.relayChain ?? 'unknown'),
                chainId: String(network.chainId || network.name),
                assetId: getCanonicalAssetId(balance),
              }) === this.canonicalAssetKey
            );
          })
        );
      }

      return findTransferAssetGroup(this.accountsStore.balances, this.syncedAssetId, this.syncedNetwork);
    },
    currencyBalance() {
      return this.currency?.balances.find(({ name }) => isSameString(name, this.syncedNetwork));
    },
    transferAssetId() {
      // The route may carry a group or canonical id; the background resolves registry ids.
      return this.currencyBalance?.id ?? this.syncedAssetId;
    },
    transferableAmount() {
      // Bitcoin can send only confirmed coins worth more than their fee.
      if (this.isTransfer && this.bitcoinQuote) return +this.bitcoinQuote.spendable;

      return +(this.currencyBalance?.transferable ?? 0);
    },
    // The last update failed with no amount confirmed before: what can be sent is unknown, not 0.
    balanceUnavailable(): boolean {
      const balance = this.currencyBalance;

      return (
        balance?.state === APIItemState.ERROR &&
        [balance.transferable, balance.total, balance.free].every((value) => value === undefined || value === null)
      );
    },
    isQuotedTransferNetwork() {
      return this.isTransfer && (BaseApi.isBitcoinNetwork(this.syncedNetwork) || BaseApi.isSolanaNetwork(this.syncedNetwork));
    },
    bitcoinRecipientHint() {
      if (!this.isTransfer || !BaseApi.isBitcoinNetwork(this.syncedNetwork)) return '';

      return BaseApi.validateAddress(VALID_BITCOIN_TESTNET_ADDRESS, this.syncedNetwork)
        ? 'm, n, 2, tb1q, tb1p'
        : '1, 3, bc1q, bc1p';
    },
    bitcoinAwaitingConfirmation() {
      const amount = this.bitcoinQuote?.awaitingConfirmation;

      return amount && +amount > 0 ? `${this.$n(+amount, 'decimalPrecise')} BTC` : '';
    },
    options() {
      const filter = this.filterValue.trim().toLowerCase();

      let options: { name: string; value: string; icon: string | undefined }[] = [];

      if (this.showSelectedAssetPopup) options = this.optionsAssets;
      else if (this.showSelectNetworkPopup) options = this.optionsNetworks;
      else if (this.showDestNetPopup) options = this.optionsDestNet;

      return options.filter(({ name }) => name.toLowerCase().includes(filter));
    },
    isSelectedNetworkGroup() {
      return isNetworkGroup(this.accountsStore.selectedNetwork);
    },
    assetWithActiveNetworks() {
      const result = this.accountsStore.balances.filter(({ balances }) => {
        const prepBalances = balances ?? [];

        return prepBalances.some(({ name }) => {
          const network = this.networksStore.getNetwork(name);
          const { active, favorite } = network;

          if (!active || !this.isTransferEnabled(this.networksStore.getNetwork(name))) return false;

          if (this.isSelectedNetworkGroup) {
            if (this.accountsStore.selectedNetwork === POPULAR_NETWORKS && isPopularNetwork(network)) return true;

            const isNetworkInFavorites = favorite.some((el) => el === this.accountsStore.selectedWallet.address);

            if (this.accountsStore.selectedNetwork === FAVORITE_NETWORKS && isNetworkInFavorites) return true;
          }

          return isSameString(this.accountsStore.selectedNetwork, name);
        });
      });

      return result;
    },
    optionsAssets() {
      if (this.lockRouteSelection) {
        return this.currency
          ? getTransferAssetOptions([this.currency], this.networksStore.getNetwork, {
              isNetworkAvailable: ({ name }) => isSameString(name, this.syncedNetwork),
            })
          : [];
      }

      const prices = this.networksStore.assetsPrice?.tokenPriceMap ?? {};

      if (this.isTransfer) {
        return getTransferAssetOptions(this.accountsStore.balances, this.networksStore.getNetwork, {
          prices,
          isNetworkAvailable: (network) => network.active && this.isTransferEnabled(network),
        });
      }

      const { xcm, parentId } = this.networksStore.networks.find(
        ({ name }) => name.toLowerCase() === this.syncedNetwork.toLowerCase()
      )!;
      const relay = (CHAIN_IDS[parentId!] ?? this.syncedNetwork).toLowerCase();

      const balances = this.accountsStore.balances.filter(({ symbol, relayChain }) => {
        if (relayChain.toLowerCase() !== relay) return false;

        return xcm?.availableAssets.some(({ symbol: _symbol }) => {
          const assetName = getSubstrateEvmAssetName(_symbol, this.syncedNetwork);

          return isSameString(assetName, symbol);
        });
      });

      // The origin network is chosen separately, so a cross-chain asset option never switches it.
      return getTransferAssetOptions(balances, this.networksStore.getNetwork, {
        prices,
        isNetworkAvailable: ({ name }) => isSameString(name, this.syncedNetwork),
      });
    },
    // The approved token group of the asset being sent (portfolio contract §7), matched by (chainId, assetId).
    canonicalGroup() {
      const index = canonicalGroupIndexFor(this.networksStore.allNetworks ?? []);

      return canonicalGroupOf(index, this.originNet, this.currencyBalance?.id ?? this.syncedAssetId);
    },
    // Each network of the group as `network name → registry id there`, for the networks this wallet can send on.
    groupNetworkAssets() {
      const members = new Map<string, string>();
      const group = this.canonicalGroup?.group;
      if (!group) return members;

      group.members.forEach(({ networkName, assetId }) => {
        const holds = this.accountsStore.balances.some(({ balances }) =>
          balances.some((balance) => isSameString(balance.name, networkName) && isSameString(balance.id, assetId))
        );

        if (holds && !members.has(networkName)) members.set(networkName, assetId);
      });

      return members;
    },
    optionsNetworks() {
      // used only for transfer
      // The asset's own network, plus the other networks of its approved token group: DOT on Polkadot, Polkadot
      // AssetHub and the parachains that hold reserve-backed DOT. Never by symbol, and never a bridged look-alike.
      const currentId = this.currencyBalance?.id ?? this.currency?.balances[0]?.id ?? this.syncedAssetId;
      const candidates = [
        ...this.accountsStore.balances.flatMap(({ balances }) =>
          balances.filter(({ id, name }) => isSameString(id, currentId) && isSameString(name, this.syncedNetwork))
        ),
        ...this.accountsStore.balances.flatMap(({ balances }) =>
          balances.filter(({ id, name }) =>
            [...this.groupNetworkAssets].some(
              ([networkName, assetId]) => isSameString(name, networkName) && isSameString(id, assetId)
            )
          )
        ),
      ];
      const networkNames = new Set<string>();

      return candidates.flatMap(({ name, icon }) => {
        const network = this.networksStore.getNetwork(name);

        if (!network?.active || !this.isTransferEnabled(network) || networkNames.has(network.name)) return [];

        networkNames.add(network.name);

        return [{ name: network.name, value: network.name, icon }];
      });
    },
    // Several networks carry this token: say which one this send uses, before the recipient is checked.
    showGroupNetworkWarning() {
      return this.isTransfer && this.groupNetworkAssets.size > 1 && this.syncedNetwork !== '';
    },
    originNet() {
      return this.networksStore.getNetwork(this.syncedNetwork);
    },
    optionsDestNet() {
      // used only for crossChain
      if (this.isTransfer || !this.sendAssetName) return [];

      if (this.lockRouteSelection) {
        const network = this.networksStore.getNetwork(this.syncedDestNet);

        return network ? [{ name: network.name, value: network.name, icon: network.icon }] : [];
      }

      const asset = getNativeAssetName(this.sendAssetName);

      return this.originNet.xcm!.availableDestinations.flatMap(({ assets, chainId }) => {
        if (!assets.some(({ symbol }) => symbol.toLowerCase() === asset)) return [];

        const { name, icon } = this.networksStore.getNetwork(chainId);

        return {
          name: name,
          value: name,
          icon,
        };
      });
    },
    sendAssetName() {
      return getNativeAssetName(this.currency?.symbol);
    },
    isValidSendAsset() {
      return isValidAmountAsset(
        this.currency,
        this.syncedNetwork,
        this.syncedFee ?? '0',
        this.syncedAmount,
        this.isCrossChain, // проверяем ED для crossChain транзакций
        this.syncedDestNetFee ?? '0'
      );
    },
    isValidTransferByUtility() {
      if (this.syncedFee === '') return false;

      // isValidSendAsset already subtracts the fee for a native send. A token can share the native symbol.
      if (this.currencyBalance?.isUtility) return true;

      const balance = this.utilityBalance;
      if (balance?.transferable == null) return false;

      const { precision, existentialDeposit, transferable } = balance;
      const fee = new FPNumber(this.syncedFee, precision);
      const required = this.isCrossChain
        ? fee.add(FPNumber.fromCodecValue(existentialDeposit ?? '0', precision).mul(new FPNumber('1.1', precision)))
        : fee;

      return new FPNumber(transferable, precision).gte(required);
    },
    // A Substrate transfer may leave the sender below the existential deposit: the chain then removes the account and
    // burns what is left on it. Max leaves nothing, and a deposit not loaded or 0 asks for no check.
    leavesDustBelowExistentialDeposit() {
      const balance = this.currencyBalance;

      if (!this.isTransfer || this.originNet?.ecosystem !== 'substrate' || !balance) return false;

      // A token has its own minimum (ORML existential deposit, Asset Hub min balance): a token balance left below it
      // is removed in the same way. The fee is paid in the network's own token, so only a native send counts it.
      const precision = balance.precision;
      const existentialDeposit = FPNumber.fromCodecValue(balance.existentialDeposit ?? '0', precision);
      const left = new FPNumber(balance.transferable ?? '0', precision)
        .sub(new FPNumber(this.syncedAmount || '0', precision))
        .sub(new FPNumber(balance.isUtility ? this.syncedFee || '0' : '0', precision));

      return existentialDeposit.isGtZero() && left.isGtZero() && left.lt(existentialDeposit);
    },
    solanaAccountCreationDeposit() {
      const deposit = this.solanaQuote?.accountCreationDeposit;

      return deposit && +deposit > 0 ? deposit : '';
    },
    transactionAddress() {
      return getTransactionAddress(this.accountsStore.selectedWallet, this.syncedNetwork);
    },
    confirmationDetails() {
      return {
        currency: this.currency,
        amount: this.syncedAmount,
        value: this.syncedValue,
        priceUnavailable: this.assetPrice === null,
        firstIcon: this.firstIcon,
        secondIcon: this.syncedDestNet,
        extrinsicType: this.extrinsicType,
        tx: this.tx,
      };
    },
    tx() {
      const baseRequest = {
        to: this.syncedRecipient,
        from: this.transactionAddress,
        relayChain: this.currency?.relayChain,
        assetId: this.transferAssetId,
        amount: this.syncedAmount,
      };

      if (this.isTransfer)
        return {
          ...baseRequest,
          networkKey: this.syncedNetwork,
          approvedMaxFee: this.syncedFee,
          ...(this.originNet?.ecosystem === 'ethereum' && this.currencyBalance ? {
            approvedEvmAsset: {
              chainId: this.originNet.chainId,
              id: this.currencyBalance.id,
              precision: this.currencyBalance.precision,
              isUtility: !!this.currencyBalance.isUtility,
            },
          } : {}),
          // A universal wallet sends from its TON account. The background checks the address shown here.
          ...(this.isTonNetwork && !this.accountsStore.selectedWallet.isTon ? {
            tonSender: this.accountsStore.selectedWallet.tonAddress,
          } : {}),
          // The send pays the fee rate and priority fee the user reviewed.
          bitcoinFeeRateSatPerVbyte: this.bitcoinQuote?.feeRateSatPerVbyte,
          bitcoinIncludeWrapped: this.bitcoinQuote?.includesWrapped,
          solanaComputeUnitPriceMicroLamports: this.solanaQuote?.computeUnitPriceMicroLamports,
          solanaTokenPlan: this.solanaQuote?.tokenPlan,
          ...(this.isTonTransfer && tonMemoText(this.tonMemo) ? { tonMemo: tonMemoText(this.tonMemo) } : {}),
          ...(this.isTonTransfer && this.tonTransferPlan ? { tonTransferPlan: this.tonTransferPlan } : {}),
        } as RequestCheckTransfer;

      return {
        ...baseRequest,
        originNet: this.syncedNetwork,
        destinationNet: this.syncedDestNet,
        assetKey: this.canonicalAssetKey,
        routeId: this.reviewedRouteId,
        routeProviderId: this.reviewedRouteProviderId,
        expectedOriginFee: this.syncedFee,
        expectedDestinationFee: this.syncedDestNetFee,
        expectedExecutionFingerprint: this.crossChainExecutionFingerprint,
        quoteToken: this.crossChainQuoteToken,
      } as RequestCheckCrossChain;
    },
    syncedRecipient: {
      get() {
        return this.recipient;
      },
      set(value) {
        this.$emit('update:recipient', value);
      },
    },
    syncedAssetId: {
      get() {
        return this.assetId;
      },
      set(value) {
        this.$emit('update:assetId', value);
      },
    },
    syncedNetwork: {
      get() {
        return this.selectedNetwork;
      },
      set(value) {
        this.$emit('update:selectedNetwork', value);
      },
    },
    syncedDestNet: {
      get() {
        return this.destinationNetwork;
      },
      set(value) {
        this.$emit('update:destinationNetwork', value);
      },
    },
    syncedAmount: {
      get() {
        return this.amount;
      },
      set(value) {
        this.$emit('update:amount', value);
      },
    },
    syncedValue: {
      get() {
        return this.value;
      },
      set(value) {
        this.$emit('update:value', value);
      },
    },
    syncedFee: {
      get() {
        return this.partialFee;
      },
      set(value) {
        this.$emit('update:partialFee', value);
      },
    },
    syncedDestNetFee: {
      get() {
        return this.destNetFee;
      },
      set(value) {
        this.$emit('update:destNetFee', value);
      },
    },
  },
  watch: {
    // A price that arrives, changes or goes (or another network's price for the same asset) re-prices the amount, so
    // a value is never left at $0 or at a price the asset no longer has.
    amountPricing(
      [assetId, price]: [string | undefined, number | null],
      [previousAssetId, previousPrice]: [string | undefined, number | null]
    ) {
      if (assetId !== previousAssetId || price === previousPrice) return;

      this.syncedValue = price === null || !this.syncedAmount ? '' : getCostOfAssets(this.syncedAmount, price).toString();
    },
    transactionAddress: ['clearMaxAmount', 'calculateFee'],
    tonAssetKey: 'calculateFee',
    evmAssetKey: 'calculateFee',
    tonReviewInvalid(invalid: boolean) {
      if (invalid) this.calculateFee();
    },
    syncedRecipient: 'calculateFee',
    showMyWalletsButton(available: boolean) {
      if (!available) this.showMyWallets = false;
    },
    pasteContext() {
      this.pasteRevision += 1;
      this.pasteFailed = false;
    },
    recipientToCheck: { handler: 'checkScam', immediate: true },
    showSelectedAssetPopup: 'resetAssetPopupVisible',
    showSelectNetworkPopup: 'resetOriginPopupVisible',
    showDestNetPopup: 'resetDestPopupVisible',
    syncedNetwork: ['clearMaxAmount', 'resetDestNetwork', 'calculateFee'],
    syncedAssetId: ['updateSelectedNetwork', 'calculateFee'],
    transferAssetId: 'calculateFee',
    canonicalAssetKey: 'calculateFee',
    reviewedRouteId: 'calculateFee',
    reviewedRouteProviderId: 'calculateFee',
    syncedDestNet: ['clearRecipient', 'calculateFee'],
    syncedAmount: 'onAmountChange',
    transferableAmount: 'onTransferableChange',
    isAllFieldsCorrect(valid: boolean) {
      if (!valid) this.resetReview();
    },
    leavesDustBelowExistentialDeposit(leavesDust: boolean) {
      if (leavesDust) this.resetReview();
      else this.showExistentialPopup = false;
    },
  },
  created() {
    this.calculateEstimates();
  },
  beforeUnmount() {
    clearTimeout(this.timeoutSubscription);
    this.feeQuoteRevision += 1;
    this.recipientCheckRevision += 1;
    this.pasteRevision += 1;
  },
  methods: {
    isTransferEnabled(network: Parameters<typeof isNetworkTransferEnabled>[0]) {
      return isNetworkTransferEnabled(network, this.sendKillSwitchStore.vetoes);
    },
    async checkScam() {
      const revision = ++this.recipientCheckRevision;
      this.isScamAddress = false;
      this.scamInfo = null;
      if (!this.recipientToCheck) return;

      const result = await checkScamAddress(this.recipientToCheck).catch(() => null);
      if (!result || revision !== this.recipientCheckRevision) return;

      this.isScamAddress = result.value;
      this.scamInfo = result.info;
      if (result.value) this.resetReview();
    },
    resetAssetPopupVisible(newValue: string) {
      if (newValue) {
        this.showSelectNetworkPopup = false;
        this.showDestNetPopup = false;
        this.filterValue = '';
      }
    },
    resetOriginPopupVisible(newValue: string) {
      if (newValue) {
        this.showSelectedAssetPopup = false;
        this.showDestNetPopup = false;
        this.filterValue = '';
      }
    },
    resetDestPopupVisible(newValue: string) {
      if (newValue) {
        this.showSelectedAssetPopup = false;
        this.showSelectNetworkPopup = false;
        this.filterValue = '';
      }
    },
    resetDestNetwork(newValue: string, prevValue: string) {
      if (newValue.toLowerCase() === this.syncedDestNet.toLowerCase()) this.syncedDestNet = prevValue;
    },
    updateSelectedNetwork() {
      this.clearMaxAmount();
      this.syncedAmount = '';
      this.syncedDestNet = this.optionsDestNet?.[0]?.value ?? '';
      this.syncedValue = '';

      if (!this.isTransfer) return;

      // An asset option already names its network; keep it while that network still offers the asset.
      if (this.optionsNetworks.some(({ value }) => isSameString(value, this.syncedNetwork))) return;

      this.syncedNetwork = this.optionsNetworks?.[0]?.value ?? '';
    },
    async clearRecipient() {
      this.$nextTick(() => {
        if (!this.isValidRecipientAddress) this.setRecipient();
      });
    },
    matchesTonPlan(plan: TonTransferPlan | null, fee: string): boolean {
      const row = this.tonBalance;
      const native = this.originNet?.assets?.[0];
      if (!plan || !row || !native?.isUtility || !native.id || native.precision !== 9 || !fee || !this.isValidRecipientAddress ||
        this.originNet.ecosystem !== 'ton' || !isSameString(this.originNet.name, this.syncedNetwork) ||
        (row.address !== undefined && row.address !== plan.account) ||
        plan.networkKey !== this.syncedNetwork || plan.from !== this.transactionAddress || plan.account !== plan.from ||
        plan.to !== this.syncedRecipient || plan.amount !== this.syncedAmount || plan.fee !== fee ||
        plan.assetId !== this.syncedAssetId || plan.assetId !== row.id || plan.precision !== row.precision ||
        plan.nativeId !== native.id || plan.tonMemo !== tonMemoText(this.tonMemo)) return false;

      if (row.id === native.id) {
        if (plan.kind !== 'native' || !row.isUtility || (row.type !== 'normal' && row.type !== 'ton') ||
          row.precision !== 9 || row.walletAddress !== undefined || plan.wallet !== null) return false;
      } else if (plan.kind !== 'jetton' || row.type !== 'jetton' || row.state !== APIItemState.READY ||
        row.isUtility || row.address !== plan.account ||
        !plan.wallet || plan.wallet !== tonWalletRaw(row.walletAddress)) return false;

      try {
        if (plan.kind === 'jetton' && TonAddress.parse(row.id).toString() !== row.id) return false;
        const units = jettonUnits(plan.amount, row.precision);

        return units > 0n && units < (1n << 120n) && plan.units === units.toString();
      } catch {
        return false;
      }
    },
    calculateFee() {
      this.resetReview();
      this.feeQuoteRevision += 1;
      this.syncedFee = '';
      this.syncedDestNetFee = '';
      this.crossChainExecutionFingerprint = '';
      this.bitcoinQuote = null;
      this.solanaQuote = null;
      this.tonTransferPlan = null;
      this.tonMemoRequired = false;
      this.crossChainQuoteToken = '';
      if (this.crossChainRuntimeMinimum) {
        this.crossChainRuntimeMinimum = '';
        this.$emit('update:runtimeMinimum', '');
      }
      clearTimeout(this.timeoutSubscription);

      // Nothing is quoted without an asset or while sends are off, so nothing may show as loading.
      if (!this.currency || this.isBitcoinTransferDisabled) {
        this.isFetchingFees = false;

        return;
      }

      this.isFetchingFees = true;
      this.timeoutSubscription = setTimeout(() => {
        // A different recipient can change Bitcoin output size or require a Solana account deposit.
        // Recompute Max first, then quote the exact amount it fills in.
        if (this.isMaxAmount && this.maxRateHint && this.maxRateHint.key !== this.feeQuoteRequestKey())
          return this.setMax();

        return this.calculateEstimates();
      }, 2000);
    },
    onAmountChange(amount: string) {
      // Quoting it again would move the fee again where the base fee changes every block, and Max would never settle.
      if (this.isMaxAmount && amount === this.pricedMaxAmount) return;

      this.calculateFee();
    },
    onTransferableChange() {
      if (this.isMaxAmount && this.maxFollowsFee && this.syncedFee !== '') this.followMaxAmount(this.syncedFee);
    },
    /**
     * Keeps a Max amount at the whole balance less the latest fee, so a fee that moved between quotes never turns it
     * into a shortfall. A changed amount is quoted again, like any other amount, unless the quote it follows prices it.
     */
    followMaxAmount(fee: string, priced = false) {
      const amount = this.calcTransferableSendMinusFee(fee).toString();

      if (amount === this.syncedAmount) return;

      this.pricedMaxAmount = priced ? amount : '';
      this.syncedAmount = amount;
      this.syncedValue = this.assetPrice === null ? '' : getCostOfAssets(amount, this.assetPrice).toString();
    },
    clearMaxAmount() {
      this.isMaxAmount = false;
      this.maxFollowsFee = false;
      this.pricedMaxAmount = '';
      this.maxRateHint = null;
    },
    async calculateEstimates() {
      if (!this.currency || this.isBitcoinTransferDisabled) {
        this.isFetchingFees = false;

        return;
      }
      const revision = ++this.feeQuoteRevision;
      const requestKey = this.feeQuoteRequestKey();

      this.tonTransferPlan = null;
      this.isFetchingFees = true;
      this.estimateFeeError = false;
      this.estimateFeeErrorMessage = '';

      try {
        const { estimateFee, destEstimateFee, minimum, executionFingerprint, quoteToken, errors, bitcoin, solana, tonTransferPlan, tonMemoRequired } = await this.verifyTx();
        if (revision !== this.feeQuoteRevision || requestKey !== this.feeQuoteRequestKey()) return;
        const transferError = errors?.[0];

        this.bitcoinQuote = bitcoin ?? null;
        this.solanaQuote = solana ?? null;
        this.tonMemoRequired = this.isTonTransfer && this.isValidRecipientAddress && tonMemoRequired === true;

        if (transferError) {
          this.estimateFeeError = true;
          this.estimateFeeErrorMessage = getTransferErrorLocaleKey(transferError.message);
        } else if (this.isTonTransfer && this.isValidRecipientAddress && +this.syncedAmount > 0) {
          if (this.matchesTonPlan(tonTransferPlan, estimateFee)) this.tonTransferPlan = Object.freeze({ ...tonTransferPlan });
          else {
            this.estimateFeeError = true;
            this.estimateFeeErrorMessage = ESTIMATE_FEE_ERROR;
          }
        }

        this.syncedFee = estimateFee ?? '';
        this.syncedDestNetFee = destEstimateFee ?? '';
        this.crossChainExecutionFingerprint = executionFingerprint ?? '';
        this.crossChainQuoteToken = quoteToken ?? '';
        this.crossChainRuntimeMinimum = minimum ?? '';
        this.$emit('update:runtimeMinimum', this.crossChainRuntimeMinimum);

        // TON and cross-chain approvals bind one exact amount, even when the fee itself stays constant.
        if (!transferError && this.isMaxAmount && this.maxFollowsFee && estimateFee)
          this.followMaxAmount(estimateFee, this.isTransfer && !this.isTonTransfer);
      } catch {
        if (revision !== this.feeQuoteRevision || requestKey !== this.feeQuoteRequestKey()) return;
        this.syncedFee = '';
        this.syncedDestNetFee = '';
        this.bitcoinQuote = null;
        this.solanaQuote = null;
        this.tonTransferPlan = null;
        this.crossChainExecutionFingerprint = '';
        this.crossChainQuoteToken = '';
        this.crossChainRuntimeMinimum = '';
        this.$emit('update:runtimeMinimum', '');
        // The quote failed or never answered: say so and offer to ask again rather than show a blank fee.
        this.estimateFeeError = true;
        this.estimateFeeErrorMessage = ESTIMATE_FEE_ERROR;
      } finally {
        if (revision === this.feeQuoteRevision) this.isFetchingFees = false;
      }
    },
    retryFeeQuote() {
      if (this.isMaxAmount) this.setMax();
      else this.calculateEstimates();
    },
    feeQuoteRequestKey(amount = this.syncedAmount) {
      return JSON.stringify([
        this.transactionAddress, this.syncedNetwork, this.syncedDestNet, this.syncedAssetId,
        this.transferAssetId, this.canonicalAssetKey, this.syncedRecipient, amount,
        this.reviewedRouteId, this.reviewedRouteProviderId, this.tonAssetKey, this.evmAssetKey,
        this.isTonTransfer ? tonMemoText(this.tonMemo) : '',
      ]);
    },
    toggleEditBook(address: string = '') {
      this.showEditAddressBook = !this.showEditAddressBook;
      this.showHistoryBook = !this.showHistoryBook;
      this.newAddress = address;
    },
    toggleValue(
      value: 'showSelectedAssetPopup' | 'showSelectNetworkPopup' | 'showDestNetPopup' | 'showEditAddressBook'
    ) {
      if (
        this.lockRouteSelection &&
        (value === 'showSelectedAssetPopup' || value === 'showSelectNetworkPopup' || value === 'showDestNetPopup')
      ) {
        return;
      }

      this[value] = !this[value];
    },
    setRecipient(address = '') {
      this.syncedRecipient = address;
    },
    toggleSelectedNetwork(value: string) {
      if (this.showSelectedAssetPopup) {
        const { assetId, network } = parseTransferAssetOptionValue(value);

        // The network goes first so the asset watcher sees the pair the user picked.
        if (network) this.syncedNetwork = network;

        this.syncedAssetId = assetId;

        this.toggleValue('showSelectedAssetPopup');
      } else if (this.showSelectNetworkPopup) {
        // A group member on another network can have its own registry id: switch the network and that id
        // together, so the asset is never replaced silently (the asset watcher then clears the amount).
        const assetId = this.groupNetworkAssets.get(this.networksStore.getNetwork(value)?.name ?? value);

        this.syncedNetwork = value;
        if (assetId && !isSameString(assetId, this.transferAssetId)) this.syncedAssetId = assetId;

        this.toggleValue('showSelectNetworkPopup');
      } else {
        this.syncedDestNet = value;

        this.toggleValue('showDestNetPopup');
      }
    },
    updateAmount(amount: string) {
      const value = this.assetPrice === null ? '' : getCostOfAssets(+amount, this.assetPrice).toString();

      this.clearMaxAmount();
      this.syncedAmount = amount;
      this.syncedValue = value;
    },
    handlerFilter(value: string) {
      this.filterValue = value;
    },
    handlerBack() {
      if (this.showHistoryBook) this.toggleHistoryBookVisibility();
      else if (this.showEditAddressBook) this.toggleEditBook();
      else if (this.showMyWallets) this.toggleMyWalletsVisibility();
      else {
        this.reviewedTonTx = null;
        this.step -= 1;
      }
    },
    confirmationPasswordPopupClose(closeForm: boolean) {
      this.showConfirmationPasswordPopup = false;
      this.submittedTransfer = null;

      if (closeForm) this.$emit('closeForm');
    },
    getStatusWallet(wallet: AccountJson) {
      return isTransferWalletRecipient(wallet, this.syncedRecipient, this.targetNetwork);
    },
    resetReview() {
      this.step = 1;
      this.reviewedTonTx = null;
      this.showExistentialPopup = false;
    },
    calcTransferableSendMinusFee(fee: string) {
      return calcTransferableSendMinusFee(
        this.currency,
        this.syncedNetwork,
        fee,
        this.isCrossChain, // проверяем ED для crossChain транзакций
        this.syncedDestNetFee
      );
    },
    updateTonMemo(value: string | number) {
      const memo = String(value);
      const changed = tonMemoText(memo) !== tonMemoText(this.tonMemo);
      this.tonMemo = memo;
      if (changed) this.calculateFee();
    },
    async setMax() {
      if (!this.currency || this.isBitcoinTransferDisabled) return;
      clearTimeout(this.timeoutSubscription);
      const revision = ++this.feeQuoteRevision;
      const requestKey = this.feeQuoteRequestKey();

      this.isMaxAmount = true;
      this.tonTransferPlan = null;
      this.maxFollowsFee = false;
      this.pricedMaxAmount = '';
      this.syncedFee = '';
      this.isFetchingFees = true;
      try {
        // Bitcoin and Solana quote Max with no amount. Other networks need the exact decimal balance.
        const quotedAmount = this.isQuotedTransferNetwork
          ? '0'
          : String(this.currencyBalance?.transferable ?? this.transferableAmount);
        const quote = await this.verifyTx(quotedAmount, true);
        if (revision !== this.feeQuoteRevision || requestKey !== this.feeQuoteRequestKey()) return;

        if (quote.errors?.length || quote.estimateFee === undefined) {
          this.clearMaxAmount();
          this.estimateFeeError = true;
          this.estimateFeeErrorMessage = getTransferErrorLocaleKey(quote.errors?.[0]?.message);

          return;
        }
        const maxAmount = ('maxAmount' in quote ? quote.maxAmount : undefined) ?? ('bitcoin' in quote ? quote.bitcoin?.maxSendable : undefined) ?? ('solana' in quote ? quote.solana?.maxSendable : undefined);
        const transferable = typeof maxAmount === 'string'
          ? new FPNumber(maxAmount, this.currencyBalance?.precision)
          : this.calcTransferableSendMinusFee(quote.estimateFee);

        this.maxFollowsFee = typeof maxAmount !== 'string';
        this.syncedFee = quote.estimateFee;
        this.bitcoinQuote = ('bitcoin' in quote ? quote.bitcoin : undefined) ?? null;
        this.solanaQuote = ('solana' in quote ? quote.solana : undefined) ?? null;
        this.estimateFeeError = false;
        this.estimateFeeErrorMessage = '';

        const amount = transferable.toString();
        this.maxRateHint = this.solanaQuote || this.bitcoinQuote
          ? {
              key: this.feeQuoteRequestKey(amount),
              at: Date.now(),
              bitcoinRate: this.bitcoinQuote?.feeRateSatPerVbyte,
              solanaPrice: this.solanaQuote?.computeUnitPriceMicroLamports,
            }
          : null;
        // Repeated Max can leave the amount unchanged. The watcher won't run in that case, and
        // the zero-amount Bitcoin quote has no transaction fee to approve.
        if (amount === this.syncedAmount && amount !== '0') this.calculateFee();
        else this.syncedAmount = amount;
        this.syncedValue = this.assetPrice === null ? '' : getCostOfAssets(transferable, this.assetPrice).toString();
      } catch {
        if (revision === this.feeQuoteRevision) {
          this.clearMaxAmount();
          this.estimateFeeError = true;
          this.estimateFeeErrorMessage = ESTIMATE_FEE_ERROR;
        }
      } finally {
        if (revision === this.feeQuoteRevision) this.isFetchingFees = false;
      }
    },
    toggleLoading(value = true) {
      this.isFetchingFees = value;
    },
    async verifyTx(_amount?: string, sendMax = false) {
      // Price the entered recipient whenever it is valid for the selected network.
      const to =
        this.isValidRecipientAddress && (!this.isTransfer || this.isValidAddressByNetwork)
          ? this.syncedRecipient
          : this.getFeeEstimateRecipient();

      const hasAmount = this.syncedAmount !== '' && this.syncedAmount !== '0';
      // Without an amount a Solana quote prices only the fee and the maximum, so it never reports a balance shortfall.
      const amount = _amount ?? (hasAmount ? this.syncedAmount : this.isQuotedTransferNetwork || this.isTonTransfer ? '0' : '1');

      if (this.isTransfer) {
        const hint = this.maxRateHint;
        const rate = !sendMax && hint && Date.now() - hint.at < MAX_RATE_HINT_MS && hint.key === this.feeQuoteRequestKey(amount)
          ? hint
          : null;
        const ex = await quoteWithin(
          checkTransfer({
            networkKey: this.syncedNetwork,
            from: this.transactionAddress,
            to,
            relayChain: this.currency?.relayChain,
            amount,
            assetId: this.transferAssetId,
            sendMax,
            ...(this.isTonTransfer && tonMemoText(this.tonMemo) ? { tonMemo: tonMemoText(this.tonMemo) } : {}),
            bitcoinFeeRateSatPerVbyte: rate?.bitcoinRate,
            solanaComputeUnitPriceMicroLamports: rate?.solanaPrice,
          })
        );

        return ex;
      }

      const ex = await quoteWithin(
        checkCrossChain({
          originNet: this.syncedNetwork,
          destinationNet: this.syncedDestNet,
          from: this.transactionAddress,
          to,
          relayChain: this.currency?.relayChain,
          amount,
          assetId: this.transferAssetId,
          assetKey: this.canonicalAssetKey,
          routeId: this.reviewedRouteId,
          routeProviderId: this.reviewedRouteProviderId,
        })
      );

      return ex;
    },
    getFeeEstimateRecipient() {
      if (this.isTonTransfer) return this.transactionAddress;

      if (BaseApi.isBitcoinNetwork(this.targetNetwork)) {
        return BaseApi.validateAddress(VALID_BITCOIN_TESTNET_ADDRESS, this.targetNetwork)
          ? VALID_BITCOIN_TESTNET_ADDRESS
          : VALID_BITCOIN_ADDRESS;
      }
      // Until a recipient is entered, a Solana quote prices a transfer to the wallet's own Solana address.
      if (BaseApi.isSolanaNetwork(this.targetNetwork)) {
        return BaseApi.formatAddress(this.accountsStore.selectedWallet, this.targetNetwork);
      }

      return BaseApi.formatAddress(
        { address: VALID_SUBSTRATE_ADDRESS, ethereumAddress: VALID_ETHEREUM_ADDRESS },
        this.targetNetwork
      );
    },
    async handlerContinueButton() {
      if (this.isBitcoinTransferDisabled || this.buttonDisabled) return;

      if (this.canRetryFeeQuote) {
        this.retryFeeQuote();

        return;
      }

      if (this.step === 2) {
        // The popup remains mounted for pending results even if the underlying form changes.
        this.submittedTransfer = this.reviewedTonTx
          ? { ...this.confirmationDetails, tx: this.reviewedTonTx }
          : this.confirmationDetails;
        this.showConfirmationPasswordPopup = true;

        return;
      }

      // The warning's Accept continues from here while the warning is still open.
      if (!this.showExistentialPopup && this.leavesDustBelowExistentialDeposit) {
        this.showExistentialPopup = true;

        return;
      }

      // From here on, a balance refresh must never increase the amount under review.
      this.clearMaxAmount();
      if (this.isTonTransfer) this.reviewedTonTx = Object.freeze({ ...this.tx } as RequestCheckTransfer);
      this.step += 1;
      this.showSelectedAssetPopup = false;
      this.showSelectNetworkPopup = false;
      this.showDestNetPopup = false;
    },
    handlerCloseExistentialPopup() {
      this.showExistentialPopup = false;
    },
    handlerAcceptExistentialPopup() {
      this.handlerContinueButton();
      this.handlerCloseExistentialPopup();
    },
    handlerCloseSelectPopup() {
      if (this.showSelectedAssetPopup) this.toggleValue('showSelectedAssetPopup');
      else if (this.showSelectNetworkPopup) this.toggleValue('showSelectNetworkPopup');
      else this.toggleValue('showDestNetPopup');
    },
    handlerCloseWarningAddressPopup() {
      this.syncedRecipient = '';
    },
    formatAddress() {
      this.syncedRecipient = BaseApi.formatAddress(
        {
          address: this.syncedRecipient,
          ethereumAddress: this.syncedRecipient,
        },
        this.targetNetwork
      );
    },
    updateRecipient(address: string) {
      this.syncedRecipient = address;
    },
    async paste() {
      // The browser can wait for clipboard permission while the user edits or leaves this transfer.
      const request = ++this.pasteRevision;
      this.pasteFailed = false;
      const address = (await readClipboard().catch(() => '')).replace(/\s+/g, '');
      if (request !== this.pasteRevision) return;
      if (address) this.syncedRecipient = address;
      else this.pasteFailed = true;
    },
    setWallet(wallet: AccountJson) {
      if (!this.showMyWallets || !this.recipientWallets.includes(wallet)) return;
      const recipient = getTransferWalletRecipient(wallet, this.targetNetwork);
      if (!recipient) return;
      this.syncedRecipient = recipient;
      this.showMyWallets = false;
    },
    toggleMyWalletsVisibility() {
      this.showMyWallets = !this.showMyWallets;
    },
    toggleHistoryBookVisibility() {
      this.showHistoryBook = !this.showHistoryBook;
    },
  },
});
</script>

<style lang="scss">
.transfer-form {
  .summary .row,
  .transfer-fee {
    height: auto;
    min-height: 55px;
    gap: 8px;

    .value-line {
      overflow-wrap: anywhere;
    }
  }

  .row {
    margin-top: 10px;

    &:first-child {
      margin-top: 0;
    }
  }
}
</style>

<style lang="scss" scoped>
.transfer-select-popup {
  z-index: 300 !important;
  text-transform: capitalize;
}

.wallet {
  margin-bottom: 12px !important;
}

.transfer-form {
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: space-between;

  .s-icon-arrows-arrow-right-24 {
    color: $default-white;
    font-size: 1.875em !important;
  }

  .balance {
    font-size: 1.375em;
    line-height: 28px;
    max-width: 245px;
  }

  .activity-buttons {
    display: flex;
    user-select: none;
    margin-bottom: 30px;
  }
}
</style>

<style lang="scss" scoped>
.send-note {
  margin: 6px 0 0;
  color: $gray-color;
  font-size: 0.72rem;
  line-height: 1.4;
  text-align: left;
}

.ton-memo {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 12px;
  text-align: left;
  overflow-wrap: anywhere;
}

.token-sources {
  overflow-wrap: anywhere;

  summary {
    cursor: pointer;
    color: $pink-lavender-color;
    padding: 10px 0;
  }

  ul {
    padding: 0;
    margin: 0;
    list-style: none;
  }

  li {
    margin-bottom: 8px;
  }

  bdi {
    display: block;
    font-family: monospace;
  }
}

.network-transfer-link {
  display: block;
  color: $pink-lavender-color;
  font: inherit;
  background: transparent;
  border: 0;
  padding: 12px 0;
  text-align: left;
  cursor: pointer;
}
</style>
