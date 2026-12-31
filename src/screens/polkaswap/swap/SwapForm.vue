<template>
  <AboveForm :fullScreen="true" :contained="true" @closeHandler="closeForm">
    <template v-slot:header>
      <PolkaswapSettingsHeader
        :marketType="marketType"
        :showSettings="showSettings"
        :showPolkaswapIcon="showPolkaswapIcon"
        :showBackIcon="showBackIcon"
        :showCloseIcon="showCloseIcon"
        :settingHide="step === 2"
        :header="header"
        @back="back"
        @toggleSettingsVisibility="toggleSettingsVisibility"
        @closeForm="closeForm"
      />
    </template>

    <Scroll>
      <div class="swap">
        <div class="swap-content">
          <div v-if="(previousSwapHash || receiptStatus) && step === 1 && !showSettings" class="capability-state" data-testid="previousSwap">
            <Icon icon="info" className="capability-state__icon" :hover="false" />
            <div>
              <strong>{{ $t('swapProgress.checkEarlier') }}</strong>
              <span role="status">{{ $t(receiptMessage) }}</span>
              <template v-if="previousSwapHash">
                <code class="swap-receipt">{{ previousSwapHash }}</code>
                <FButton
                  class="copy-swap-receipt"
                  data-testid="copySwapReceipt"
                  text="common.copyHash"
                  type="secondary"
                  size="small"
                  iconName="copy"
                  @click="copySwapReceipt"
                />
                <Tooltip text="common.copied" target=".copy-swap-receipt" placement="top" trigger="click" />
              </template>
              <FButton
                v-if="!receiptFinal"
                data-testid="checkSwapReceipt"
                text="swapProgress.checkStatus"
                size="small"
                :disabled="!!receiptOperation"
                :loading="receiptOperation === 'check'"
                @click="updateSwapReceipt(false)"
              />
              <FButton
                v-if="receiptAcknowledgment"
                data-testid="acknowledgeSwapReceipt"
                :text="receiptFinal ? 'swapProgress.done' : 'swapProgress.checkedHistory'"
                :type="receiptFinal ? 'primary' : 'secondary'"
                size="small"
                :disabled="!!receiptOperation"
                :loading="receiptOperation === 'acknowledge'"
                @click="updateSwapReceipt(true)"
              />
            </div>
          </div>
          <div v-if="capabilityReasons.length && !showSettings" class="capability-state" data-testid="polkaswapCapability">
            <Icon icon="info" className="capability-state__icon" :hover="false" />
            <div>
              <strong>{{ $t('assets.polkaswapSetupRequired') }}</strong>
              <span v-for="reason in capabilityReasons" :key="reason">
                {{ $t(`assets.polkaswapCapability.${reason}`) }}
              </span>
            </div>
          </div>

          <PolkaswapSettings
            v-if="showSettings"
            :marketType="marketType"
            :slippage="slippage"
            :temporaryMarketType="temporaryMarketType"
            :temporarySlippage="temporarySlippage"
            @update:temporaryMarketType="updateMarketType"
            @update:temporarySlippage="updateSlippage"
          />

          <template v-else-if="step === 1">
            <SelectInput
              text="assets.sendButtonText"
              :totalAmount="transferableSendAmount"
              :value="sendValue"
              :priceUnavailable="sendAssetPrice === null"
              :asset="sendAssetName"
              :assetId="sendAssetId"
              :amount="sendAmount"
              :isRotate="isSendAssetType"
              :showOriginValue="isExchangeB"
              @update:amount="updateSendAmount"
              @setMax="setMax"
              @togglePopupVisibility="toggleSelectAssetPopupVisibility.call(null, 'send')"
            />

            <SelectInput
              class="receive-input"
              text="assets.receiveButtonText"
              :totalAmount="transferableReceiveAmount"
              :value="receiveValue"
              :priceUnavailable="receiveAssetPrice === null"
              :asset="receiveAssetName"
              :assetId="receiveAssetId"
              :amount="receiveAmount"
              :isRotate="isReceiveAssetType"
              :showOriginValue="!isExchangeB"
              @update:amount="updateReceiveAmount"
              @togglePopupVisibility="toggleSelectAssetPopupVisibility.call(null, 'receive')"
            />

            <div :class="classesSwapIcon" data-testid="swapAssets" @click="swapAssets">
              <Icon icon="swap" class="img" />
            </div>

            <template v-if="showSwapInfo">
              <div class="row" data-testid="AtoB">
                {{ sendAssetUP }} / {{ receiveAssetUP }}

                <div class="fiat-info">
                  <div data-testid="AtoBprice">{{ AToBCut }}</div>
                  <div class="price" data-testid="AtoBfiatPrice">{{ AToBValueCut }}</div>
                </div>
              </div>

              <div class="row" data-testid="BtoA">
                {{ receiveAssetUP }} / {{ sendAssetUP }}

                <div class="fiat-info">
                  <div data-testid="BtoAprice">{{ BToACut }}</div>
                  <div class="price" data-testid="BtoAfiatPrice">{{ BToAValueCut }}</div>
                </div>
              </div>
            </template>

            <SwapInfo
              :showSwapInfo="showSwapInfo"
              :marketType="marketType"
              :slippage="slippage"
              :sendAmount="sendAmount"
              :receiveAmount="receiveAmount"
              :sendValue="sendValue"
              :receiveValue="receiveValue"
              :minMaxAmount="minMaxAmountCut"
              :minMaxAmountPrice="minMaxAmountPrice"
              :fee="fee"
              :feePrice="feePrice"
              :sendAssetUP="sendAssetUP"
              :receiveAssetUP="receiveAssetUP"
              :isExchangeB="isExchangeB"
              :route="route"
            />
          </template>

          <SwapPreview
            v-if="step === 2"
            :marketType="marketType"
            :slippage="slippage"
            :sendAmount="sendAmount"
            :receiveAmount="receiveAmount"
            :sendValue="sendValue"
            :receiveValue="receiveValue"
            :sendPriceUnavailable="sendAssetPrice === null"
            :receivePriceUnavailable="receiveAssetPrice === null"
            :minMaxAmount="minMaxAmountCut"
            :minMaxAmountPrice="minMaxAmountPrice"
            :fee="fee"
            :feePrice="feePrice"
            :sendAssetUP="sendAssetUP"
            :receiveAssetUP="receiveAssetUP"
            :isExchangeB="isExchangeB"
            :route="route"
          />
        </div>

        <div>
          <template v-if="!showSettings">
            <PolkaswapAlert />

            <PoolsBanner class="banner-pools" />
          </template>

          <div class="buttons">
            <FButton
              v-if="showSettings"
              size="big"
              text="assets.resetToDefault"
              type="secondary"
              width="49%"
              :border="false"
              data-testId="resetToDefault"
              @click="resetSettings"
            />

            <FButton
              size="big"
              :text="buttonText"
              :disabled="buttonPreviewDisabled"
              :width="widthButton"
              data-testid="proceed"
              @click="proceed"
            />
          </div>
        </div>
      </div>
    </Scroll>

    <SelectPopup
      v-if="showSelectPopup"
      placeholder="common.searchAmongAssets"
      verticalPlacement="top"
      :value="selectPopupValue"
      :showBlur="false"
      :showBackground="false"
      :top="top"
      :left="160"
      :height="285"
      :options="optionsCurrency"
      @handlerFilter="handlerFilter"
      @toggleValue="toggleSelectedAsset"
      @handlerClose="toggleSelectAssetPopupVisibility('')"
    />

    <ConfirmationPasswordPopup
      v-if="showConfirmationPasswordPopup"
      :currency="review?.currency ?? sendCurrency"
      :amount="review?.tx.amountA ?? sendAmount"
      :value="review?.value ?? sendValue"
      :priceUnavailable="review?.priceUnavailable ?? sendAssetPrice === null"
      :firstIcon="review?.tx.assetAId ?? sendAssetId"
      :secondIcon="review?.tx.assetBId ?? receiveAssetId"
      :tx="review?.tx ?? tx"
      :disclaimerAccepted="!accountsStore.showPolkaswapAlert"
      extrinsicType="swap"
      @close="confirmationPasswordPopupClose"
    />
  </AboveForm>
</template>

<script lang="ts">
import { defineComponent } from 'vue';
import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { SoraSwapJournal, swapReceiptGenesis, type SwapReview as ReceiptOutcome } from '@extension-base/stores/SoraSwapJournal';
import { NETWORK_STATUS } from '@extension-base/api/types/networks';
import type { TokenGroup } from '@extension-base/background/types/types';
import { setClipboard } from '@/helpers';

import { FPNumber } from '@/sora/number';
import SwapPreview from '@/screens/polkaswap/swap/SwapPreview.vue';
import PolkaswapAlert from '@/screens/polkaswap/PolkaswapAlert.vue';
import SwapInfo from '@/screens/polkaswap/swap/SwapInfo.vue';
import PolkaswapSettings from '@/screens/polkaswap/PolkaswapSettings.vue';
import PolkaswapSettingsHeader from '@/screens/polkaswap/PolkaswapSettingsHeader.vue';
import ConfirmationPasswordPopup from '@/screens/wallet&asset/ConfirmationPasswordPopup.vue';
import Disclaimer from '@/screens/polkaswap/swap/Disclaimer.vue';
import PoolsBanner from '@/screens/pools/PoolsBanner.vue';
import { checkSwap, swapReceiptStatus } from '@/extension/messaging';
import {
  getCurrencyOptions,
  getTransferAssetPrice,
  calcTransferableSendMinusFee,
  isValidAmountAsset,
} from '@/helpers/currencies';
import { getCostOfAssets } from '@/helpers/transfers';
import { MarketType, type SwapOptions } from '@/interfaces';
import { withTimeout } from '@/util/endpointFailover';
import { formatTransferAmount } from '@/helpers/numbers';
import { SORA_NETWORK_NAME, SORA_UTILITY_ASSET, SORA_XOR_ASSET_ID } from '@/consts/sora';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import { useExtensionStore } from '@/stores/extension';
import { getPolkaswapCapabilityReasons } from '@/defi/polkaswapCapability';
import { swapPairFromQuery } from '@/portfolio/dashboard/handoff';

const SWAP_INTERVAL_RECALCULATE = 10_000;
const SWAP_QUOTE_TIMEOUT = 30_000;
const SWAP_STATUS_TIMEOUT = 45_000;
type ReceiptStatus = ReceiptOutcome | 'pending' | 'unavailable';
const receiptMessages: Record<ReceiptStatus, string> = {
  pending: 'swapProgress.pendingCheck',
  unavailable: 'swapProgress.statusUnavailable',
  review: 'swapProgress.reviewPrevious',
  included: 'swapProgress.includedUnknown',
  succeeded: 'swapProgress.swapSucceeded',
  failed: 'swapProgress.dispatchFailed',
};
type SwapReview = {
  tx: SwapOptions & { walletAddress: string; approvedMaxFee: string };
  currency: TokenGroup;
  value: string;
  priceUnavailable: boolean;
};

export default defineComponent({ name: 'SwapForm',
  components: {
    SwapInfo,
    Disclaimer,
    SwapPreview,
    PoolsBanner,
    PolkaswapAlert,
    PolkaswapSettings,
    PolkaswapSettingsHeader,
    ConfirmationPasswordPopup,
  },
  data() {
    return {
      soraNetworkName: SORA_NETWORK_NAME,
      previousSwapHash: '',
      receiptRead: 0,
      receiptStatus: undefined as ReceiptStatus | undefined,
      receiptOperation: undefined as 'read' | 'check' | 'acknowledge' | undefined,
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
      extensionStore: useExtensionStore(),
      /** The pair a portfolio dashboard hand-off last set, so it is applied once (src/portfolio/dashboard/handoff.ts). */
      handedOverPair: '',
      step: 1,
      slippage: 0.5,
      temporarySlippage: 0.5,
      marketType: MarketType.SMART,
      temporaryMarketType: MarketType.SMART,
      sendAssetId: '',
      receiveAssetId: '',
      sendAmount: '',
      receiveAmount: '',
      minMaxAmount: '',
      selectAssetType: '',
      route: '',
      AToB: '',
      BToA: '',
      filterValue: '',
      showSettings: false,
      showConfirmationPasswordPopup: false,
      isExchangeB: false,
      tx: {} as SwapOptions,
      quoteFee: undefined as string | undefined,
      review: undefined as SwapReview | undefined,
      swapInterval: undefined as ReturnType<typeof setInterval> | undefined,
      quoteGeneration: 0,
      quoteRequestId: 0,
      quotePending: false,
      quoteReady: false,
      quoteError: false,
      quoteActive: true,
    };
  },
  computed: {
    soraNetwork() {
      return this.networksStore.allNetworks.find(({ name }) => name.toLowerCase() === this.soraNetworkName.toLowerCase());
    },
    selectedAccount() {
      return this.accountsStore.accounts.find(({ address }) => address === this.accountsStore.selectedWallet.address);
    },
    soraCurrencies() {
      return this.accountsStore.balances.filter(({ balances }) =>
        balances.some(({ name }) => name.toLowerCase() === this.soraNetworkName.toLowerCase())
      );
    },
    xorCurrencyForGate() {
      return this.soraCurrencies.find(({ balances }) =>
        balances.some(
          ({ id, name }) =>
            name.toLowerCase() === this.soraNetworkName.toLowerCase() &&
            id.toLowerCase() === SORA_XOR_ASSET_ID.toLowerCase()
        )
      );
    },
    hasUsableAssets() {
      const xorBalance = this.xorCurrencyForGate?.balances.find(
        ({ name }) => name.toLowerCase() === this.soraNetworkName.toLowerCase()
      );
      const hasXorForFees = new FPNumber(xorBalance?.transferable ?? '0').isGreaterThan(FPNumber.ZERO);
      const hasPositiveAsset = this.soraCurrencies.some(({ balances }) => {
        const balance = balances.find(({ name }) => name.toLowerCase() === this.soraNetworkName.toLowerCase());

        return new FPNumber(balance?.transferable ?? '0').isGreaterThan(FPNumber.ZERO);
      });

      return this.soraCurrencies.length >= 2 && hasXorForFees && hasPositiveAsset;
    },
    runtimeAvailable() {
      if (!this.soraNetwork || this.soraNetwork.disabled) return false;

      return this.soraNetwork.active && this.soraNetwork.networkStatus !== NETWORK_STATUS.DISCONNECTED;
    },
    accountSignable() {
      if (!this.selectedAccount || !this.soraCurrencies.length) return false;

      return !(
        this.selectedAccount.isMobile ||
        this.selectedAccount.isExternal ||
        this.selectedAccount.isInjected ||
        this.selectedAccount.isHardware
      );
    },
    polkaswapActionEnabled() {
      return this.extensionStore.features?.actions?.polkaswap === true;
    },
    capabilityReasons() {
      return getPolkaswapCapabilityReasons({
        hasSoraAccount: Boolean(this.selectedAccount && this.soraCurrencies.length),
        signable: this.accountSignable,
        runtimeAvailable: this.runtimeAvailable,
        usableAssets: this.hasUsableAssets,
        disclaimerAccepted: !this.accountsStore.showPolkaswapAlert,
        actionEnabled: this.polkaswapActionEnabled,
      });
    },
    canMutate() {
      return this.capabilityReasons.length === 0;
    },
    showBackIcon() {
      return !this.showSettings;
    },
    showPolkaswapIcon() {
      return this.step === 1 && !this.showSettings;
    },
    fee() {
      return this.quoteFee ?? this.networksStore.soraFees?.Swap ?? '';
    },
    showCloseIcon() {
      if (this.showSettings) return true;

          return this.step !== 1;
    },
    tokenPrices(): Record<string, number> {
      return this.networksStore.assetsPrice?.tokenPriceMap ?? {};
    },
    // The portfolio's trusted price (getTransferAssetPrice) of each asset on SORA, or `null`: it then has no fiat value
    // and the screen says "Price unavailable". A token group's price id is never lent to an asset the portfolio does not
    // trust, so an unpriced token never shows $ 0.00 or another asset's value.
    sendAssetPrice(): number | null {
      return getTransferAssetPrice(this.sendCurrency, this.soraNetwork, this.tokenPrices);
    },
    receiveAssetPrice(): number | null {
      return getTransferAssetPrice(this.receiveCurrency, this.soraNetwork, this.tokenPrices);
    },
    // The network fee is paid in XOR, priced by its own decision.
    feeAssetPrice(): number | null {
      return getTransferAssetPrice(this.currencyXOR, this.soraNetwork, this.tokenPrices);
    },
    classesSwapIcon() {
      return ['swap-icon', { 'swap-icon-disable': this.receiveAssetId === '' }];
    },
    currencyXOR() {
      return this.xorCurrencyForGate;
    },
    feePrice() {
      if (this.feeAssetPrice === null) return this.$t('portfolioPage.priceUnavailable');

      const balance = getCostOfAssets(this.fee ?? 0, this.feeAssetPrice) as number;

      return `${this.accountsStore.fiatSymbol} ${this.$n(balance, 'price')}`;
    },
    soraMainAssetUpper() {
      return SORA_UTILITY_ASSET.toUpperCase();
    },
    // The most sold (exact receive) or the least received (exact send), priced like that asset.
    minMaxAmountPrice() {
      const assetPrice = this.isExchangeB ? this.sendAssetPrice : this.receiveAssetPrice;

      if (assetPrice === null) return this.$t('portfolioPage.priceUnavailable');

      const price = getCostOfAssets(+this.minMaxAmount, assetPrice) as number;

      return `${this.accountsStore.fiatSymbol} ${this.$n(price ?? 0, 'price')}`;
    },
    minMaxAmountCut() {
      return `${formatTransferAmount(this.minMaxAmount, this.$i18n?.locale)} ${this.minMaxAssetName}`;
    },
    minMaxAssetName() {
      return this.isExchangeB ? this.sendAssetUP : this.receiveAssetUP;
    },
    AToBCut() {
      const value = formatTransferAmount(this.AToB, this.$i18n?.locale);

          return `${value} ${this.receiveAssetUP}`;
    },
    BToACut() {
      const value = formatTransferAmount(this.BToA, this.$i18n?.locale);

          return `${value} ${this.sendAssetUP}`;
    },
    AToBValueCut() {
      if (this.sendAssetPrice === null) return this.$t('portfolioPage.priceUnavailable');

      const cost = (getCostOfAssets(this.transferableSendAmount, this.sendAssetPrice) as number) ?? 0;
          const value = this.$n(cost, 'price') || '0';

          return `${this.accountsStore.fiatSymbol} ${value}`;
    },
    BToAValueCut() {
      if (this.receiveAssetPrice === null) return this.$t('portfolioPage.priceUnavailable');

      const cost = (getCostOfAssets(+this.transferableReceiveAmount, this.receiveAssetPrice) as number) ?? 0;
          const value = this.$n(cost, 'price') || '0';

          return `${this.accountsStore.fiatSymbol} ${value}`;
    },
    widthButton() {
      return this.showSettings ? '49%' : '100%';
    },
    classesSettings() {
      return ['settings', { 'setting-hide': this.step === 2 }];
    },
    header() {
      if (this.showSettings) return this.$t('assets.swapSettings');

          if (this.step === 1) return this.$t('assets.polkaswap');

          return this.$t('assets.swapPreview');
    },
    showSwapInfo() {
      return this.sendAssetId !== '' && this.receiveAssetId !== '' && this.sendAmount !== '' && this.receiveAmount !== '';
    },
    sendCurrency() {
      return this.accountsStore.balances.find(({ groupId }) => groupId === this.sendAssetId);
    },
    sendAssetName() {
      return this.sendCurrency?.symbol ?? '';
    },
    sendAssetIcon() {
      return this.sendCurrency?.groupId ?? '';
    },
    receiveCurrency() {
      return this.accountsStore.balances.find(({ groupId }) => groupId === this.receiveAssetId);
    },
    receiveAssetName() {
      return this.receiveCurrency?.symbol ?? '';
    },
    receiveAssetIcon() {
      return this.receiveCurrency ? this.receiveCurrency.icon : '';
    },
    showSelectPopup() {
      return this.selectAssetType !== '';
    },
    optionsCurrency() {
      const filter = this.filterValue.toLowerCase();
          const tokensGroupFilteredByNetwork = this.accountsStore.balances.filter(({ balances }) => {
            return balances.some(({ name }) => name.toLowerCase() === this.soraNetworkName.toLowerCase());
          });

          const tokens = getCurrencyOptions(tokensGroupFilteredByNetwork).filter(({ name, value }) => {
            if (!name.toLowerCase().includes(filter)) return false;

            const id = this.isSendAssetType ? this.receiveAssetId : this.sendAssetId;

            return value !== id;
          });

          return tokens;
    },
    top() {
      return this.isSendAssetType ? 145 : 248;
    },
    selectPopupValue() {
      if (this.isSendAssetType) return this.sendAssetId;

          return this.receiveAssetId;
    },
    isSendAssetType() {
      return this.selectAssetType === 'send';
    },
    isReceiveAssetType() {
      return this.selectAssetType === 'receive';
    },
    receiptFinal(): boolean {
      return this.receiptStatus === 'succeeded' || this.receiptStatus === 'failed';
    },
    receiptAcknowledgment(): ReceiptOutcome | undefined {
      const status = this.receiptStatus;
      if (status && status !== 'pending' && status !== 'unavailable') return status;
      return undefined;
    },
    receiptMessage(): string {
      return this.receiptStatus ? receiptMessages[this.receiptStatus] : 'swapProgress.earlierDetails';
    },
    buttonText() {
      if (this.showSettings) return 'common.save';
      if (this.previousSwapHash || this.receiptStatus) return 'swapProgress.checkEarlier';
      if (this.quoteError) return 'common.estimateFeeError';
      if (this.quotePending) return 'assets.calculateFee';

          if (this.sendAmount !== '' && this.receiveAmount !== '' && this.fee === '') return 'assets.calculateFee';

          if (!this.isValidSendAsset) return { text: 'assets.insufficientBalance', localeProps: { asset: this.sendAssetUP } };

          if (!this.isValidTransferByXOR)
            return { text: 'assets.insufficientBalance', localeProps: { asset: this.soraMainAssetUpper } };

          if (+this.sendAmount <= 0 || +this.receiveAmount <= 0) return { text: 'assets.insufficientLiquidity' };

          return this.step === 1 ? 'assets.preview' : 'common.confirm';
    },
    buttonPreviewDisabled() {
      if (this.showSettings) return false;

      if (this.previousSwapHash || this.receiptStatus || this.receiptOperation) return true;
      if (!this.canMutate || !this.quoteReady || this.quotePending) return true;

      if (this.step === 2 && (this.review?.tx.approvedMaxFee !== this.fee ||
        this.review?.tx.walletAddress !== this.accountsStore.selectedWallet.address)) return true;
      return !this.sendCurrencyBalance || !this.receiveCurrencyBalance || this.sendAssetId === this.receiveAssetId ||
        !this.isValidSendAsset || !this.isValidTransferByXOR ||
        !new FPNumber(this.sendAmount).gt(0) || !new FPNumber(this.receiveAmount).gt(0) ||
        !new FPNumber(this.minMaxAmount).gt(0);
    },
    isValidSendAsset() {
      const maximumSpend = this.isExchangeB ? this.minMaxAmount : this.sendAmount;
      return isValidAmountAsset(this.sendCurrency, this.soraNetworkName, this.fee, maximumSpend);
    },
    isValidTransferByXOR() {
      // The fee is paid before the swap, even when the asset received is XOR.
      const fee = new FPNumber(this.fee);
      return fee.isFinity() && fee.gt(0) && new FPNumber(this.calcTransferableXor()).gte(fee);
    },
    sendAssetUP() {
      return this.sendAssetName.toUpperCase();
    },
    receiveAssetUP() {
      return this.receiveAssetName.toUpperCase();
    },
    sendCurrencyBalance() {
      return this.sendCurrency?.balances.find(
            (balance) => balance.name.toLowerCase() === this.soraNetworkName.toLowerCase()
          );
    },
    transferableSendAmount() {
      return +(this.sendCurrencyBalance?.transferable ?? 0);
    },
    receiveCurrencyBalance() {
      return this.receiveCurrency?.balances.find(
        (balance) => balance.name.toLowerCase() === this.soraNetworkName.toLowerCase()
      );
    },
    transferableReceiveAmount() {
      return +(this.receiveCurrencyBalance?.transferable ?? 0);
    },
    // '' without a trusted price: the inputs, the preview and the confirmation then say "Price unavailable".
    sendValue() {
      if (this.sendAssetPrice === null) return '';

      return getCostOfAssets(+(this.sendAmount ?? 0), this.sendAssetPrice, 'string') as string;
    },
    receiveValue() {
      if (this.receiveAssetPrice === null) return '';

      return getCostOfAssets(+(this.receiveAmount ?? 0), this.receiveAssetPrice, 'string') as string;
    },
  },
  watch: {
    'soraNetwork.chainId'(_chainId: string | undefined, previous: string | undefined) {
      if (previous) this.resetSwapContext();
      else void this.readSwapReceipt();
    },
    fee() {
      if (this.step === 2 && !this.showConfirmationPasswordPopup) this.back();
    },
    'accountsStore.selectedWallet.address'() {
      this.resetSwapContext();
    },
    canMutate(enabled: boolean) {
      // A balance refresh during settlement must not destroy the result popup.
      if (this.showConfirmationPasswordPopup && this.runtimeAvailable) return;
      if (!enabled) {
        this.clearSwapInterval();
        this.step = 1;
        this.showConfirmationPasswordPopup = false;
      } else if (this.quoteActive && this.step === 1) {
        void this.checkSwap();
      }
    },
  },
  beforeUnmount() {
    this.receiptRead += 1;
    this.quoteActive = false;
    this.clearSwapInterval();
  },
  created() {
    void this.readSwapReceipt();
    this.updateComponentParams();
  },
  activated() {
    void this.readSwapReceipt();
    this.quoteActive = true;
    this.updateComponentParams();
    if (this.canMutate && this.step === 1) void this.checkSwap();
  },
  deactivated() {
    this.receiptRead += 1;
    this.quoteActive = false;
    this.clearSwapInterval();
    this.showConfirmationPasswordPopup = false;
    this.selectAssetType = '';
        this.step = 1;
  },
  methods: {
    resetSwapContext() {
      void this.readSwapReceipt();
      this.clearSwapInterval();
      this.sendAmount = '';
      this.receiveAmount = '';
      this.step = 1;
      this.showConfirmationPasswordPopup = false;
    },
    isReceiptCurrent(revision: number, walletAddress: string, genesis: string) {
      return revision === this.receiptRead && walletAddress === this.accountsStore.selectedWallet?.address &&
        genesis === swapReceiptGenesis(this.soraNetwork?.chainId);
    },
    async readSwapReceipt() {
      const revision = ++this.receiptRead;
      this.previousSwapHash = '';
      this.receiptStatus = undefined;
      this.receiptOperation = undefined;
      const genesis = swapReceiptGenesis(this.soraNetwork?.chainId);
      const address = this.accountsStore.selectedWallet?.address;
      if (!genesis || !address) return;
      this.receiptOperation = 'read';
      try {
        const account = encodeAddress(decodeAddress(address), 69);
        const saved = await withTimeout(new SoraSwapJournal(account, genesis).stored(), 15_000,
          () => new Error('Swap receipt storage timed out'));
        if (!this.isReceiptCurrent(revision, address, genesis)) return;
        this.previousSwapHash = saved?.hash ?? '';
        this.receiptStatus = saved?.status;
      } catch {
        if (!this.isReceiptCurrent(revision, address, genesis)) return;
        this.receiptStatus = 'unavailable';
      }
      this.receiptOperation = undefined;
      if (this.previousSwapHash || this.receiptStatus) {
        this.clearSwapInterval();
        this.showConfirmationPasswordPopup = false;
        this.step = 1;
      }
    },
    async updateSwapReceipt(acknowledge: boolean) {
      if (!this.quoteActive || this.receiptOperation) return;
      const hash = this.previousSwapHash;
      if (!hash) return this.readSwapReceipt();
      const walletAddress = this.accountsStore.selectedWallet?.address;
      const genesis = swapReceiptGenesis(this.soraNetwork?.chainId);
      const outcome = this.receiptAcknowledgment;
      if (!walletAddress || !genesis || (acknowledge ? !outcome : this.receiptFinal)) return;

      const revision = ++this.receiptRead;
      this.receiptOperation = acknowledge ? 'acknowledge' : 'check';
      let result;
      try {
        result = await withTimeout(swapReceiptStatus({
          walletAddress, genesis, hash, ...(acknowledge && outcome ? { acknowledge: outcome } : {}),
        }), SWAP_STATUS_TIMEOUT, () => new Error('Swap status timed out'));
      } catch {
        result = 'unavailable' as const;
      }
      if (!this.isReceiptCurrent(revision, walletAddress, genesis) || this.previousSwapHash !== hash) return;
      this.receiptOperation = undefined;
      if (result === 'changed' || (result === 'cleared' && acknowledge)) {
        // Another tab can have replaced this receipt. Never reuse the old quote or approval.
        this.resetSwapContext();
        return;
      }
      this.receiptStatus = typeof result === 'string' && Object.hasOwn(receiptMessages, result)
        ? result as ReceiptStatus : 'unavailable';
    },
    copySwapReceipt() {
      if (this.previousSwapHash) setClipboard(this.previousSwapHash);
    },
    updateComponentParams() {
      const { reset, restPriceXOR, assetId } = this.$route.params;

          if (reset !== undefined) {
            this.receiveAssetId = '';
            this.sendAmount = '';
            this.receiveAmount = '';
          } else if (restPriceXOR) {
            this.receiveAssetId = SORA_XOR_ASSET_ID;
            this.receiveAmount = restPriceXOR;
            this.isExchangeB = true;
          }

          this.sendAssetId = assetId ?? SORA_XOR_ASSET_ID;

          // A pair handed over by the portfolio dashboard (src/portfolio/dashboard/handoff.ts): the pay asset and the
          // asset to receive, never an amount. A build without the dashboard folds this away.
          if (process.env.FW_PORTFOLIO_DASHBOARD === 'true') {
            const pair = swapPairFromQuery(this.$route.query);

            // The pay asset follows the route as it does for `assetId`; the rest is set once per hand-off, so coming back
            // to this screen (it is kept alive) does not clear what the person has entered since.
            if (pair) {
              const handedOver = `${pair.from}>${pair.to ?? ''}`;

              this.sendAssetId = pair.from;
              if (handedOver !== this.handedOverPair) {
                this.receiveAssetId = pair.to ?? '';
                this.sendAmount = '';
                this.receiveAmount = '';
                this.handedOverPair = handedOver;
              }
            } else this.handedOverPair = '';
          }
    },
    async checkSwap() {
      this.clearSwapInterval();
      this.quoteError = false;
      if (this.isExchangeB) this.sendAmount = '';
      else this.receiveAmount = '';
      if (this.previousSwapHash || this.receiptStatus) return;
      if (!this.quoteActive || !this.runtimeAvailable || !this.hasUsableAssets) return;
      if (!this.sendAssetId || !this.receiveAssetId || this.sendAssetId === this.receiveAssetId) return;
      const amount = new FPNumber(this.isExchangeB ? this.receiveAmount : this.sendAmount);
      if (!amount.isFinity() || !amount.gt(0)) return;

      const generation = this.quoteGeneration;
      const account = this.accountsStore.selectedWallet.address;
      const createSwap = async () => {
        if (generation !== this.quoteGeneration || this.quotePending || !this.runtimeAvailable || !this.hasUsableAssets) return;
        const requestId = ++this.quoteRequestId;
        const exactOutput = this.isExchangeB;
        const input = {
          network: this.soraNetworkName,
          amountA: this.sendAmount,
          amountB: this.receiveAmount,
          assetAId: this.sendAssetId,
          assetBId: this.receiveAssetId,
          slippage: this.slippage,
          symbolA: this.sendAssetName,
          symbolB: this.receiveAssetName,
          isExchangeB: exactOutput,
          marketType: this.marketType,
        };
        const isCurrent = () => generation === this.quoteGeneration && requestId === this.quoteRequestId &&
          account === this.accountsStore.selectedWallet.address && this.runtimeAvailable && this.hasUsableAssets &&
          input.assetAId === this.sendAssetId && input.assetBId === this.receiveAssetId &&
          input.isExchangeB === this.isExchangeB && input.slippage === this.slippage && input.marketType === this.marketType &&
          (exactOutput ? input.amountB === this.receiveAmount : input.amountA === this.sendAmount);
        this.quotePending = true;
        this.quoteReady = false;
        try {
          const result = await withTimeout(checkSwap(input), SWAP_QUOTE_TIMEOUT, () => new Error('Swap quote timed out'));
          if (!isCurrent()) return;
          if (exactOutput) this.sendAmount = result.amountA;
          else this.receiveAmount = result.amountB;
          this.tx = result.swapOptions ?? {} as SwapOptions;
          this.quoteFee = result.networkFee;
          this.minMaxAmount = result.minMaxValue;
          this.AToB = result.AToB;
          this.BToA = result.BToA;
          this.route = result.route;
          this.quoteError = false;
          this.quoteReady = Boolean(result.swapOptions);
        } catch {
          if (!isCurrent()) return;
          if (exactOutput) this.sendAmount = '';
          else this.receiveAmount = '';
          this.tx = {} as SwapOptions;
          this.quoteFee = undefined;
          this.quoteError = true;
        } finally {
          if (generation === this.quoteGeneration && requestId === this.quoteRequestId) this.quotePending = false;
        }
      };
      this.swapInterval = setInterval(() => { void createSwap(); }, SWAP_INTERVAL_RECALCULATE);
      await createSwap();
    },
    clearSwapInterval() {
      clearInterval(this.swapInterval);
      this.swapInterval = undefined;
      this.quoteGeneration += 1;
      this.quoteRequestId += 1;
      this.quotePending = false;
      this.quoteReady = false;
      this.quoteFee = undefined;
      this.review = undefined;
      this.tx = {} as SwapOptions;
    },
    closeForm() {
      if (this.showSettings) {
            this.toggleSettingsVisibility();

            return;
          }

          this.clearSwapInterval();
          this.$router.back();
    },
    async updateSendAmount(value: string) {
      this.isExchangeB = false;
          this.sendAmount = value;

          await this.checkSwap();
    },
    async updateReceiveAmount(value: string) {
      this.isExchangeB = true;
          this.receiveAmount = value;

          await this.checkSwap();
    },
    toggleSelectedAsset(value: string) {
      if (this.isSendAssetType) this.sendAssetId = value;
          else this.receiveAssetId = value;

          this.checkSwap();
          this.toggleSelectAssetPopupVisibility('');
    },
    confirmationPasswordPopupClose(closeForm: boolean) {
      void this.readSwapReceipt();
      this.showConfirmationPasswordPopup = false;

          if (closeForm) {
            this.sendAmount = '';
            this.receiveAmount = '';
            this.step = 1;

            this.clearSwapInterval();
          }
    },
    handlerFilter(value: string) {
      this.filterValue = value;
    },
    toggleSelectAssetPopupVisibility(value: 'send' | 'receive' | '') {
      if (this.selectAssetType !== '') this.selectAssetType = '';
          else this.selectAssetType = value;

          this.filterValue = '';
    },
    async proceed() {
      if (this.showSettings) {
            this.marketType = this.temporaryMarketType;
            this.slippage = this.temporarySlippage;
            this.showSettings = false;

            await this.checkSwap();
          } else if (this.buttonPreviewDisabled) return;
          else if (this.step === 1) {
            if (!this.sendCurrency) return;
            this.review = {
              tx: { ...this.tx, walletAddress: this.accountsStore.selectedWallet.address, approvedMaxFee: this.fee },
              currency: { ...this.sendCurrency },
              value: this.sendValue,
              priceUnavailable: this.sendAssetPrice === null,
            };
            // Keep the exact quote the user is reviewing until they return to editing.
            clearInterval(this.swapInterval);
            this.swapInterval = undefined;
            this.quoteGeneration += 1;
            this.quoteRequestId += 1;
            this.step += 1;
          }
          else this.showConfirmationPasswordPopup = true;
    },
    resetSettings() {
      this.temporaryMarketType = MarketType.SMART;
          this.temporarySlippage = 0.5;

          this.proceed();
    },
    toggleSettingsVisibility() {
      this.showSettings = !this.showSettings;
          this.temporaryMarketType = this.marketType;
          this.temporarySlippage = this.slippage;
    },
    swapAssets() {
      if (this.receiveAssetId === '') return;

          const sendAssetId = this.sendAssetId;

          if (this.isExchangeB) this.sendAmount = this.receiveAmount;
          else this.receiveAmount = this.sendAmount;

          this.isExchangeB = !this.isExchangeB;
          this.sendAssetId = this.receiveAssetId;
          this.receiveAssetId = sendAssetId;

          this.checkSwap();
    },
    back() {
      if (this.step === 1) this.closeForm();
          else {
            this.step -= 1;
            void this.checkSwap();
          }
    },
    updateMarketType(value: MarketType) {
      this.temporaryMarketType = value;
    },
    updateSlippage(value: number) {
      this.temporarySlippage = value;
    },
    calcTransferableXor() {
      const balance = this.currencyXOR?.balances.find(
            ({ name }) => name.toLowerCase() === this.soraNetworkName.toLowerCase()
          );

          return balance?.transferable?.toString() ?? '0';
    },
    calcTransferableSendMinusFee() {
      return calcTransferableSendMinusFee(this.sendCurrency, this.soraNetworkName, this.fee);
    },
    setMax() {
      this.isExchangeB = false;
          this.sendAmount = this.calcTransferableSendMinusFee();

          this.checkSwap();
    },
  },
});
</script>

<style lang="scss" scoped>
.row {
  margin: 0 16px;
  height: 55px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-bottom: $secondary-border;

  .fiat-info {
    text-align: right;
    display: flex;
    flex-direction: column;
    max-width: 300px;
    overflow: hidden;
    text-overflow: ellipsis;

    .price {
      color: $gray-color;
    }
  }
}

.buttons {
  display: flex;
  justify-content: space-between;
  margin-top: 10px;
}

.img {
  height: 20px;
  width: 20px;
}

.swap-icon-disable {
  cursor: not-allowed !important;
  background-color: rgb(29, 29, 29) !important;
}

.swap {
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.banner-pools {
  margin-top: 10px;
}

.swap-content {
  color: $default-white;

  .swap-receipt {
    overflow-wrap: anywhere;
    font-size: 0.75rem;
    user-select: text;
  }

  .capability-state {
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr);
    gap: 10px;
    margin-bottom: 14px;
    padding: 12px;
    border: $default-border;
    border-radius: 10px;
    background: $secondary-background-color;
    text-align: left;

    &__icon {
      width: 22px;
      color: $grayish-white;
    }

    div,
    span {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    span {
      color: $gray-color;
      font-size: 0.72rem;
      line-height: 1.3;
    }
  }

  .receive-input {
    margin: 7px 0 14px;
  }

  .swap-icon {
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

    &:hover {
      background-color: rgb(34, 32, 32);
    }
  }
}
</style>
