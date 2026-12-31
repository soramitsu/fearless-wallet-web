<template>
  <Popup :headerText="headerText" :showBorder="true" @handlerClose="$emit('closePopup')" sizeWidth="big">
    <div class="buy-content">
      <p v-if="showEeaNotice" role="status" data-testid="moonpayEeaNotice">{{ $t('walletHome.buy.moonpayEea') }}</p>
      <div v-if="showAddress" class="buy-address" data-testid="buyAddress">
        <p>{{ $t('walletHome.buy.moonpayAddress', { asset }) }}</p>
        <p class="address" data-testid="buyAddressValue">{{ address }}</p>
        <p v-if="copyFailed" class="copy-failed" role="alert" data-testid="buyCopyFailed">{{ $t('walletHome.buy.copyFailed') }}</p>
      </div>

      <FButton
        v-for="provider in providersFiltered"
        class="provider-button"
        data-testid="buyContentBtn"
        :key="provider"
        :text="provider"
        :iconName="provider"
        @click="openProvider(provider)"
      />
    </div>
  </Popup>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue';

import type { BuyProvider } from '@/interfaces';
import { setClipboard } from '@/helpers';
import { availableBuyProviders, moonPayBuyAvailability } from '@/helpers/buyProviders';
import { getProviderUrl } from '@/helpers/currencies';
import { useExtensionStore } from '@/stores/extension';

export default defineComponent({ name: 'BuyPopup' ,
  props: {
    asset: String,
    address: String,
    providers: { type: Array as PropType<string[]>, default: () => [] },
  },
  data() {
    return {
      extensionStore: useExtensionStore(),
      copyFailed: false,
    };
  },
  computed: {
    headerText() {
      return this.$t('assets.buyHeader', { asset: this.asset });
    },
    providersFiltered() {
      return availableBuyProviders(this.providers, this.asset, this.extensionStore);
    },
    showEeaNotice() {
      return this.providers.includes('moonpay') && this.extensionStore.features?.fiat.moonpay &&
        moonPayBuyAvailability(this.asset, this.extensionStore.trustedBuyCountryCode) !== 'available';
    },
    showAddress() {
      return !!this.address && this.providersFiltered.includes('moonpay');
    },
  },
  methods: {
    async openProvider(providerName: BuyProvider) {
      if (!availableBuyProviders(this.providers, this.asset, this.extensionStore).includes(providerName)) return;
      const { asset, address } = this;
      // Copy first: the new tab closes the extension popup, and the address with it. After a failed copy the user could
      // paste an older address in MoonPay, so the first press stays here and says so.
      if (providerName === 'moonpay' && address && !(await setClipboard(address)) && !this.copyFailed) {
        this.copyFailed = true;
        return;
      }

      // An asynchronous clipboard prompt can outlive the selection or the cutoff.
      if (asset !== this.asset || address !== this.address || !this.providersFiltered.includes(providerName)) return;
      const url = getProviderUrl(providerName, asset, address, this.extensionStore.trustedBuyCountryCode);
      if (url) window.open(url);
    },
  },
});
</script>

<style lang="scss" scoped>
.buy-content {
  padding: 0 $default-padding;
  margin: 10px 0 3px;

  .buy-address {
    margin-bottom: 16px;
    text-align: left;
    line-height: 1.4;

    p {
      margin: 0 0 8px;
    }

    .address {
      padding: 10px 12px;
      border: 1px solid palette($default-background-color, var(--fw-divider));
      border-radius: 8px;
      overflow-wrap: anywhere;
      user-select: text;
    }
  }

  .provider-button {
    margin-bottom: 10px;

    &:last-child {
      margin-bottom: 0;
    }
  }
}
</style>
