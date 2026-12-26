<template>
  <div class="activity">
    <BorderButton
      v-if="showSendButton"
      class="activity-button"
      text="assets.sendButtonText"
      iconName="send"
      data-testid="sendBtn"
      @click="onRoute('send')"
    />

    <BorderButton
      v-if="!recoveryOnly"
      class="activity-button"
      width="100%"
      text="assets.receiveButtonText"
      iconName="receive"
      data-testid="receiveBtn"
      @click="onRoute('receive')"
    />

    <BorderButton
      v-if="showCrossChainButton"
      class="activity-button"
      text="assets.crossChain"
      iconName="cross-chain"
      data-testid="crossChainBtn"
      @click="onRoute('crossChain')"
    />

    <BorderButton
      v-if="showSwapButton"
      class="activity-button"
      text="assets.swap"
      iconName="swap"
      data-testid="swapBtn"
      :title="tonSwap ? 'TONSWAP Testnet' : undefined"
      @click="openSwap"
    />

    <BorderButton
      v-if="!recoveryOnly && showBuyButton && !isNeedPopupButton"
      class="activity-button"
      text="assets.buy"
      iconName="plus-pink"
      data-testid="buyBtn"
      @click="$emit('toggleVisible')"
    />

    <BorderButton
      v-if="isNeedPopupButton"
      class="activity-button activity-button--settings"
      iconName="three-dots-vertical"
      data-testid="threeDotsVerticalBtn"
      @click="$emit('togglePopupButton')"
    />
  </div>
</template>
<script lang="ts">
import { defineComponent } from 'vue';

import { TON_ID } from '@/consts/currencies';
import { openTonSwap, supportsTonSwap } from '@/util/tonSwap';
import { isSora } from '@/helpers';
import { buildOwnedCrossChainAssets, buildReviewedCrossChainRoutes } from '@/cross-chain/routeRegistry';
import { Components } from '@/router/routes';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import { isNetworkTransferEnabled } from '@/util/releaseFeatures';
import { useSendKillSwitchStore } from '@/stores/sendKillSwitch';
import { IS_EXTENSION } from '@/consts/global';
import { isSelectedWalletRecoveryOnly } from '@/util/walletRecoveryPolicy';

type ShowField = 'showSendForm' | 'showReceiveForm' | 'showCrossChainForm' | 'showBuyPopup';

type ControlButtons = {
  class: string;
  text: string;
  icon: string;
  formName: ShowField;
  isActive: boolean;
};

export default defineComponent({ name: 'AssetActionButtons' ,
  props: {
    currency: Object,
    showBuyButton: Boolean,
    assetId: String,
  },
  data() {
    return {
      basicButtons: [
    {
      class: 'activity-button',
      text: 'assets.receiveButtonText',
      icon: 'receive',
      formName: 'showReceiveForm',
      isActive: true,
    },
  ] as ControlButtons[],
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
      sendKillSwitchStore: useSendKillSwitchStore(),
    };
  },
  computed: {
    recoveryOnly() {
      return IS_EXTENSION && isSelectedWalletRecoveryOnly(this.accountsStore.accounts, this.accountsStore.selectedWallet.address);
    },
    selectedNetwork() {
      return this.$route.params.selectedNetwork ?? '';
    },
    tonSwap(): boolean {
      return this.assetId === TON_ID && supportsTonSwap(this.networksStore.getNetwork(this.selectedNetwork));
    },
    showSwapButton() {
      return !this.recoveryOnly && !this.accountsStore.selectedWallet.isMobile && (this.tonSwap || isSora(this.selectedNetwork));
    },
    showSendButton() {
      const network = this.networksStore.getNetwork(this.selectedNetwork);

      return isNetworkTransferEnabled(network, this.sendKillSwitchStore.vetoes);
    },
    isNeedPopupButton() {
      return this.showCrossChainButton && this.showBuyButton && this.showSwapButton;
    },
    // The asset on this page as the route builder knows it, when the wallet holds some of it on this network.
    ownedCrossChainAsset() {
      const network = this.networksStore.getNetwork(this.selectedNetwork);
      if (!network) return undefined;

      const assetId = String(this.$route.params.assetId ?? '');

      return buildOwnedCrossChainAssets(this.accountsStore.balances, this.networksStore.allNetworks).find(
        (owned) =>
          owned.networkName === network.name && [owned.groupId, owned.assetId, owned.canonicalAssetId].includes(assetId)
      );
    },
    showCrossChainButton() {
      if (this.recoveryOnly || this.selectedNetwork === '') return false;

      const network = this.networksStore.getNetwork(this.selectedNetwork);
      const asset = this.ownedCrossChainAsset;
      if (!network || !asset) return false;

      // Only a bundled reviewed route that the registry still matches is offered; remote xcm data alone cannot add
      // one. Whether its provider is enabled is shown on the route screen.
      return (
        buildReviewedCrossChainRoutes({ asset, origin: network, networks: this.networksStore.allNetworks, actions: {} })
          .length > 0
      );
    },
    crossChainEntryQuery(): Record<string, string> {
      const network = this.networksStore.getNetwork(this.selectedNetwork);
      if (!network) return {};

      const asset = this.ownedCrossChainAsset;

      return asset
        ? { originChainId: asset.networkChainId, assetKey: asset.key }
        : { originChainId: String(network.chainId || network.name) };
    },
  },
  methods: {
    onRoute(form: 'send' | 'receive' | 'crossChain') {
      // The route builder needs a reviewed route id, so the asset page opens it
      // with this network and asset preselected instead of the transfer form.
      if (form === 'crossChain') {
        this.$router.push({ name: Components.CrossChain, query: this.crossChainEntryQuery });
        return;
      }

      const name = form === 'send' ? Components.SendForm : Components.ReceiveForm;

          this.$router.push({
            name,
            params: {
              assetId: this.$route.params.assetId,
              network: this.selectedNetwork,
            },
          });
    },
    onToggleVisible(name: string) {
      this.$emit('toggleVisible', name);
    },
    openSwap() {
      if (!this.showSwapButton) return;
      if (this.tonSwap) return openTonSwap();

      this.$router.push({
        name: Components.SoraSwap,
        params: { assetId: this.assetId, reset: '' },
      });
    },
  },
});
</script>

<style lang="scss" scoped>
.activity {
  display: flex;
  justify-content: space-between;
  gap: 5px;

  .activity-button {
    flex-grow: 1;

    &:first-child {
      margin-left: 0;
    }

    &--settings {
      color: $pink-color;
      flex-grow: 0;
      margin: 0;
    }
  }
}
</style>
