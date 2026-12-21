<template>
  <Popup :headerType="headerType" sizeWidth="big" :headerText="popupHeader" @handlerClose="close" :zIndex="399">
    <div class="popup-content">
      <SignMobile v-if="!transactionState" @onSign="makeExtrinsic" @onCancel="close" />

      <!-- Every operation shows its seal while it is on its way (brand kit v4); the loader stays for anything else. -->
      <Loader v-if="isTransactionPending && !showsSeal" />

      <template v-else-if="isTransactionFinished || showsSeal">
        <p v-if="isFailed" class="transaction-error-message" data-testid="transactionErrorMessage">
          {{ transactionErrorText }}
        </p>

        <FButton
          v-if="showsUnlockAccount"
          text="accountAccess.unlockAccount"
          width="100%"
          size="small"
          fontSize="small"
          data-testid="unlockAccountBtn"
          @click="openAccountAccess"
        />

        <!-- An earlier EVM send of unknown outcome holds the account on this network: offer to cancel it. -->
        <template v-if="evmCancelTarget">
          <template v-if="evmCancel.fee">
            <p class="transaction-unconfirmed-message" data-testid="evmCancelConfirm">
              {{ $t('assets.evmCancelPreviousSendConfirm') }}
            </p>
            <div class="transfer-value" data-testid="evmCancelFee">
              {{ $t('assets.networkFee') }} ≤ {{ formatTransferAmount(evmCancel.fee, $i18n?.locale) }} {{ evmCancelSymbol }}
            </div>
            <div class="evm-cancel-actions">
              <FButton
                text="common.no"
                width="48%"
                size="small"
                fontSize="small"
                type="secondary"
                data-testid="evmCancelNoBtn"
                :border="false"
                @click="evmCancel.fee = ''"
              />
              <FButton
                text="common.yes"
                width="48%"
                size="small"
                fontSize="small"
                data-testid="evmCancelYesBtn"
                :disabled="evmCancel.busy"
                @click="confirmEvmCancel"
              />
            </div>
          </template>
          <FButton
            v-else-if="!evmCancel.sent"
            text="assets.evmCancelPreviousSend"
            width="100%"
            size="small"
            fontSize="small"
            type="secondary"
            data-testid="evmCancelPreviousSendBtn"
            :disabled="evmCancel.busy"
            @click="quoteEvmCancel"
          />
          <p v-if="evmCancel.message" class="transaction-unconfirmed-message" data-testid="evmCancelMessage">
            {{ $t(evmCancel.message) }}
          </p>
          <!-- The network cannot say what became of the earlier send: the user looks its hash up. -->
          <template v-if="evmCancel.hash">
            <code class="transaction-hash" data-testid="evmCancelHash">{{ evmCancel.hash }}</code>
            <FButton
              text="common.copyHash"
              class="copy-hash"
              iconName="copy"
              type="secondary"
              size="small"
              data-testid="copyEvmCancelHashBtn"
              @click="copyEvmCancelHash"
            />
            <Tooltip text="common.copied" target=".copy-hash" placement="top" trigger="click" />
          </template>
        </template>

        <p v-if="isUnconfirmed && !unknownTransactionHash" class="transaction-unconfirmed-message" data-testid="transactionUnconfirmedMessage">
          {{ transactionErrorText }}
        </p>
        <template v-if="unknownTransactionHash">
          <p class="transaction-unconfirmed-message" data-testid="transactionUnknownMessage">
            {{ transactionErrorText }}
          </p>
          <code class="transaction-hash" data-testid="unknownTransactionHash">
            <span data-testid="transactionHash">{{ unknownTransactionHash }}</span>
          </code>
          <FButton
            text="common.copyHash"
            class="copy-hash"
            iconName="copy"
            type="secondary"
            size="small"
            data-testid="copyUnknownHashBtn"
            @click="copyUnknownHash"
          />
          <Tooltip text="common.copied" target=".copy-hash" placement="top" trigger="click" />
        </template>

        <template v-if="extrinsicType !== 'nft'">
          <div class="descriptions" :class="{ 'descriptions--ignite': showsSeal, 'descriptions--ignite-wide': showsSeal && secondIcon }">
            <!--
              Brand kit v4: the seal draws round the operation while it is on its way; when the network accepts it the
              seal closes and ignites (kit v3), with the send sound for a send. A failure breaks it.
            -->
            <SealFigure v-if="showsSeal" class="send-ignite" :size="sealSize" :stage="sealStage" :failed="isFailed" />
            <ExternalLogo v-if="firstIconUrl" :name="firstIconUrl" :width="30" class="asset-icon" />

            <template v-if="secondIcon">
              <Icon icon="chevron-right" />

              <ExternalLogo :name="secondIconUrl" :width="30" class="asset-icon" />
            </template>
          </div>

          <!-- Changing a stake moves locked funds. The network fee is a separate estimate,
               and payout amounts can even be denominated in a different token. -->
          <template v-if="isStaking && isSuccess">
            <template v-if="stakingAmountLabel">
              <div class="transfer-value">{{ $t(stakingAmountLabel) }}</div>
              <div class="transfer-amount" data-testid="confirmedTransferAmount">
                {{ formatTransferAmount(amount, $i18n?.locale) }} {{ currency?.symbol?.toUpperCase() }}
              </div>
            </template>
            <div v-if="fee" class="transfer-value staking-fee" data-testid="stakingReceiptFee">
              {{ $t('assets.networkFee') }} ≈ {{ formatTransferAmount(fee, $i18n?.locale) }}
              {{ (feeSymbol || currency?.symbol)?.toUpperCase() }}
            </div>
          </template>
          <template v-else-if="showsAmount && isTransactionFinished">
            <div class="transfer-amount" data-testid="confirmedTransferAmount">{{ transferAmountString }}</div>

            <div v-if="!fixedSwapOutput" class="transfer-value" data-testid="confirmedTransferValue">{{ transferValueString }}</div>
          </template>
          <SwapStatus v-else-if="isTransactionPending && extrinsicType === 'swap'" :stage="swapProgress" />
          <!-- While the seal waits, the amount's lines keep their room, so the figure does not move when they arrive. -->
          <template v-else-if="showsSeal && isTransactionPending">
            <div class="transfer-amount transfer-room" aria-hidden="true">&nbsp;</div>

            <div class="transfer-value transfer-room" aria-hidden="true">&nbsp;</div>
          </template>

          <FButton
            v-if="isUnconfirmed && historyRoute"
            text="assets.history"
            iconName="arrow-link"
            iconColor="pink"
            width="100%"
            size="small"
            fontSize="small"
            type="secondary"
            data-testid="viewHistoryBtn"
            :border="false"
            @click="openHistory"
          />
          <template v-if="settledTransactionHash">
            <code ref="settledHash" class="transaction-hash" data-testid="settledTransactionHash">{{ settledTransactionHash }}</code>
            <FButton
              text="common.copyHash"
              class="copy-hash"
              iconName="copy"
              type="secondary"
              size="small"
              data-testid="copySettledHashBtn"
              @click="copySettledHash"
            />
            <Tooltip text="common.copied" target=".copy-hash" placement="top" trigger="click" />
          </template>
        </template>

        <template v-else>
          <div v-if="!isUnconfirmed" class="icon-circle" :class="{ 'icon-circle--ignite': showsSeal }">
            <SealFigure v-if="showsSeal" class="send-ignite" :size="IGNITE_SIZE" :stage="sealStage" :failed="isFailed" />
            <Icon
              v-if="isTransactionFinished"
              :icon="isFailed ? 'close' : 'check'"
              className="icon__lock-green"
              :iconColor="isFailed ? 'error' : 'success'"
              class="icon-check"
            />
          </div>

          <template v-if="hash || unknownTransactionHash">
            <span v-if="isSuccess" class="nft-success-msg" data-testid="nftSuccessMsg">{{ $t('nft.txSuccessMessage') }}</span>

            <FButton
              v-if="!unknownTransactionHash"
              text="common.copyHash"
              class="copy-hash"
              iconName="copy"
              iconColor="pink"
              width="100%"
              size="small"
              fontSize="small"
              type="secondary"
              data-testid="copyHashBtn"
              :border="false"
              @click="copyHash"
            />

            <FButton
              v-if="nftExplorerUrl"
              text="ux.openExplorer"
              iconName="arrow-link"
              iconColor="pink"
              width="100%"
              size="small"
              fontSize="small"
              type="secondary"
              data-testid="viewInEtherscanBtn"
              :border="false"
              @click="openExplorer"
            />

            <FButton
              text="common.close"
              width="100%"
              size="small"
              fontSize="small"
              type="secondary"
              data-testid="closeBtn"
              :border="false"
              @click="close"
            />

            <Tooltip v-if="!unknownTransactionHash" text="common.copied" target=".copy-hash" placement="top" trigger="click" />
          </template>
        </template>
      </template>
    </div>
  </Popup>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import type { RequestStaking } from '@extension-base/services/staking-service/types';
import type { NftSendTx } from '@extension-base/services/nft-service/types';
import type {
  RequestCheckTransfer,
  RequestTransfer,
  RequestCrossChain,
  RequestSwap,
  ResponseMakeSwap,
  SwapProgress,
  ResponseNftTransfer,
  BasicTxResponse,
  RequestEvmCancelPreviousSend,
} from '@extension-base/background/types/types';
import type { SwapReceiptRequest } from '@extension-base/stores/SoraSwapJournal';
import type { RequestPool } from '@extension-base/services/pools-service/types';
import type { PoolsOperation } from '@/interfaces/pools';
import { type StakingOperation } from '@/interfaces';
import {
  checkEvmCancel,
  makeSwap,
  makeTransfer,
  makeCrossChain,
  makeEvmCancel,
  makeStaking,
  makePool,
  swapReceiptStatus,
} from '@/extension/messaging';
import { withTimeout } from '@/util/endpointFailover';
import BaseApi from '@/util/BaseApi';
import { addNumbers, formatTransferAmount } from '@/helpers/numbers';
import SignMobile from '@/screens/wallet&asset/SignMobile.vue';
import SwapStatus from '@/screens/polkaswap/swap/SwapStatus.vue';
import SealFigure from '@/components/SealFigure.vue';
import { playSound, prepareSounds } from '@/feel/sound';
import { IS_EXTENSION } from '@/consts/global';
import { sendNft } from '@/extension/messaging/nfts';
import { outcomeShown } from '@/extension/messaging/outcomeShown';
import { isSameString, setClipboard } from '@/helpers';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import {
  getSettledTransactionHash,
  getTransactionFailurePresentation,
  getTransactionOutcome,
  getUnknownTransactionHash,
  isAccountAccessFailure,
} from '@/helpers/transactionFailure';
import { getAccountAccessErrorLocaleKey } from '@/helpers/transferErrors';

// Components.AssetHistory and Components.AccountAccessRecovery. The route table is not imported
// here: it imports screens that embed this popup.
const ASSET_HISTORY_ROUTE = 'AssetHistory';
const SENDS = ['transfer', 'crossChain', 'nft'];
const ACCOUNT_ACCESS_ROUTE = 'AccountAccessRecovery';
const EVM_UNVERIFIED_KEY = 'assets.evmPreviousSendUnverified';

/** Settles when the page is visible: at once, or when the user comes back to a hidden tab or window. */
const pageVisible = () =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      document.removeEventListener('visibilitychange', check);
      resolve();
    };

    document.addEventListener('visibilitychange', check);
    check();
  });

export default defineComponent({
  name: 'ConfirmationPasswordPopup',
  components: { SignMobile, SealFigure, SwapStatus },
  props: {
    amount: { type: String, default: '0' },
    value: { type: String, default: '0' },
    priceUnavailable: { type: Boolean, default: false },
    fee: { type: String, default: '0' },
    feeValue: { type: String, default: '0' },
    feeSymbol: String,
    firstIcon: String,
    secondIcon: String,
    currency: Object,
    tx: Object,
    extrinsicType: String,
    disclaimerAccepted: { type: Boolean, default: false },
  },
  data() {
    return {
      isExtension: IS_EXTENSION,
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
      hash: undefined,
      signedPayload: null,
      transactionState: null,
      swapProgress: null as SwapProgress | null,
      swapWalletAddress: '',
      closing: false,
      transactionResponse: null as BasicTxResponse | ResponseNftTransfer | null,
      // The cancel of an earlier EVM send that holds the account: its quoted fee while the user confirms, whether it
      // was sent, and the message about it.
      evmCancel: { busy: false, fee: '', sent: false, message: '', hash: '' },
      // Small enough to stay inside the popup's scroll box around the success mark.
      IGNITE_SIZE: 112,
      // Two tokens (a swap, a pool, a cross-chain send) make a pill as wide as that figure: a larger one keeps them
      // inside its inner ring.
      IGNITE_SIZE_WIDE: 156,
    };
  },
  computed: {
    firstIconUrl() {
      if (this.extrinsicType === 'crossChain')
        return this.networksStore.networks.find(({ name }) => isSameString(name, this.firstIcon))?.icon ?? '';

      const tokenGroup = this.accountsStore.balances.find(({ groupId }) => groupId === this.firstIcon);

      if (tokenGroup) return tokenGroup.icon;

      return this.firstIcon;
    },
    secondIconUrl() {
      if (this.extrinsicType === 'crossChain')
        return (
          this.networksStore.networks.find(({ name }) => name.toLowerCase() === this.secondIcon.toLowerCase())?.icon ??
          ''
        );

      const tokenGroup = this.accountsStore.balances.find(({ groupId }) => groupId === this.secondIcon);

      if (tokenGroup) return tokenGroup.icon;

      return this.secondIcon;
    },
    request() {
      return {
        ...this.tx,
        isMobile: this.isSignMobile,
        ...(this.extrinsicType === 'swap' ? { disclaimerAccepted: this.disclaimerAccepted } : {}),
      };
    },
    transactionAddress() {
      return this.accountsStore.selectedWallet.address;
    },
    isSignMobile() {
      const encodedAddress = BaseApi.encodeAddress(this.transactionAddress);

      return this.accountsStore.accounts.some((account) => account.address === encodedAddress && account.isMobile);
    },
    nftExplorerUrl(): string {
      const hash = this.unknownTransactionHash ?? this.hash;
      if (this.extrinsicType !== 'nft' || !hash) return '';
      const network = this.networksStore.getNetwork((this.tx as NftSendTx).network);
      const explorer = network?.externalApi?.explorers?.find(({ types, url }) =>
        types?.includes('tx') && url?.includes('{value}')
      );
      if (!explorer) return '';
      try {
        const url = new URL(explorer.url.replace('{type}', 'tx').replace('{value}', encodeURIComponent(hash)));
        return url.protocol === 'https:' ? url.href : '';
      } catch {
        return '';
      }
    },
    isSuccess() {
      return this.transactionState === 'success';
    },
    isFailed() {
      return this.transactionState === 'failed';
    },
    // The transfer may already be on the network: it can still go through.
    isUnconfirmed() {
      return this.transactionState === 'unconfirmed';
    },
    unknownTransactionHash() {
      return getUnknownTransactionHash(this.transactionResponse);
    },
    // The account and network of a send stopped by an earlier EVM send of unknown outcome, which the user can cancel.
    evmCancelTarget(): RequestEvmCancelPreviousSend | null {
      if (!this.isFailed || (this.extrinsicType !== 'transfer' && this.extrinsicType !== 'nft')) return null;
      if (getTransactionFailurePresentation(this.transactionResponse).key !== 'assets.evmPreviousSendPending') return null;

      const tx = (this.tx ?? {}) as { from?: unknown; networkKey?: unknown; network?: unknown };
      const networkKey = this.extrinsicType === 'nft' ? tx.network : tx.networkKey;

      return typeof tx.from === 'string' && typeof networkKey === 'string' ? { address: tx.from, networkKey } : null;
    },
    evmCancelSymbol(): string {
      const networkKey = this.evmCancelTarget?.networkKey;
      const network = networkKey ? this.networksStore.getNetwork(networkKey) : undefined;

      return network?.assets?.find(({ isUtility }) => isUtility)?.symbol?.toUpperCase() ?? '';
    },
    fixedSwapOutput() {
      return this.extrinsicType === 'swap' && this.tx?.isExchangeB === true;
    },
    // A failure with no fee to show would read "-0"; nothing left the wallet worth showing.
    showsAmount() {
      // Pool execution returns a status, with no settled token amounts or fee in the first asset.
      if (this.isPool || this.isStaking) return false;
      if (this.extrinsicType === 'swap') return this.isSuccess && (!this.fixedSwapOutput || !!(this.tx?.amountB && this.tx.symbolB));
      return !this.unknownTransactionHash && (this.isSuccess || this.isUnconfirmed || +this.fee > 0);
    },
    historyRoute() {
      const { networkKey } = (this.tx ?? {}) as Partial<RequestCheckTransfer>;
      const assetId = this.currency?.groupId;

      if (this.extrinsicType !== 'transfer' || !networkKey || !assetId) return null;

      const selectedNetwork = this.networksStore.getNetwork(networkKey)?.name ?? networkKey;

      return { name: ASSET_HISTORY_ROUTE, params: { assetId, selectedNetwork } };
    },
    // The account's key waits for a password: nothing was signed, and the next step is to unlock it.
    showsUnlockAccount() {
      return this.isFailed && isAccountAccessFailure(this.transactionResponse);
    },
    settledTransactionHash() {
      return this.extrinsicType === 'crossChain' || this.extrinsicType === 'swap' ? getSettledTransactionHash(this.transactionResponse) : null;
    },
    transactionErrorText() {
      const presentation = getTransactionFailurePresentation(this.transactionResponse, this.feeSymbol || this.currency?.symbol);

      return this.$t(presentation.key, presentation.localeProps ?? {});
    },
    headerType() {
      if (this.isSuccess) return 'success';

      if (this.isFailed) return 'failed';

      return 'pending';
    },
    popupHeader() {
      if (this.isSuccess) return 'assets.transactionDone';

      if (this.isFailed) return 'assets.transactionError';

      if (this.isUnconfirmed) return 'assets.transactionUnconfirmed';

      if (this.isTransactionPending) return this.extrinsicType === 'swap' ? 'swapProgress.title' : 'assets.transactionPending';

      return '';
    },
    transferAmountString() {
      // The receipt confirms the fixed side. The estimated input and its fiat value can change for fixed output.
      if (this.fixedSwapOutput) {
        return `+${formatTransferAmount(this.tx!.amountB, this.$i18n?.locale)} ${this.tx!.symbolB.toUpperCase()}`;
      }
      const symbol = this.currency?.symbol.toUpperCase();
      if (this.extrinsicType === 'swap') return `-${formatTransferAmount(this.amount, this.$i18n?.locale)} ${symbol}`;

      if (this.extrinsicType === 'transfer' || this.extrinsicType === 'crossChain') {
        const amount = this.isSuccess || this.isUnconfirmed ? addNumbers([this.amount, this.fee], 255) : this.fee;
        return `${this.isUnconfirmed ? '' : '-'}${formatTransferAmount(amount, this.$i18n?.locale)} ${symbol}`;
      }

      // Not known to have left the wallet yet, so no minus sign.
      if (this.isUnconfirmed) return `${this.$n(+this.amount + +this.fee, 'decimal')} ${symbol}`;

      const sumValue = +this.amount + +this.fee;
      const value = this.isSuccess ? sumValue : +this.fee;

      return `-${this.$n(value, 'decimal')} ${symbol}`;
    },
    transferValueString() {
      if (this.priceUnavailable) return this.$t('portfolioPage.priceUnavailable');

      const sumValue = +this.value + +this.feeValue;
      const value = this.isSuccess || this.isUnconfirmed ? sumValue : +this.feeValue;

      return `${this.accountsStore.fiatSymbol}${this.$n(value, 'price')}`;
    },
    isTransactionInit() {
      return this.transactionState !== null;
    },
    isTransactionPending() {
      return this.transactionState === 'pending';
    },
    isTransactionFinished() {
      return this.isSuccess || this.isFailed || this.isUnconfirmed;
    },
    // Tokens left the wallet: a transfer, a cross-chain send or an NFT. A failure or an unconfirmed send gets no sound.
    showsIgnite() {
      return this.isSuccess && SENDS.includes(this.extrinsicType);
    },
    // An outcome the wallet cannot tell (unconfirmed) shows no seal.
    showsSeal() {
      return this.isTransactionPending || this.isSuccess || this.isFailed;
    },
    sealSize() {
      return this.secondIcon ? this.IGNITE_SIZE_WIDE : this.IGNITE_SIZE;
    },
    sealStage() {
      if (this.isSuccess) return 'accepted';
      // Block inclusion can be reversed. The swap is still sent even if it needs a new block.
      if (this.swapProgress === 'queued') return 'signed';
      if (this.swapProgress === 'broadcast' || this.swapProgress === 'inBlock' || this.swapProgress === 'retracted') return 'sent';
      return 'ready';
    },
    isTon() {
      return this.accountsStore.selectedWallet.isTon;
    },
    isPool() {
      return this.extrinsicType === 'addLiquidity' || this.extrinsicType === 'removeLiquidity';
    },
    stakingAmountLabel() {
      if (this.extrinsicType === 'payoutRewards') return 'staking.estimatedRewards';
      if (['bond', 'bondExtra', 'unbond', 'rebond', 'redeem'].includes(this.extrinsicType)) return 'staking.' + this.extrinsicType;
      return '';
    },
    isStaking() {
      return (
        this.extrinsicType === 'bond' ||
        this.extrinsicType === 'bondExtra' ||
        this.extrinsicType === 'unbond' ||
        this.extrinsicType === 'rebond' ||
        this.extrinsicType === 'redeem' ||
        this.extrinsicType === 'nominate' ||
        this.extrinsicType === 'setController' ||
        this.extrinsicType === 'setPayee' ||
        this.extrinsicType === 'payoutRewards'
      );
    },
  },
  watch: {
    // Switching away and back must not revive a receipt from an earlier session.
    transactionAddress: { flush: 'sync', handler: 'invalidateSwapWallet' },
    'tx.walletAddress': { flush: 'sync', handler: 'invalidateSwapWallet' },
    showsIgnite(sent: boolean) {
      if (sent) void playSound('send');
    },
  },
  async mounted() {
    prepareSounds();
    this.resetTxStatus();
    this.sendExtrinsic();
  },
  beforeUnmount() {
    this.closing = true;
    this.invalidateSwapWallet();
  },
  methods: {
    formatTransferAmount,
    invalidateSwapWallet() {
      this.swapWalletAddress = '';
    },
    resetTxStatus() {
      this.transactionState = null;
      this.transactionResponse = null;
      this.swapProgress = null;
    },
    displayedSwapReceipt(): SwapReceiptRequest | undefined {
      const walletAddress = this.swapWalletAddress;
      if (this.extrinsicType !== 'swap' || !walletAddress || walletAddress !== this.transactionAddress ||
          walletAddress !== this.tx?.walletAddress) return;

      const response = this.transactionResponse as ResponseMakeSwap | null;
      const genesis = response?.swapReceiptGenesis;
      const hash = this.settledTransactionHash;
      // A result that arrived in the same tick as dismissal may never have been displayed.
      if (!response || response.previousSwap || response.passwordError || typeof genesis !== 'string' ||
          !/^[0-9a-f]{64}$/u.test(genesis) || !hash || (this.$refs.settledHash as HTMLElement | undefined)?.textContent !== hash) return;

      if (this.isSuccess && response.status === true) return { walletAddress, genesis, hash, acknowledge: 'succeeded' };
      if (this.isFailed && response.status === false && Array.isArray(response.errors) &&
          response.errors.length === 1 && response.errors[0]?.message === 'sora_swap_dispatch_failed') {
        return { walletAddress, genesis, hash, acknowledge: 'failed' };
      }
    },
    async close() {
      if (this.closing) return;
      this.closing = true;
      try {
        const receipt = this.displayedSwapReceipt();
        if (receipt) {
          await withTimeout(swapReceiptStatus(receipt), 1_000, () => new Error('swap_receipt_timeout'));
        }
      } catch {
        // A disconnect leaves the saved receipt available for review when the form reopens.
      }
      this.$emit('close', this.isTransactionInit);

      if (this.isTransactionPending || this.isTransactionFinished) this.resetTxStatus();
    },
    copyHash() {
      setClipboard(this.hash ?? '');
    },
    copyUnknownHash() {
      setClipboard(this.unknownTransactionHash ?? '');
    },
    copyEvmCancelHash() {
      setClipboard(this.evmCancel.hash);
    },
    copySettledHash() {
      setClipboard(this.settledTransactionHash ?? '');
    },
    async makeExtrinsic() {
      const callback = (data: BasicTxResponse) => {
        // транзакция может не пройти даже после отправки в блокчейн
        this.applyTransactionResponse(data);
      };

      if (this.extrinsicType === 'transfer') return makeTransfer(this.request as RequestTransfer, callback);

      if (this.extrinsicType === 'crossChain') return makeCrossChain(this.request as RequestCrossChain, callback);

      if (this.extrinsicType === 'swap') {
        const request = this.request as RequestSwap;
        this.swapWalletAddress = request.walletAddress === this.transactionAddress ? request.walletAddress : '';
        return makeSwap(request, (stage) => {
          if (this.isTransactionPending) this.swapProgress = stage;
        });
      }

      if (this.extrinsicType === 'nft') return sendNft(this.request as NftSendTx);

      if (this.isStaking)
        return makeStaking({
          type: this.extrinsicType as StakingOperation,
          params: this.request as RequestStaking,
        });

      if (this.isPool)
        return makePool({
          type: this.extrinsicType as PoolsOperation,
          params: this.request as RequestPool,
        });
    },
    /** Prices the cancel of the earlier send, then asks the user to confirm it with that fee. Nothing is signed. */
    async quoteEvmCancel() {
      const target = this.evmCancelTarget;
      if (!target || this.evmCancel.busy) return;
      this.evmCancel = { busy: true, fee: '', sent: false, message: '', hash: '' };
      try {
        const quote = await checkEvmCancel(target);

        if (typeof quote?.fee === 'string' && !quote.errors?.length) this.evmCancel.fee = quote.fee;
        else this.showEvmCancelStop({ status: false, outcome: quote?.outcome, transactionHash: quote?.transactionHash, errors: quote?.errors ?? [] });
        void this.confirmShown(quote);
      } catch {
        this.evmCancel.message = 'assets.transactionFailedDetails';
      } finally {
        this.evmCancel.busy = false;
      }
    },
    /** Why the cancel stopped, with the earlier send's hash when the network cannot say what became of that send. */
    showEvmCancelStop(response: BasicTxResponse) {
      this.evmCancel.message = getTransactionFailurePresentation(response).key;
      if (this.evmCancel.message === EVM_UNVERIFIED_KEY) this.evmCancel.hash = getUnknownTransactionHash(response) ?? '';
    },
    /** Cancels the earlier send within the fee the user confirmed. */
    async confirmEvmCancel() {
      const target = this.evmCancelTarget;
      const approvedMaxFee = this.evmCancel.fee;
      if (!target || !approvedMaxFee || this.evmCancel.busy) return;
      this.evmCancel.busy = true;
      try {
        const result = await makeEvmCancel({ ...target, approvedMaxFee });

        // Sent, or perhaps sent: the next send learns whether the cancel or the earlier transfer went through.
        if (getTransactionOutcome(result) !== 'failed' && getTransactionFailurePresentation(result).key !== EVM_UNVERIFIED_KEY) {
          this.evmCancel.sent = true;
          this.evmCancel.message = 'assets.evmCancelSent';
        } else this.showEvmCancelStop(result);
        void this.confirmShown(result);
      } catch {
        this.evmCancel.message = 'assets.transactionFailedDetails';
      } finally {
        this.evmCancel.busy = false;
        this.evmCancel.fee = '';
      }
    },
    openHistory() {
      if (this.historyRoute) this.$router.push(this.historyRoute);
    },
    openAccountAccess() {
      const from = (this.tx as { from?: unknown } | undefined)?.from;
      const address = typeof from === 'string' && from ? from : this.transactionAddress;

      // Leaving the screen closes the popup; its own close would also close the form and navigate.
      this.$router.push({ name: ACCOUNT_ACCESS_ROUTE, query: { address } });
    },
    openExplorer() {
      if (this.nftExplorerUrl) window.open(this.nftExplorerUrl, '_blank', 'noopener,noreferrer');
    },
    async sendExtrinsic() {
      this.transactionState = 'pending';

      try {
        const isTon = this.isTon;
        const results = await this.makeExtrinsic();

        if (this.extrinsicType === 'nft') {
          const result = results as ResponseNftTransfer;

          this.hash = result.hash;
        }

        // Local SORA operations return only after their on-chain completion.
        // аналогично для TON экосистемы
        if (isTon || this.isStaking || this.isPool || this.extrinsicType === 'swap' || this.extrinsicType === 'nft')
          this.applyTransactionResponse(results as BasicTxResponse | ResponseNftTransfer | undefined);
        // A cross-chain send reports its outcome through the subscription callback, then answers with the same
        // outcome. The response only matters while nothing has settled the state yet: an early rejection (nothing
        // was subscribed) arrives only here, and it must not leave the popup pending forever.
        else if (this.extrinsicType === 'crossChain' && this.transactionState === 'pending')
          this.applyTransactionResponse(results as BasicTxResponse | undefined);
      } catch (error) {
        // A key that waits for its password fails before anything is signed; say so instead of "failed".
        this.applyTransactionResponse(
          getAccountAccessErrorLocaleKey(error)
            ? { status: false, errors: [{ message: (error as Error).message }] }
            : undefined
        );
      }
    },
    applyTransactionResponse(response: BasicTxResponse | ResponseNftTransfer | undefined) {
      this.transactionResponse = response ?? null;
      this.transactionState = getTransactionOutcome(response);
      if (SENDS.includes(this.extrinsicType)) void this.confirmShown(response);
    },
    /**
     * Tells the background once this answer is on screen: until then it keeps the send's record, and the account's next
     * send says what became of it. A dialog that was closed, left or locked away meanwhile never says so.
     */
    async confirmShown(answer?: object | null) {
      await this.$nextTick();
      await pageVisible();
      if (answer && !this.closing) await outcomeShown(answer);
    },
  },
});
</script>

<style lang="scss" scoped>
.popup-content {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-around;
  gap: 5px;
  padding: 0 25px;
  min-height: 175px;

  .transaction-hash {
    overflow-wrap: anywhere;
  }

  .transaction-error-message,
  .transaction-unconfirmed-message {
    color: $reject-color;
    font-size: 0.875rem;
    line-height: 1.25rem;
    margin: 0;
    max-width: 280px;
    overflow-wrap: anywhere;
    text-align: center;
  }

  .transaction-unconfirmed-message {
    color: $simple-orange-color;
  }

  .icon__lock-green {
    width: 30px;
    height: 30px;
  }

  .text {
    font-weight: 700;
    font-size: 1.125em;
    width: 250px;
  }

  .row {
    margin-top: 15px;
  }

  .descriptions {
    position: relative;
    display: flex;
    justify-content: space-between;
    background: $secondary-background-color;
    border-radius: 50px;
    margin-bottom: 20px;
    padding: 12px;

    .s-icon-arrows-arrow-right-24 {
      color: $gray-2-color;
      font-size: 1.875em !important;
      margin: 0 10px;
    }

    .asset-icon {
      border-radius: 50%;
    }
  }

  .transfer-amount {
    overflow-wrap: anywhere;
    font-weight: 800;
    font-size: 1.25rem;
    margin-bottom: 10px;
  }

  .transfer-value {
    font-size: 1em;
    color: $gray-color;
  }

  .staking-fee {
    overflow-wrap: anywhere;
  }

  .evm-cancel-actions {
    display: flex;
    justify-content: space-between;
    width: 100%;
  }

  .transfer-room {
    visibility: hidden;
  }

  .nft-img {
    margin-left: auto;
    margin-right: auto;
    width: 150px;
    height: 150px;
  }

  .nft-finished {
    display: flex;
    flex-flow: column;
    justify-content: space-between;
  }

  .nft-success-msg {
    color: $gray-color;
    font-size: 1em;
    font-weight: 400;
  }

  .icon-circle {
    position: relative;
    background-color: #ffffff08;
    border-radius: 50%;
    padding: 21px;
  }

  .descriptions--ignite,
  .icon-circle--ignite {
    margin-top: 18px;
  }

  // The larger figure and its stars' glow reach about 56 px above and below the pill.
  .descriptions--ignite-wide {
    margin-block: 56px;
  }

  .send-ignite {
    position: absolute;
    left: 50%;
    top: 50%;
    z-index: 0;
    translate: -50% -50%;
  }

  .descriptions > :not(.send-ignite),
  .icon-circle > :not(.send-ignite) {
    position: relative;
    z-index: 1;
  }
}
</style>
