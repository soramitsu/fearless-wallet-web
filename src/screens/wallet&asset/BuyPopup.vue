<template>
  <Popup :headerText="headerText" :showBorder="true" @handlerClose="$emit('closePopup')" sizeWidth="big">
    <div class="buy-content">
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
import { defineComponent } from 'vue';

import type { BuyProvider } from '@/interfaces';
import { setClipboard } from '@/helpers';
import { getProviderUrl } from '@/helpers/currencies';
import { useExtensionStore } from '@/stores/extension';

export default defineComponent({ name: 'BuyPopup' ,
  props: {
    asset: String,
    address: String,
    providers: Array,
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
      return this.providers.filter((provider) => this.extensionStore.features?.fiat[provider]);
    },
    showAddress() {
      return !!this.address && this.providersFiltered.includes('moonpay');
    },
  },
  methods: {
    async openProvider(providerName: BuyProvider) {
      // Copy first: the new tab closes the extension popup, and the address with it. After a failed copy the user could
      // paste an older address in MoonPay, so the first press stays here and says so.
      if (providerName === 'moonpay' && this.address && !(await setClipboard(this.address)) && !this.copyFailed) {
        this.copyFailed = true;
        return;
      }

      window.open(getProviderUrl(providerName, this.asset, this.address));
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
