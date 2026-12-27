<template>
  <div id="app" :class="[appMainClass, { 'fw-calm': isCalm }]">
    <div class="fw-backdrop" aria-hidden="true" data-testid="fwBackdrop"></div>
    <keep-alive v-if="walletViewVisible" :include="includeKeepAlive">
      <router-view />
    </keep-alive>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import { chrome } from '@extension-base/utils/crossenv';
import { ALL_NETWORKS } from './consts/networks';
import { useExtensionStore } from './stores/extension';
import { useNetworksStore } from './stores/networks';
import { useAccountsStore } from './stores/accounts';
import { Components } from './router/routes';
import type { AccountJson, PriceJson } from '@extension-base/background/types/types';
import { setTitle } from '@/helpers/only-web';
import {
  getAccessStatus,
  soraFeesSubscribe,
  pingServiceWorker,
  subscribeAccounts,
  subscribeBalance,
  subscribeNetworkMap,
  subscribePrice,
  lockExtension,
  subscribeSelectedNetworks,
} from '@/extension/messaging';
import { IS_EXTENSION } from '@/consts/global';
import { getNftSubscribe } from '@/extension/messaging/nfts';
import { getPopupIds } from '@/extension/messaging/popup';
import { markAccountsReady } from '@/bootstrap/accountsReady';
import { watchWalletLock } from '@/bootstrap/walletLock';
import { clearCopiedSecret } from '@/util/clipboardSecret';

// A subscription update can arrive before its older startup snapshot.
async function subscribeLatest<T>(subscribe: (update: (value: T) => void) => Promise<T>, apply: (value: T) => void) {
  let updated = false;
  const initial = await subscribe((value) => {
    updated = true;
    apply(value);
  });
  if (!updated) apply(initial);
}

export default defineComponent({
  name: 'App',
  data() {
    return {
      extensionStore: useExtensionStore(),
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
      pingInterval: undefined,
      walletViewVisible: true,
      stopWatchingLock: undefined as (() => void) | undefined,
    };
  },
  computed: {
    includeKeepAlive() {
      const components = ['Main'];

      // It was necessary to prevent the SwapForm state from being reset when navigating to the Disclaimer page
      if (this.accountsStore.showPolkaswapAlert) components.push('SwapForm');

      return components;
    },
    appMainClass() {
      return IS_EXTENSION ? 'fw-extension' : 'fw-web';
    },
    // Keys, passwords, signing and recovery screens stay flat and opaque at every effects tier.
    isCalm() {
      return this.$route.matched.some(({ meta }) => meta.calm === true);
    },
  },
  async created() {
    // A phrase or key copied before the wallet last closed leaves the clipboard now (src/util/clipboardSecret.ts).
    void clearCopiedSecret();
    if (!IS_EXTENSION && (await getAccessStatus()).storageRecoveryOnly) {
      // The recovery screen reads its own inventory; normal startup requests can
      // mutate selection or settings and are deliberately unavailable here.
      this.setupSWPing();
      return;
    }
    this.stopWatchingLock = watchWalletLock(() => {
      this.walletViewVisible = false;
      window.location.reload();
    });
    lockExtension();
    // Before onboarding can create a wallet: the By token layout note is only for wallets older than this.
    this.accountsStore.recordPortfolioLayoutFirstRun();

    this.setupWallet();

    if (IS_EXTENSION) {
      const win = await chrome.windows.getCurrent();
      const hasRequests = await this.extensionStore.subscribeExtensionRequests();

      if (win.type === 'popup') {
        const popupIds = await getPopupIds();

        if (popupIds.includes(win.id ?? 0) && hasRequests) return;
      }
    } else {
      // Standalone TONSWAP reviews run in this wallet window, without an extension popup.
      await Promise.all([this.extensionStore.subscribeTonConnectRequests(), this.extensionStore.subscribeTonSignRequests()]);
    }

    setTitle();

    this.setupNetworks();
    this.networksStore.getFiats();

    await this.setupBalance();

    this.setupNfts();
    this.setupPrice();
    this.setupSWPing();

    this.extensionStore.fetchFeatures();
  },
  unmounted() {
    clearInterval(this.pingInterval);
    this.stopWatchingLock?.();
  },
  methods: {
    setupSWPing() {
      this.pingInterval = setInterval(() => {
        try {
          pingServiceWorker();
        } catch {
          window.close();
        }
      }, 20000);
    },
    async setupBalance() {
      await subscribeLatest(subscribeBalance, (balance) => this.accountsStore.setBalance(balance));
    },
    async setupNfts() {
      await subscribeLatest(getNftSubscribe, (nfts) => this.accountsStore.setNfts(nfts));
    },
    async setupNetworks() {
      await subscribeLatest(subscribeNetworkMap, (nets) =>
        this.networksStore.setNetworks({ networks: Object.values(nets) })
      );
      await subscribeSelectedNetworks((network) => this.accountsStore.seedSelectedNetwork(network));
    },
    async setupPrice() {
      await subscribeLatest(subscribePrice, (prices) => this.updatePrice(prices));
    },
    updatePrice({ fiat, tokenPriceMap, tokenPriceChange }: PriceJson) {
      this.accountsStore.setSelectedFiat(fiat);
      this.networksStore.setPrices({ tokenPriceMap, tokenPriceChange });
    },
    onAccountUpdate(accounts: AccountJson[]) {
      const selectedAccount = accounts.find((account) => account.active);

      // Creation and cloud recovery own their completion screens, including
      // partial imports. Account publication must not dismiss them mid-request.
      if (
        this.accountsStore.selectedWallet.address &&
        selectedAccount?.address !== this.accountsStore.selectedWallet.address &&
        ![Components.AddWallet, Components.AddFromGoogle, Components.CreateGoogle].includes(this.$route.name as Components)
      ) {
        this.$router.push({ name: Components.Wallet, params: { access_token: '' } }).catch(() => {});
      }

      this.accountsStore.setAccounts({ accounts });
      this.accountsStore.setSelectedWallet(selectedAccount);

      if (selectedAccount) {
        this.accountsStore.seedSelectedNetwork(selectedAccount.network ?? ALL_NETWORKS);
      }
      markAccountsReady();
    },
    async setupWallet() {
      await subscribeLatest(subscribeAccounts, (accounts) => this.onAccountUpdate(accounts));

      soraFeesSubscribe((fees) => this.networksStore.setSoraFees({ fees }));
    },
  },
});
</script>

<style lang="scss">
// The page colour is on <html> (styles/_fw-effects.scss); a body background would cover the backdrop.
body {
  min-height: 100%;
}
</style>

<style lang="scss" scoped>
#app {
  box-sizing: border-box;
  font-family: var(--s-font-family-default);
  font-style: normal;
  font-feature-settings:
    'tnum' on,
    'lnum' on;
  height: 100vh;
  color: white;
  text-align: center;
  padding: $default-padding;
}

.fw-web {
  font-size: 16px;
  margin: auto;
  min-height: 100dvh;
  width: 100%;
  max-width: 1120px;
  min-width: 0;
}

.fw-extension {
  font-size: 16px;
  margin: 0 auto;
  min-height: min($extension-height, 100dvh);
  min-width: 0;
  width: $extension-width;
  max-width: 100vw;
}
</style>

<style lang="scss">
.fw-web {
  .main-content {
    overflow: auto;
  }
  .main-child {
    overflow: auto;
  }
  .transfer-form,
  .add-wallet,
  .welcome-page {
    width: 100%;
    max-width: 680px;
    margin-inline: auto;
  }
  .main > .header {
    min-height: 64px;
    height: auto;
    gap: 16px;
  }
  .menu {
    margin-top: 16px;
  }
  @media (max-width: 620px) {
    .main > .header {
      flex-wrap: wrap;
      gap: 8px;
      min-height: 104px;
    }
    .main > .header .header-part {
      min-width: 0;
    }
    .main > .header .header-part-left {
      flex: 0 0 100%;
    }
    .main > .header .header-part-right {
      flex: 0 0 100%;
    }
    .main > .header .wallet-name .name {
      max-width: 160px;
      font-size: 1rem;
    }
    .main > .header .logo-container {
      width: 44px;
    }
    .wallet-ecosystem {
      flex-direction: column;
    }
    .content-form-ecosystem {
      width: 100%;
      min-width: 0;
    }
    .menu-item .name {
      font-size: 0.75rem;
    }
  }
}
summary {
  cursor: pointer;
  padding-block: 12px;
}
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
</style>
