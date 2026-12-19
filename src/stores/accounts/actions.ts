import { markRaw } from 'vue';
import type { SetAssetPreference, SetAssetPreferences, SetAutoSelectNode, SetAccountsProps } from './types';
import type { AccountJson, BalanceJson } from '@extension-base/background/types/types';
import type { AccountStore } from '@/stores/accounts';
import type { AvailableNftState, ChainNftState } from '@extension-base/services/nft-service/types';
import type { PortfolioViewSettings } from '@/portfolio/portfolioViewSettings';
import { accountController } from '@/controllers/accountController';
import { WalletEcosystem } from '@/interfaces';
import { acceptSoraDisclaimer, getSoraDisclaimerStatus } from '@/extension/messaging/sora-policy';
import { SORA_DISCLAIMER_VERSION } from '@/defi/soraDisclaimer';

type Actions = {
  setSelectedWallet(this: AccountStore, props: AccountJson | undefined): void;
  setBalance(this: AccountStore, props: BalanceJson): void;
  setNfts(this: AccountStore, nfts: ChainNftState): void;
  setSelectedFiat(this: AccountStore, props: string): void;
  setAccounts(this: AccountStore, props: SetAccountsProps): void;
  setAutoSelectNode(this: AccountStore, props: SetAutoSelectNode): void;
  setAssetPreference(this: AccountStore, props: SetAssetPreference): void;
  setAssetPreferences(this: AccountStore, props: SetAssetPreferences): void;
  updatePortfolioView(this: AccountStore, patch: Partial<PortfolioViewSettings>): void;
  recordPortfolioLayoutFirstRun(this: AccountStore): void;
  dismissPortfolioLayoutNote(this: AccountStore): void;
  setSelectedNetwork(this: AccountStore, network: string): void;
  seedSelectedNetwork(this: AccountStore, network: string): void;
  hidePolkaswapAlert(this: AccountStore): Promise<boolean>;
  syncSoraDisclaimerStatus(this: AccountStore): Promise<boolean>;
  hideNetworkWarning(this: AccountStore, network: string): void;
  setIsBalanceLoading(this: AccountStore, value: boolean): void;
  setAvailableNfts(this: AccountStore, nfts: AvailableNftState): void;
};

export const actions: Actions = {
  setSelectedWallet(account) {
    const changed = (account?.address ?? '') !== this.selectedWallet.address;
    if (changed) {
      this.balances = [];
      this.networkScanStates = {};
      this.discoveryProgress = null;
      this.setIsBalanceLoading(!!account?.address);
      this.balanceLoadStartedAt = Date.now();
    }

    this.selectedWallet = {
      address: account?.address ?? '',
      ethereumAddress: account?.ethereumAddress ?? '',
      bitcoinAddress: account?.bitcoinAddress,
      bitcoinTestnetAddress: account?.bitcoinTestnetAddress,
      solanaAddress: account?.solanaAddress,
      tonAddress: account?.tonAddress,
      irohaAddress: account?.irohaAddress,
      irohaPublicKeyHex: account?.irohaPublicKeyHex,
      walletEcosystem: account?.walletEcosystem,
      name: account?.name ?? '',
      isMobile: account?.isMobile ?? false,
      isMasterAccount: account?.isMasterAccount ?? false,
      isMnemonicUnverified: account?.isMnemonicUnverified ?? false,
      isMasterPassword: account?.isMasterPassword ?? false,
      haveEntropy: account?.haveEntropy ?? false,
      isSubstrate: account?.walletEcosystem === WalletEcosystem.Substrate,
      isTon: account?.walletEcosystem === WalletEcosystem.Ton,
      hasEthereum: account?.ethereumAddress !== '',
    };

    if (changed) {
      const pending = this.pendingBalance;
      this.pendingBalance = null;
      if (pending && pending.accountAddress === account?.address) this.setBalance(pending);
    }
  },

  setAvailableNfts(nfts) {
    this.availableNfts = { ...this.availableNfts, ...nfts };
  },

  setBalance(snapshot) {
    const { accountAddress, details, scanStates, discovery } = snapshot;
    if (accountAddress !== undefined && accountAddress !== this.selectedWallet.address) {
      // The balance subscription can publish before the account selection arrives.
      // Keep one snapshot for the next selection, without changing the visible wallet.
      this.pendingBalance = accountAddress ? markRaw(snapshot) : null;
      return;
    }
    this.setIsBalanceLoading(false);
    // Each message replaces the whole list, and nothing in the popup changes a balance in place, so the list is kept as
    // it arrived instead of deeply reactive. Proxied, the portfolio's computeds tracked every balance field they read
    // (~8,200 dependencies per message for the registry's 328 assets, ~2,700 now) and spent ~20% more CPU on it.
    this.balances = Array.isArray(details) ? markRaw(details) : details;
    if (scanStates) this.networkScanStates = scanStates;
    if (discovery) this.discoveryProgress = discovery;
  },

  hideNetworkWarning(network) {
    accountController.setHiddenWarningNetwork(network);

    this.hiddenWarningNetworks = [...this.hiddenWarningNetworks, network];
  },

  setNfts(nfts) {
    this.$state.nfts = nfts;
  },

  setIsBalanceLoading(value) {
    this.isBalanceLoading = value;
  },

  setAssetPreference({ key, preference }) {
    this.setAssetPreferences({ entries: [{ key, preference }] });
  },

  // Only explicit choices are stored here. Hides from 3.0.5 are derived on read by usePortfolioPreferences,
  // and the 3.0.5 keys themselves are never written.
  setAssetPreferences({ entries }) {
    if (entries.length === 0) return;

    const address = this.selectedWallet.address;
    const current = { ...(this.assetPreferencesForAllAccounts[address] ?? {}) };

    entries.forEach(({ key, preference }) => (current[key] = preference));

    this.assetPreferencesForAllAccounts = {
      ...this.assetPreferencesForAllAccounts,
      [address]: current,
    };

    accountController.setAssetPreferences(this.assetPreferencesForAllAccounts);
  },

  // View state only (filters, collapse, notice acknowledgement); it never writes an asset preference.
  updatePortfolioView(patch) {
    const address = this.selectedWallet.address;
    if (!address) return;

    this.portfolioViewForAllAccounts = {
      ...this.portfolioViewForAllAccounts,
      [address]: { ...this.portfolioView, ...patch },
    };

    try {
      accountController.setPortfolioViewSettings(this.portfolioViewForAllAccounts);
    } catch {
      // A convenience preference: the in-memory value still applies until the popup closes.
    }
  },

  // The app calls this as it starts, before onboarding, so a wallet made on a fresh install is always younger.
  recordPortfolioLayoutFirstRun() {
    this.portfolioLayout = accountController.recordPortfolioLayoutFirstRun();
  },

  // Install-wide: the note explains a layout change once, whichever wallet it was read on.
  dismissPortfolioLayoutNote() {
    this.portfolioLayout = { ...this.portfolioLayout, noteDismissed: true };

    try {
      accountController.setPortfolioLayout(this.portfolioLayout);
    } catch {
      // A convenience preference: the in-memory value still applies until the popup closes.
    }
  },

  setSelectedFiat(fiatName) {
    this.selectedFiat = fiatName;
  },

  setAccounts({ accounts }) {
    this.accounts = accounts;
  },

  // The filter chosen in the network list is the wallet's until it is changed there, as other view settings are.
  setSelectedNetwork(network) {
    const {
      selectedWallet: { address },
      selectedNetworks,
    } = this;

    this.selectedNetworks = { ...selectedNetworks, [address]: network };

    try {
      accountController.setNetworkFilters(this.selectedNetworks);
    } catch {
      // A convenience preference: the in-memory value still applies until the popup closes.
    }
  },

  // The background's selection (popular networks for a new wallet) applies until a filter is chosen in the network
  // list. It used to replace the chosen filter on every popup start and wallet update.
  seedSelectedNetwork(network) {
    const { address } = this.selectedWallet;

    if (!address || Object.prototype.hasOwnProperty.call(accountController.getNetworkFilters(), address)) return;

    this.selectedNetworks = { ...this.selectedNetworks, [address]: network };
  },

  setAutoSelectNode({ network, value }) {
    accountController.setAutoSelectNodes(value, network);

    this.autoSelectNode = { ...this.autoSelectNode, [network]: value };
  },

  async hidePolkaswapAlert() {
    const status = await acceptSoraDisclaimer(SORA_DISCLAIMER_VERSION);
    this.showPolkaswapAlert = !status.accepted;
    if (status.accepted) accountController.setAgreeSwapDisclaimer();

    return status.accepted;
  },

  async syncSoraDisclaimerStatus() {
    try {
      const status = await getSoraDisclaimerStatus();
      this.showPolkaswapAlert = !status.accepted;
      if (status.accepted) accountController.setAgreeSwapDisclaimer();
      else accountController.clearAgreeSwapDisclaimer();

      return status.accepted;
    } catch {
      this.showPolkaswapAlert = true;
      accountController.clearAgreeSwapDisclaimer();
      return false;
    }
  },
};
