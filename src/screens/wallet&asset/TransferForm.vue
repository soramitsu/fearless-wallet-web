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
            v-for="(wallet, index) in acountsEcosystem"
            :key="wallet.name + index"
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

              <p v-if="showGroupNetworkWarning" class="send-note" data-testid="sendGroupNetworkWarning">
                {{ $t('assets.sendGroupNetworkWarning', { symbol: sendAssetName?.toUpperCase(), network: originNet?.name ?? syncedNetwork }) }}
              </p>

              <p v-if="bitcoinRecipientHint" class="send-note" data-testid="bitcoinRecipientTypes">
                {{ $t('assets.bitcoinSupportedAddresses', { prefixes: bitcoinRecipientHint }) }}
              </p>

              <Alert v-if="isScamAddress" :message="scamMessage" headerText="common.warning" />

              <slot name="step1Warning"></slot>

              <InfoRow
                :text="`assets.${isTransfer ? 'networkFee' : 'originalNetworkFee'}`"
                :value="canRetryFeeQuote ? $t('common.estimateFeeError') : syncedFeeCut"
                :price="canRetryFeeQuote ? '' : fiatFeeCut"
                :iconClasses="['origin-fee']"
                :isLoading="isFetchingFees"
                icon="info"
              />

              <InfoRow
                v-if="isCrossChain"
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
      :currency="currency"
      :amount="syncedAmount"
      :value="syncedValue"
      :priceUnavailable="assetPrice === null"
      :firstIcon="firstIcon"
      :secondIcon="syncedDestNet"
      :extrinsicType="extrinsicType"
      :tx="tx"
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
import { tonRecipient } from '@/helpers/tonAddress';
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
import { ESTIMATE_FEE_ERROR, getTransferErrorLocaleKey } from '@/helpers/transferErrors';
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

// How long the priority fee that Max quoted is kept for pricing the amount it produced.
const SOLANA_PRICE_HINT_MS = 60_000;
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
      timeoutSetMax: undefined as ReturnType<typeof setTimeout> | undefined,
      showSelectedAssetPopup: false,
      showSelectNetworkPopup: false,
      showDestNetPopup: false,
      showExistentialPopup: false,
      showConfirmationPasswordPopup: false,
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
      solanaPriceHint: null as { amount: string; assetId: string; at: number; network: string; price: number } | null,
      // Max stays on until the amount is edited. Where Max is the balance less the fee, the amount follows each new
      // fee; an exact maximum the quote returned (Bitcoin, Solana) is kept as quoted.
      isMaxAmount: false,
      maxFollowsFee: false,
      // The amount Max last set from the fee a transfer was just quoted at; that quote already prices it.
      pricedMaxAmount: '',
      isScamAddress: false,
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
        localeProps: { asset: this.sendAssetName.toUpperCase() },
      };
    },
    isRecipientError() {
      return this.syncedRecipient !== '' && !this.isValidRecipientAddress;
    },
    // A quote that failed for no specific reason (a node that did not answer, a lost background) can be asked again.
    canRetryFeeQuote() {
      return this.step === 1 && this.estimateFeeError && this.estimateFeeErrorMessage === ESTIMATE_FEE_ERROR;
    },
    acountsEcosystem() {
      if (this.isCrossChain) return this.accountsStore.accounts;
      if (this.isTonNetwork) {
        return this.accountsStore.accounts.filter((wallet) =>
          wallet.address !== this.accountsStore.selectedWallet.address && getTransferWalletRecipient(wallet, this.syncedNetwork));
      }

      return this.accountsStore.acountsEcosystem;
    },
    formHeader() {
      if (this.showEditAddressBook) return 'assets.addContact';

      if (this.showHistoryBook) return 'assets.chooseFromHistory';

      if (this.showMyWallets) return 'assets.wallets';

      return this.header;
    },
    showMyWalletsButton() {
      return this.acountsEcosystem.length !== 0;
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

      return `${text}${this.$n(+this.syncedFee, 'decimalPrecise')} ${this.originalNetworkUtilityAsset.toUpperCase()}`;
    },
    fiatFeeCut() {
      if (this.originalAssetPrice === null) return this.$t('portfolioPage.priceUnavailable');

      return `${this.accountsStore.fiatSymbol}${this.$n(+this.syncedFee * this.originalAssetPrice, 'price')}`;
    },
    destNetFeeCut() {
      return `${this.$n(+this.syncedDestNetFee, 'decimalPrecise')} ${this.sendAssetName?.toUpperCase()}`;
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
    isValidAddressByNetwork() {
      if (!this.isValidRecipientAddress || this.syncedNetwork === '' || this.isTonNetwork) return true;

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

      if (this.canRetryFeeQuote) return 'ux.retry';

      if (this.estimateFeeError) return this.estimateFeeErrorMessage || ESTIMATE_FEE_ERROR;

      if (this.isSameAddress) return 'assets.isSameAddress';

      if (!this.isValidRecipientAddress && this.syncedRecipient !== '') return 'assets.incorrectAddress';

      // An unknown balance is not an insufficient one: the amount check below would read it as 0.
      if (this.balanceUnavailable) return 'assets.balanceNotLoaded';

      if (!this.isValidSendAsset)
        return { text: 'assets.insufficientBalance', localeProps: { asset: this.sendAssetName?.toUpperCase() } };

      if (!this.isValidTransferByUtility)
        return { text: 'assets.insufficientBalance', localeProps: { asset: this.utilityAssetName.toUpperCase() } };

      return 'common.continue';
    },
    utilityAsset() {
      return getUtilityAsset(this.accountsStore.balances, this.syncedNetwork);
    },
    utilityAssetName() {
      return this.utilityAsset.symbol.toLowerCase();
    },
    isTonNetwork() {
      return isTonNetwork(this.syncedNetwork);
    },
    buttonDisabled() {
      if (this.isDisableBtn) return true;

      if (this.isBitcoinTransferDisabled) return true;

      if (this.isFetchingFees || !navigator.onLine) return true;

      if (this.estimateFeeError) return !this.canRetryFeeQuote;

      if (this.step === 2) return false;

      if (this.balanceUnavailable) return true;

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
      if (this.isTonNetwork) return isTransferWalletRecipient(this.accountsStore.selectedWallet, this.syncedRecipient, this.syncedNetwork);

      // для CrossChain транзакций эта проверка не нужна, поэтому всегда возвращаем false
      if (this.isCrossChain) return false;

      return BaseApi.isSameAddress(this.accountsStore.selectedWallet, this.syncedRecipient, this.syncedNetwork);
    },
    isBitcoinTransferDisabled() {
      if (!this.isTransfer) return false;

      return !this.isTransferEnabled(this.networksStore.getNetwork(this.syncedNetwork));
    },
    isValidRecipientAddress() {
      if (this.isSameAddress) return false;

      if (this.isTonNetwork) return Boolean(tonRecipient(this.syncedRecipient, this.syncedNetwork));

      if (this.syncedRecipient === '') return false;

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

      // этот кейс проверяется в this.isValidSendAsset, когда sendAsset это utility asset для сети
      if (this.sendAssetName?.toLowerCase() === this.utilityAssetName) return true;

      const precision = this.currencyBalance?.precision;

      const ed = FPNumber.fromCodecValue(this.currencyBalance?.existentialDeposit ?? '0', precision).mul(
        new FPNumber(1.1, precision)
      );

      const checkValue = this.isCrossChain
        ? new FPNumber(this.syncedFee, precision).add(ed)
        : new FPNumber(this.syncedFee, precision);

      // проверяем, что utility balance достаточно на оплату fee и ED
      return FPNumber.gte(new FPNumber(this.calcTransferableUtility(), precision), checkValue);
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
          ...(this.isTonNetwork && !this.accountsStore.selectedWallet.isTon && {
            tonSender: this.accountsStore.selectedWallet.tonAddress,
          }),
          // The send pays the fee rate and priority fee the user reviewed.
          bitcoinFeeRateSatPerVbyte: this.bitcoinQuote?.feeRateSatPerVbyte,
          solanaComputeUnitPriceMicroLamports: this.solanaQuote?.computeUnitPriceMicroLamports,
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
    transactionAddress: 'calculateFee',
    syncedRecipient: ['checkScam', 'calculateFee'],
    showSelectedAssetPopup: 'resetAssetPopupVisible',
    showSelectNetworkPopup: 'resetOriginPopupVisible',
    showDestNetPopup: 'resetDestPopupVisible',
    syncedNetwork: ['resetDestNetwork', 'calculateFee'],
    syncedAssetId: ['updateSelectedNetwork', 'calculateFee'],
    syncedDestNet: ['clearRecipient', 'calculateFee'],
    syncedAmount: 'onAmountChange',
    transferableAmount: 'onTransferableChange',
  },
  created() {
    this.calculateEstimates();
  },
  methods: {
    isTransferEnabled(network: Parameters<typeof isNetworkTransferEnabled>[0]) {
      return isNetworkTransferEnabled(network, this.sendKillSwitchStore.vetoes);
    },
    async checkScam() {
      if (this.isValidRecipientAddress && this.isValidAddressByNetwork) {
        const { value, info } = await checkScamAddress({ address: this.syncedRecipient, network: this.targetNetwork });

        this.isScamAddress = value;
        this.scamInfo = info;
      } else {
        this.isScamAddress = false;
        this.scamInfo = null;
      }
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
    calculateFee() {
      this.feeQuoteRevision += 1;
      this.syncedFee = '';
      this.syncedDestNetFee = '';
      this.crossChainExecutionFingerprint = '';
      this.solanaQuote = null;
      this.crossChainQuoteToken = '';
      clearTimeout(this.timeoutSubscription);

      // Nothing is quoted without an asset or while sends are off, so nothing may show as loading.
      if (!this.currency || this.isBitcoinTransferDisabled) {
        this.isFetchingFees = false;

        return;
      }

      this.isFetchingFees = true;
      this.timeoutSubscription = setTimeout(() => this.calculateEstimates(), 2000);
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
    },
    async calculateEstimates() {
      if (!this.currency || this.isBitcoinTransferDisabled) {
        this.isFetchingFees = false;

        return;
      }
      const revision = ++this.feeQuoteRevision;
      const requestKey = this.feeQuoteRequestKey();

      this.isFetchingFees = true;
      this.estimateFeeError = false;
      this.estimateFeeErrorMessage = '';

      try {
        const { estimateFee, destEstimateFee, minimum, executionFingerprint, quoteToken, errors, bitcoin, solana } = await this.verifyTx();
        if (revision !== this.feeQuoteRevision || requestKey !== this.feeQuoteRequestKey()) return;
        const transferError = errors?.[0];

        this.bitcoinQuote = bitcoin ?? null;
        this.solanaQuote = solana ?? null;

        if (transferError) {
          this.estimateFeeError = true;
          this.estimateFeeErrorMessage = getTransferErrorLocaleKey(transferError.message);
        }

        this.syncedFee = estimateFee ?? '';
        this.syncedDestNetFee = destEstimateFee ?? '';
        this.crossChainExecutionFingerprint = executionFingerprint ?? '';
        this.crossChainQuoteToken = quoteToken ?? '';
        this.crossChainRuntimeMinimum = minimum ?? '';
        this.$emit('update:runtimeMinimum', this.crossChainRuntimeMinimum);

        // A transfer's fee does not change with the amount, so this quote prices the amount that follows it. A
        // cross-chain quote holds for one amount only, so a new amount is quoted again.
        if (!transferError && this.isMaxAmount && this.maxFollowsFee && estimateFee)
          this.followMaxAmount(estimateFee, this.isTransfer);
      } catch {
        if (revision !== this.feeQuoteRevision || requestKey !== this.feeQuoteRequestKey()) return;
        this.syncedFee = '';
        this.syncedDestNetFee = '';
        this.bitcoinQuote = null;
        this.solanaQuote = null;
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
    feeQuoteRequestKey() {
      return JSON.stringify([
        this.transactionAddress, this.syncedNetwork, this.syncedDestNet, this.syncedAssetId,
        this.syncedRecipient, this.syncedAmount, this.reviewedRouteId, this.reviewedRouteProviderId,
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
      this.syncedRecipient = BaseApi.formatAddress({ address, ethereumAddress: address }, this.targetNetwork);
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
      else this.step -= 1;
    },
    confirmationPasswordPopupClose(closeForm: boolean) {
      this.showConfirmationPasswordPopup = false;

      if (closeForm) this.$emit('closeForm');
    },
    getRecipientNetwork() {
      return this.isTransfer || this.syncedDestNet === '' ? this.syncedNetwork : this.syncedDestNet;
    },
    getStatusWallet(wallet: AccountJson) {
      return isTransferWalletRecipient(wallet, this.syncedRecipient, this.getRecipientNetwork());
    },
    calcTransferableUtility() {
      const balance = this.utilityAsset.balances.find(
        ({ isUtility, name }) => isUtility && name.toLowerCase() === this.syncedNetwork.toLowerCase()
      )!;

      return balance?.transferable?.toString() ?? '0';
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
    async setMax() {
      if (!this.currency) return;
      clearTimeout(this.timeoutSubscription);
      clearTimeout(this.timeoutSetMax);
      const revision = ++this.feeQuoteRevision;
      const requestKey = this.feeQuoteRequestKey();

      this.isMaxAmount = true;
      this.maxFollowsFee = false;
      this.pricedMaxAmount = '';
      this.syncedFee = '';
      this.isFetchingFees = true;
      try {
        // A Solana quote without an amount returns the exact maximum; quoting the whole balance as the amount would
        // report a shortfall, because the fee and any account deposit come out of it.
        const quotedAmount =
          this.isQuotedTransferNetwork ? '0' : this.transferableAmount.toString();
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

        // Setting the amount quotes it again. That quote must use the priority fee Max just quoted: a price that moved
        // meanwhile would turn the exact maximum into a shortfall, or leave a remainder below the rent minimum.
        this.solanaPriceHint = this.solanaQuote
          ? {
              amount: transferable.toString(),
              assetId: this.transferAssetId,
              at: Date.now(),
              network: this.syncedNetwork,
              price: this.solanaQuote.computeUnitPriceMicroLamports,
            }
          : null;
        this.syncedAmount = transferable.toString();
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
    /** Only the amount Max produced is priced at Max's priority fee, and only for a minute; any other edit reprices. */
    getSolanaPriceHint(amount: string): number | undefined {
      const hint = this.solanaPriceHint;

      if (!hint || Date.now() - hint.at >= SOLANA_PRICE_HINT_MS) return undefined;

      return hint.amount === amount && hint.assetId === this.transferAssetId && hint.network === this.syncedNetwork
        ? hint.price
        : undefined;
    },
    async verifyTx(_amount?: string, sendMax = false) {
      // Price the entered recipient whenever it is valid for the selected network.
      const to =
        this.isValidRecipientAddress && (!this.isTransfer || this.isValidAddressByNetwork)
          ? this.syncedRecipient
          : this.getFeeEstimateRecipient();

      const hasAmount = this.syncedAmount !== '' && this.syncedAmount !== '0';
      // Without an amount a Solana quote prices only the fee and the maximum, so it never reports a balance shortfall.
      const amount = _amount ?? (hasAmount ? this.syncedAmount : this.isQuotedTransferNetwork ? '0' : '1');

      if (this.isTransfer) {
        const ex = await quoteWithin(
          checkTransfer({
            networkKey: this.syncedNetwork,
            from: this.transactionAddress,
            to,
            relayChain: this.currency?.relayChain,
            amount,
            assetId: this.transferAssetId,
            sendMax,
            solanaComputeUnitPriceMicroLamports: this.getSolanaPriceHint(amount),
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
      if (BaseApi.isBitcoinNetwork(this.targetNetwork)) {
        return BaseApi.validateAddress(VALID_BITCOIN_TESTNET_ADDRESS, this.targetNetwork)
          ? VALID_BITCOIN_TESTNET_ADDRESS
          : VALID_BITCOIN_ADDRESS;
      }
      // Until a recipient is entered, a Solana quote prices a transfer to the
      // wallet's own Solana address.
      if (BaseApi.isSolanaNetwork(this.targetNetwork)) {
        return BaseApi.formatAddress(this.accountsStore.selectedWallet, this.targetNetwork);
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
      if (this.isBitcoinTransferDisabled) return;

      if (this.canRetryFeeQuote) {
        this.retryFeeQuote();

        return;
      }

      if (this.step === 2) {
        this.showConfirmationPasswordPopup = true;

        return;
      }

      // The warning's Accept continues from here while the warning is still open.
      if (!this.showExistentialPopup && this.leavesDustBelowExistentialDeposit) {
        this.showExistentialPopup = true;

        return;
      }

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
      // Addresses never contain whitespace, and a copied one often brings a space or a line break along.
      this.syncedRecipient = (await readClipboard()).replace(/\s+/g, '');
    },
    setWallet(wallet: AccountJson) {
      this.syncedRecipient = getTransferWalletRecipient(wallet, this.getRecipientNetwork());

      this.toggleMyWalletsVisibility();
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
