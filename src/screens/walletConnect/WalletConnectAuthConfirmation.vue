<template>
    <AboveForm v-if="!showWalletSelect" :fullScreen="true" @closeHandler="onReject">
      <div class="auth-content">
        <div class="scroll__container" :class="heightClass">
          <Scroll>
            <div class="auth-confirmation">
              <WalletConnectHeader :title="title" :url="url" />

              <ContentForm v-if="isAbleToConnect" class="width-100">
                <button type="button" class="wallet" :disabled="settling" @click="toggleWalletSelectForm">
                  <Icon icon="wallet-logo-transaction" class="wallet__logo" />

                  <span class="wallet__name">{{ selectedWalletName }}</span>
                  <span class="wallet__address">{{ cutAddress }}</span>

                  <Icon icon="chevron-right" class="wallet__icon" />
                </button>
              </ContentForm>

              <WalletConnectAccess
                v-if="isAbleToConnect && request && grant"
                :key="request.id"
                :origin="request.url"
                :proposal="request.request.params"
                :verified="request.request.verifyContext?.verified"
                :namespaces="grant"
                :networks="allNetworks"
              />

              <div v-else class="alert">
                <Alert :headerText="alertContent.header" :message="alertContent.message" sizeText="small" />
              </div>

              <ContentForm v-if="isSupportNetwork" class="namespaces-form" :bottomRightCorner="true">
                <div class="namespaces">
                  <span>{{ $t('common.networks') }}</span>
                  <div class="namespaces__icons">
                    <ExternalLogo
                      v-for="(namespace, index) in namespaces"
                      :name="namespace.icon"
                      :width="28"
                      :key="index"
                    />
                  </div>
                </div>
              </ContentForm>
            </div>
          </Scroll>
        </div>
        <div class="controls">
          <FButton
            text="common.reject"
            :type="isAbleToConnect ? 'secondary' : 'primary'"
            :border="false"
            width="100%"
            :disabled="settling"
            @click="onReject"
          />
          <FButton v-if="isAbleToConnect" text="common.approve" width="100%" :disabled="settling" @click="onApprove" />
        </div>
      </div>
    </AboveForm>

    <NotificationPopup
      v-if="showNotificationPopup"
      :headers="notificationPopupMessage"
      acceptButtonText="common.approve"
      sizeWidth="big"
      :showAcceptButton="true"
      :showRejectButton="true"
      @handlerClose="onReject"
      @handlerAccept="onApprove"
    />

    <WalletChooseForm
      v-if="showWalletSelect"
      :selectedAddress="selectedAddress"
      @onSelect="onSelectWallet"
      @onClose="toggleWalletSelectForm"
    />
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { walletConnectNamespaceMethods } from '@extension-base/services/wallet-connect-service/consts';
import { walletConnectGrant } from '@extension-base/services/wallet-connect-service/sessionGrant';
import WalletConnectAccess from './WalletConnectAccess.vue';
import WalletConnectHeader from './WalletConnectHeader.vue';
import WalletChooseForm from './WalletChooseForm.vue';
import type { ChainData } from '@/interfaces/walletconnect';
import { useI18n } from '@/locales/useI18n';
import { approveWalletConnectSession, rejectWalletConnectSession } from '@/extension/messaging';
import { useNotify } from '@/plugins/soramitsuUI';
import { chainNamesFromRequest, transformNamespaces } from '@/util/walletConnect';
import { cut } from '@/helpers';
import { Components } from '@/router/routes';
import { IS_POPUP } from '@/consts/globalClient';
import { useExtensionStore } from '@/stores/extension';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import { WALLET_RECOVERY_ONLY_ERROR } from '@/util/walletRecoveryPolicy';

const notificationPopupMessage = {
  subtext: 'walletConnect.unsupportedMethodsPopup',
  text: 'walletConnect.unsupportedMethod',
};

const showNotificationPopup = ref(false);
const router = useRouter();
const extensionStore = useExtensionStore();
const accountsStore = useAccountsStore();
const notify = useNotify();
const { t } = useI18n();

const networksStore = useNetworksStore();
const allNetworks = computed(() => networksStore.allNetworks ?? networksStore.networks);

const wallets = computed(() => accountsStore.accounts.filter((el) => el.ethereumAddress && !el.isMobile));

const selectedAddress = ref<string>(wallets.value[0]?.ethereumAddress ?? '');
const cutAddress = computed(() => cut(selectedAddress.value));
const selectedWalletName = computed(
  () => wallets.value.find(({ ethereumAddress }) => ethereumAddress === selectedAddress.value)?.name ?? ''
);
const request = computed(() => extensionStore.wcConnectRequests[0]);
const approval = computed(() => {
  const wallet = wallets.value.find(({ ethereumAddress }) => ethereumAddress === selectedAddress.value);
  if (!request.value || !wallet) return;
  return walletConnectGrant(request.value.request.params, Object.fromEntries(allNetworks.value.entries()), selectedAddress.value, () => wallet.address);
});
const grant = computed(() => approval.value && 'namespaces' in approval.value ? approval.value.namespaces : undefined);
const id = computed(() => request.value?.id);
const settling = ref(false);
watch(wallets, (available) => {
  if (!available.some(({ ethereumAddress }) => ethereumAddress === selectedAddress.value))
    selectedAddress.value = available[0]?.ethereumAddress ?? '';
});
watch(id, () => { showNotificationPopup.value = false; showWalletSelect.value = false; });
const url = computed(() => request.value?.url);
const title = computed(() => request.value?.request.params.proposer.metadata.name);
const showWalletSelect = ref(false);

// Current dApp SDKs send every namespace as optional. The wallet approves an optional namespace that names a chain it
// supports, so that namespace's methods count too.
const isSupportAllMethods = computed(() => {
  const requiredNamespaces = request.value?.request.params.requiredNamespaces ?? {};
  const optionalNamespaces = request.value?.request.params.optionalNamespaces ?? {};
  const approvedOptionalNamespaces = Object.entries(optionalNamespaces).filter(
    ([key]) => chainNamesFromRequest(optionalNamespaces, key, false).length !== 0
  );

  for (const [key, namespace] of [...Object.entries(requiredNamespaces), ...approvedOptionalNamespaces]) {
    const supported = walletConnectNamespaceMethods(key.split(':')[0]);

    for (const method of namespace.methods) {
      if (!supported.includes(method)) return false;
    }
  }

  return true;
});

const toggleWalletSelectForm = () => {
  showWalletSelect.value = !showWalletSelect.value;
};

const onSelectWallet = (value: string) => {
  selectedAddress.value = value;
};

const namespaces = computed<ChainData[]>(() => {
  if (!request.value) return [];

  const requiredNamespaces = request.value.request.params.requiredNamespaces;
  const optionalNamespaces = request.value.request.params.optionalNamespaces;
  const transformedRequiredNamespaces = transformNamespaces(requiredNamespaces, true);
  if (transformedRequiredNamespaces.length === 0 && Object.keys(requiredNamespaces).length !== 0) return [];
  const transformedOptionalNamespaces = transformNamespaces(optionalNamespaces, false);
  const result = [...transformedRequiredNamespaces, ...transformedOptionalNamespaces];
  const arrSet = new Map();

  result.forEach((el) => {
    if (arrSet.has(el.name)) return;
    arrSet.set(el.name, el);
  });

  return Array.from(arrSet.values()) as unknown as ChainData[];
});
const isSuitableWalletsExist = computed(() => wallets.value.length !== 0);
const isSupportNetwork = computed(() => namespaces.value.length !== 0);
const isAbleToConnect = computed(() => Boolean(request.value && grant.value && isSupportNetwork.value && isSuitableWalletsExist.value && wallets.value.some(({ ethereumAddress }) => ethereumAddress === selectedAddress.value)));
const alertContent = computed(() => {
  return {
    header: 'walletConnect.walletConnectErrorAlertTitle',
    message: approval.value && 'error' in approval.value && approval.value.error === 'UNSUPPORTED_METHODS'
      ? 'access.requiredMethod'
      : `walletConnect.${!isSuitableWalletsExist.value ? 'noSuitableWallets' : 'requiredNetworkAlert'}`,
  };
});

/** Of an error's text only the wallet's own advice is shown: any other can come from a node, the relay or the dApp. */
const notifyFailure = (error: unknown) => {
  const message = error instanceof Error && error.message === WALLET_RECOVERY_ONLY_ERROR ? error.message : '';

  notify({ message, title: t('walletConnect.walletConnectErrorAlertTitle').toString(), type: 'warning' });
};

const onApprove = async () => {
  if (settling.value || !isAbleToConnect.value || !id.value) return;
  if (!isSupportAllMethods.value && !showNotificationPopup.value) {
    showNotificationPopup.value = true;

    return;
  }

  const proposalId = id.value;
  settling.value = true;
  try {
    const { message, title, status } = await approveWalletConnectSession({ accounts: [selectedAddress.value], id: proposalId });
    notify({ message: t(message).toString(), title: t(title).toString(), type: status ? 'success' : 'warning' });
    if (id.value === proposalId || !id.value) void router.push(Components.Wallet);
  } catch (error) {
    notifyFailure(error);
  } finally {
    settling.value = false;
  }
};

const heightClass = computed(() => (IS_POPUP ? '' : 'scroll__container--popup'));

const onReject = async () => {
  if (settling.value) return;
  const proposalId = id.value;
  settling.value = true;
  try {
    if (proposalId) await rejectWalletConnectSession({ id: proposalId });
    if (id.value === proposalId || !id.value) router.back();
  } catch (error) {
    notifyFailure(error);
  } finally {
    settling.value = false;
  }
};
</script>

<style lang="scss" scoped>
.wallet {
  border: 0;
  background: transparent;
  text-align: left;
  font: inherit;
  &:focus-visible { outline: 2px solid var(--fw-focus); outline-offset: -2px; }
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) 18px;
  overflow-wrap: anywhere;
  grid-template-rows: 1fr;
  grid-template-areas:
    'logo name chevron'
    'logo address chevron';
  place-items: center;
  width: 100%;
  padding: 16px;
  column-gap: 10px;
  cursor: pointer;

  &__name {
    grid-area: name;
    font-size: 1em;
    color: $default-white;
    line-height: 22px;
    place-self: start;
  }

  &__address {
    grid-area: address;
    color: $gray-color;
    font-size: 0.75rem;
    line-height: 16px;
    place-self: flex-start;
  }

  &__logo {
    grid-area: logo;
    width: 24px;
    height: 24px;
  }

  &__icon {
    grid-area: chevron;
    place-self: center flex-end;
    width: 18px;
    height: 18px;
  }
}
.controls {
  display: flex;
  flex-direction: row;
  gap: 10px;
  width: 100%;
  flex-shrink: 0;
}

.scroll__container {
  flex: 1;
  height: 460px;
  min-height: 0;
  overflow-y: hidden;
}

.scroll__container--popup {
  height: 100%;
}

.auth-confirmation {
  display: flex;
  align-items: center;
  flex-direction: column;
  gap: 10px;
  min-height: 100%;
}

.namespaces-form {
  width: 100%;
}

.namespaces {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px;
  width: 100%;
  font-size: 1em;
  font-weight: 400;
  color: $default-white;

  &__icons {
    display: flex;
    flex-flow: row wrap;
    gap: 7px;
  }
}

.warning-container {
  display: flex;
  align-items: center;
  flex-direction: column;
  padding-top: 20px;
  padding-bottom: 20px;
  gap: 10px;
}
.warning--orange {
  color: $simple-orange-color;
}

.warning-text {
  max-width: 400px;
  color: $gray-color;
}

.icon {
  width: 64px;
  height: 64px;
}

.width-100 {
  width: 100%;
}

.alert {
  width: 100%;
}

.auth-content {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  height: 100%;
}

</style>
