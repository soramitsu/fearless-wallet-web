<template>
  <AboveForm
    :header="header"
    :fullScreen="true"
    :showBackIcon="showBackIcon"
    @handlerBack="onBack"
    @closeHandler="onClose"
  >
    <div class="nft-send-form">
      <div class="container">
        <template v-if="showSendForm">
          <RecipientInput :value="formInfo.to" :isError="incorrectRecipient" @update="setRecipient" />
          <p v-if="pasteFailed" role="alert">{{ $t('assets.pasteFailed') }}</p>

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

          <InfoRow
            text="assets.networkFee"
            :value="formatFeeString"
            :hideLastBorder="true"
            data-testid="networkFeeValue"
          />
          <FButton
            v-if="feeQuote.error === 'estimationFailed' || feeQuote.error === 'insufficientFunds'"
            data-testid="retryNftFee"
            text="ux.retry"
            @click="feeQuote.retry"
          />
        </template>

        <template v-else-if="popupControls.showConfirmScreen">
          <img :src="image" class="nft-img" :alt="$t('common.nftImage')" />

          <ContentForm bottomRightCorner>
            <p class="review-value" data-testid="reviewRecipient">{{ $t('assets.sendTo') }} · {{ formInfo.to }}</p>
            <p class="review-value">{{ $t('nft.id') }} · {{ id }}</p>
            <InfoRow v-for="(value, key) in nftDetails" :key="key" class="review-row" :text="key" :value="value" />
          </ContentForm>
        </template>

        <EditAddressBook
          v-if="popupControls.showEditAddressBook"
          :network="network"
          :_address="formInfo.newAddress"
          @toggleEditBook="toggleEditBook"
        />

        <HistoryBook
          v-else-if="popupControls.showHistoryBook"
          :network="network"
          :assetId="utilityAsset?.id"
          @toggleHistoryBookVisibility="toggleHistoryBookVisibility"
          @setRecipient="setRecipient"
          @toggleEditBook="toggleEditBook"
        />

        <div v-else-if="popupControls.showMyWallets">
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
      </div>

      <ConfirmationPasswordPopup
        v-if="submitted"
        extrinsicType="nft"
        :tx="submitted.tx"
        :firstIcon="submitted.image"
        @close="onConfirmClose"
      />

      <FButton
        v-if="showSubmitBtn"
        size="big"
        data-testid="proceedBtn"
        class="button"
        :disabled="isDisabled"
        :text="actionBtnName"
        @click="onProceed"
      />
    </div>
  </AboveForm>
</template>

<script lang="ts" setup>
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { NftSendTx, NftTx } from '@extension-base/services/nft-service/types';
import RecipientInput from '@/screens/wallet&asset/RecipientInput.vue';
import fallbackNftImage from '@/assets/image-placeholder.svg';
import { useI18n } from '@/locales/useI18n';
import { cut, readClipboard } from '@/helpers';
import { formatTransferAmount } from '@/helpers/numbers';
import HistoryBook from '@/screens/wallet&asset/HistoryBook.vue';
import EditAddressBook from '@/screens/wallet&asset/EditAddressBook.vue';
import ConfirmationPasswordPopup from '@/screens/wallet&asset/ConfirmationPasswordPopup.vue';
import WalletInfo from '@/screens/main/WalletInfo.vue';
import { useNftFeeQuote } from '@/portfolio/nftFeeQuote';
import { walletChoices, type WalletChoice } from '@/helpers/transfers';
import { checkNft } from '@/extension/messaging/nfts';
import ContentForm from '@/components/ContentForm.vue';
import { Components } from '@/router/routes';
import BaseApi from '@/util/BaseApi';
import { useAccountsStore } from '@/stores/accounts';
import { findNftCollection } from '@/portfolio/nftIdentity';
import { useNetworksStore } from '@/stores/networks';

const accountsStore = useAccountsStore();
const networksStore = useNetworksStore();

const route = useRoute();
const router = useRouter();
const { t, locale } = useI18n();

const popupControls = reactive({
  showConfirmScreen: false,
  showHistoryBook: false,
  showMyWallets: false,
  showEditAddressBook: false,
});

const submitted = shallowRef<{ tx: NftSendTx; image: string } | null>(null);
const pasteFailed = ref(false);
let pasteRevision = 0;

const formInfo = reactive({
  to: '',
  newAddress: '',
});

const routeParam = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] ?? '' : value ?? '');

const id = computed(() => routeParam(route.params.id));
const contract = computed(() => routeParam(route.params.contract));
const chainId = computed(() => routeParam(route.params.chainId));
const selectedWallet = computed(() => accountsStore.selectedWallet);
const walletAddress = computed(() => selectedWallet.value.address);
const owner = computed(() => selectedWallet.value.ethereumAddress ?? '');
const collection = computed(() =>
  findNftCollection(accountsStore.nfts, networksStore.allNetworks, chainId.value, contract.value, owner.value)
);

const ownedNfts = computed(() => collection.value?.ownedNfts ?? []);
const nft = computed(() => ownedNfts.value.find((nft) => nft.id === id.value));
const image = computed(() => nft.value?.image ?? fallbackNftImage);

const network = computed(() => {
  const name = nft.value?.network;
  const target = name && networksStore.getNetwork(name);
  return target && !target.disabled && String(target.chainId) === chainId.value ? name : '';
});
const recipientWallets = computed(() =>
  walletChoices(accountsStore.acountsEcosystem, network.value).filter(({ recipient }) =>
    recipient.toLowerCase() !== owner.value.toLowerCase()
  )
);
const showMyWalletsButton = computed(() => recipientWallets.value.length !== 0);
watch(showMyWalletsButton, (available) => {
  if (!available) popupControls.showMyWallets = false;
});
const utilityAsset = computed(() => network.value ? networksStore.getNetwork(network.value)?.assets.find(({ isUtility }) => isUtility) : undefined);
const assetSymbol = computed(() => utilityAsset.value?.symbol ?? '');
const isSameAddress = computed(() =>
  !!network.value && BaseApi.isSameAddress(selectedWallet.value, formInfo.to, network.value)
);
const validRecipient = computed(() =>
  !!formInfo.to && !!network.value && !isSameAddress.value && BaseApi.validateAddress(formInfo.to, network.value)
);
const tokenType = computed(() => collection.value?.isSpam ? '' : nft.value?.type ?? '');
const tx = computed<NftTx | null>(() => {
  if (!validRecipient.value || !owner.value || !contract.value || !id.value || !tokenType.value) return null;
  return {
    type: tokenType.value,
    contract: contract.value,
    to: formInfo.to,
    from: owner.value,
    network: network.value,
    tokenId: id.value,
  };
});
const feeQuote = useNftFeeQuote(tx, checkNft);
const incorrectRecipient = computed(() =>
  !!formInfo.to && !!network.value && (!validRecipient.value || feeQuote.error === 'incorrectRecipient')
);
const isDisabled = computed(() =>
  !!submitted.value || !walletAddress.value || !chainId.value || !tx.value || feeQuote.pending || !!feeQuote.error || !feeQuote.fee
);

const formatFeeString = computed(() => feeQuote.pending || !feeQuote.fee
  ? t('signingReview.feeUnavailable')
  : `${formatTransferAmount(feeQuote.fee, locale.value)} ${assetSymbol.value.toUpperCase()}`);

const header = computed(() => {
  if (popupControls.showEditAddressBook) return 'assets.addContact';

  if (popupControls.showHistoryBook) return 'assets.chooseFromHistory';

  if (popupControls.showMyWallets) return 'assets.wallets';

  return 'common.send';
});

const actionBtnName = computed(() => {
  if (feeQuote.error === 'estimationFailed') return 'common.estimateFeeError';
  if (feeQuote.error === 'insufficientFunds') return t('assets.insufficientBalance', { asset: assetSymbol.value.toUpperCase() });

  if (isSameAddress.value) return 'assets.isSameAddress';

  return `common.${popupControls.showConfirmScreen ? 'confirm' : 'send'}`;
});

const showBackIcon = computed(
  () =>
    popupControls.showHistoryBook ||
    popupControls.showEditAddressBook ||
    popupControls.showMyWallets ||
    popupControls.showConfirmScreen
);

const nftDetails = computed(() => ({
  'nft.collection': collection.value?.name,
  'nft.owned': cut(selectedWallet.value.ethereumAddress),
  'common.network': collection.value?.network ?? '',
  'nft.type': nft.value?.type ?? '',
  'assets.networkFee': formatFeeString.value,
}));

const showSendForm = computed(
  () =>
    !popupControls.showHistoryBook &&
    !popupControls.showEditAddressBook &&
    !popupControls.showMyWallets &&
    !popupControls.showConfirmScreen
);

const showSubmitBtn = computed(
  () => !popupControls.showHistoryBook && !popupControls.showEditAddressBook && !popupControls.showMyWallets
);

const invalidatePaste = () => {
  pasteRevision++;
  pasteFailed.value = false;
};
watch([showSendForm, () => formInfo.to], invalidatePaste, { flush: 'sync' });
onBeforeUnmount(invalidatePaste);
watch([walletAddress, owner, chainId, contract, id], () => {
  invalidatePaste();
  formInfo.to = '';
  formInfo.newAddress = '';
  popupControls.showConfirmScreen = false;
  popupControls.showHistoryBook = false;
  popupControls.showEditAddressBook = false;
  popupControls.showMyWallets = false;
}, { flush: 'sync' });

watch(tx, () => {
  if (!submitted.value) popupControls.showConfirmScreen = false;
}, { flush: 'sync' });

const onConfirmClose = () => router.push({ name: Components.Nfts });
const setRecipient = (address = '') => {
  invalidatePaste();
  formInfo.to = address.replace(/\s+/g, '');
};
const paste = async () => {
  const request = ++pasteRevision;
  let address = '';
  try {
    address = (await readClipboard()).replace(/\s+/g, '');
  } catch {
    // Keep the current recipient when clipboard access is unavailable.
  }
  if (request !== pasteRevision) return;
  if (address) setRecipient(address);
  else pasteFailed.value = true;
};
const getStatusWallet = (ethereumAddress: string) => ethereumAddress.toLowerCase() === formInfo.to.toLowerCase();
const onClose = () => router.back();

const toggleMyWalletsVisibility = () => (popupControls.showMyWallets = !popupControls.showMyWallets);
const toggleHistoryBookVisibility = () => (popupControls.showHistoryBook = !popupControls.showHistoryBook);

const toggleEditBook = (address: string = '') => {
  popupControls.showEditAddressBook = !popupControls.showEditAddressBook;
  popupControls.showHistoryBook = !popupControls.showHistoryBook;
  formInfo.newAddress = address;
};

const onBack = () => {
  popupControls.showConfirmScreen = false;

  if (popupControls.showEditAddressBook) toggleEditBook();
  else if (popupControls.showHistoryBook) toggleHistoryBookVisibility();
  else if (popupControls.showMyWallets) toggleMyWalletsVisibility();
};

const setWallet = (choice: WalletChoice) => {
  if (!popupControls.showMyWallets || !recipientWallets.value.includes(choice)) return;
  setRecipient(choice.recipient);
  popupControls.showMyWallets = false;
};

const onProceed = () => {
  if (!showSubmitBtn.value || isDisabled.value || !tx.value) return;
  if (!popupControls.showConfirmScreen) popupControls.showConfirmScreen = true;
  else submitted.value = {
    tx: {
      ...tx.value,
      walletAddress: walletAddress.value,
      chainId: chainId.value,
      approvedMaxFee: feeQuote.fee,
    },
    image: image.value,
  };
};
</script>

<style lang="scss" scoped>
.nft-send-form {
  height: 100%;
  display: flex;
  flex-flow: column;
  justify-content: space-between;

  .activity-buttons {
    display: flex;
    user-select: none;
    margin: 10px 0 30px;
  }

  .container {
    flex: 1;
    display: flex;
    flex-flow: column;
    min-height: 0;
    overflow-y: auto;
  }

  .review-value {
    overflow-wrap: anywhere;
    user-select: text;
    margin: 0 16px 8px;
    font-size: 0.875rem;
    line-height: 1.35;

    &:first-child {
      margin-top: 14px;
    }
  }

  .review-row {
    min-height: 40px;
    height: auto;
  }

  .wallet {
    cursor: pointer;
  }

  .nft-img {
    flex: none;
    margin: 0 auto 8px;
    width: clamp(80px, 16vh, 180px);
    height: clamp(80px, 16vh, 180px);
    object-fit: contain;
    clip-path: $big-clip-path-left-top-and-right-bottom;
    border-radius: $default-border-radius;
  }
}
</style>
