import type { Raw } from 'vue';
import type { AvailableNftState, ChainNftState } from '@extension-base/services/nft-service/types';
import type { AccountJson, BalanceJson, TokenGroup } from '@extension-base/background/types/types';
import type { NetworkScanState } from '@extension-base/api/evm/types';
import type { AssetDiscoveryProgress } from '@extension-base/services/asset-discovery-service';
import type { SelectedWallet, SelectedNetworks, AutoSelectNode, HiddenAssets, AssetPreferences } from './types';
import type { NetworkName, WalletAddress } from '@/interfaces';
import type { PortfolioLayoutRecord } from '@/portfolio/layoutNotice';
import { accountController } from '@/controllers';

export type State = {
  selectedWallet: SelectedWallet;
  selectedFiat: string;
  selectedNetworks: SelectedNetworks;
  accounts: AccountJson[];
  balances: TokenGroup[];
  pendingBalance: Raw<BalanceJson> | null;
  networkScanStates: Record<NetworkName, NetworkScanState>;
  /** How far the search of every network for the wallets' tokens is; unknown until the background has said. */
  discoveryProgress: AssetDiscoveryProgress | null;
  nfts: ChainNftState;
  availableNfts: AvailableNftState;
  hiddenAssetsForAllAccounts: HiddenAssets;
  assetPreferencesForAllAccounts: AssetPreferences;
  portfolioViewForAllAccounts: Record<WalletAddress, Record<string, unknown>>;
  /** Install-wide: when the By token layout first ran, and whether its one-time note was closed. */
  portfolioLayout: PortfolioLayoutRecord;
  autoSelectNode: AutoSelectNode;
  isCustomSorted: Record<string, boolean>;
  hiddenWarningNetworks: NetworkName[];
  qr: string | null;
  showPolkaswapAlert: boolean;
  isBalanceLoading: boolean;
  /** When the balances of the wallet on screen started loading: the popup opened or the wallet changed. */
  balanceLoadStartedAt: number;
};

export const state = (): State => {
  return {
    selectedWallet: { address: '', ethereumAddress: '', name: '' } as SelectedWallet,
    selectedFiat: 'usd',
    selectedNetworks: accountController.getNetworkFilters(),
    balances: [],
    pendingBalance: null,
    networkScanStates: {},
    discoveryProgress: null,
    nfts: {},
    availableNfts: {},
    hiddenAssetsForAllAccounts: accountController.getHiddenAssets(),
    assetPreferencesForAllAccounts: accountController.getAssetPreferences(),
    portfolioViewForAllAccounts: accountController.getPortfolioViewSettings(),
    portfolioLayout: accountController.getPortfolioLayout(),
    accounts: [],
    isCustomSorted: accountController.getCustomSort(),
    autoSelectNode: accountController.getAutoSelectNodesValue(),
    showPolkaswapAlert: !accountController.getAgreeSwapDisclaimer(),
    hiddenWarningNetworks: accountController.getHiddenWarningNetworks(),
    qr: null,
    isBalanceLoading: false,
    balanceLoadStartedAt: Date.now(),
  };
};
