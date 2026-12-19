import { type LocationQueryValue, type RouteRecordRaw } from 'vue-router';
import { ADD_WALLET_PATH, PASSWORD_SETUP_PATH } from './accountFlowPaths';
import { getStakingNetwork, haveAuthRequests, haveMetaRequests, hasSelectedWallet, haveSignRequests } from './helpers';
import { createIrohaConnectRouteGuard } from './irohaConnectGate';
import type { NetworkName } from '@/interfaces';
import { keyringIsLocked } from '@/extension/messaging';
import { useAccountsStore } from '@/stores/accounts';
import { useExtensionStore } from '@/stores/extension';
import { useStakingStore } from '@/stores/staking';
import Unlock from '@/screens/welcome/Unlock.vue';
import { initialAccountsReady } from '@/bootstrap/accountsReady';
import { IS_EXTENSION } from '@/consts/global';
import { isSelectedWalletRecoveryOnly } from '@/util/walletRecoveryPolicy';
import Welcome from '@/screens/welcome/Welcome.vue';
import Main from '@/screens/main/Main.vue';
import Asset from '@/screens/wallet&asset/asset/Asset.vue';
import Wallet from '@/screens/wallet&asset/wallet/Wallet.vue';
import DAppsAuths from '@/screens/extension-ui/DAppsAuths.vue';
import Currencies from '@/screens/wallet&asset/wallet/Currencies.vue';

const ResetWallet = () => import('@/screens/welcome/ResetWallet.vue');
const ChangePassword = () => import('@/screens/welcome/ChangePassword.vue');
const WcAuths = () => import('@/screens/extension-ui/WcAuths.vue');

const NftDetails = () => import('@/screens/wallet&asset/nft/NftDetails.vue');
const NftCollection = () => import('@/screens/wallet&asset/nft/NftCollection.vue');
const NftCollectionList = () => import('@/screens/wallet&asset/nft/NftCollectionList.vue');
const NftSendForm = () => import('@/screens/wallet&asset/nft/NftSendForm.vue');

// Loaded with the settings it shows: its export form brings the TON and BIP-39 mnemonic libraries (src/util/tonKeyring.ts,
// with every BIP-39 wordlist), which no other screen of a popup start needs.
const AccountsLayout = () => import('@/screens/accounts/AccountsLayout.vue');
const AccountSetting = () => import('@/screens/accounts/AccountSetting.vue');
const ChainAccounts = () => import('@/screens/accounts/Accounts.vue');
const Export = () => import('@/screens/accounts/Export.vue');
const Nodes = () => import('@/screens/accounts/Nodes.vue');
const MobileWalletAuth = () => import('@/screens/mobile-wallet/MobileWalletAuth.vue');
const Authorize = () => import('@/screens/extension-ui/authorize/Authorize.vue');
const AuthManagement = () => import('@/screens/extension-ui/AuthManagement.vue');
const ManageAuths = () => import('@/screens/extension-ui/ManageAuths.vue');
const DAppDetails = () => import('@/screens/extension-ui/DAppDetails.vue');

const Transaction = () => import('@/screens/extension-ui/signing/Transaction.vue');
const TonConnectApprove = () => import('@/screens/extension-ui/tonConnect/TonConnectApprove.vue');
const TonConnectSessions = () => import('@/screens/extension-ui/tonConnect/TonConnectSessions.vue');
const MetaRequest = () => import('@/screens/extension-ui/metadata/Metadata.vue');
const WalletConnectAuthDetails = () => import('@/screens/walletConnect/WalletConnectAuthDetails.vue');
const WalletConnectInitAuth = () => import('@/screens/walletConnect/WalletConnectInitAuth.vue');
const WalletConnectAuthConfirmation = () => import('@/screens/walletConnect/WalletConnectAuthConfirmation.vue');
const WalletConnectSignConfirmation = () => import('@/screens/walletConnect/WalletConnectSignConfirmation.vue');
const WalletConnectNotSupportedRequest = () => import('@/screens/walletConnect/WalletConnectNotSupportedRequest.vue');
const Onboarding = () => import('@/screens/onboarding/Onboarding.vue');

const SendForm = () => import('@/screens/wallet&asset/SendForm.vue');
const ReceiveForm = () => import('@/screens/wallet&asset/ReceiveForm.vue');
const CrossChainForm = () => import('@/screens/wallet&asset/CrossChainForm.vue');

const TokenOverview = () => import('@/screens/portfolio/TokenOverview.vue');
const ManageAssets = () => import('@/screens/portfolio/ManageAssets.vue');

const AssetNetworks = () =>
  import(/* webpackChunkName: "asset-page" */ '@/screens/wallet&asset/asset/AssetNetworks.vue');
const AssetHistory = () => import(/* webpackChunkName: "asset-page" */ '@/screens/wallet&asset/asset/AssetHistory.vue');

const SoraSwap = () => import(/* webpackChunkName: "sora" */ '@/screens/polkaswap/swap/SwapForm.vue');
const PolkaswapDisclaimer = () => import(/* webpackChunkName: "sora" */ '@/screens/polkaswap/swap/Disclaimer.vue');

const AddWallet = () => import(/* webpackChunkName: "add-wallet" */ '@/screens/addWallet/AddWallet.vue');
const AddFromGoogle = () => import(/* webpackChunkName: "add-wallet" */ '@/screens/addWallet/google/AddFromGoogle.vue');
const CreateGoogle = () => import(/* webpackChunkName: "add-wallet" */ '@/screens/addWallet/google/CreateGoogle.vue');

const MyStake = () => import(/* webpackChunkName: "staking */ '@/screens/staking/myStake/MyStake.vue');
const Staking = () => import(/* webpackChunkName: "staking */ '@/screens/staking/StakingPage.vue');

const Pools = () => import(/* webpackChunkName: "pools */ '@/screens/pools/PoolsPage.vue');
const PoolDetails = () => import(/* webpackChunkName: "pools */ '@/screens/pools/PoolDetails.vue');
const DeFi = () => import('@/screens/defi/DeFiHub.vue');
const CrossChain = () => import('@/screens/cross-chain/CrossChainRoot.vue');
const HashiBridge = () => import('@/screens/hashi/HashiBridgeRoot.vue');
const Settings = () => import('@/screens/settings/SettingsPage.vue');
const NetworksAssetsSettings = () => import('@/screens/settings/NetworksAssetsSettings.vue');
const AccountAccessRecovery = () => import('@/screens/settings/AccountAccessRecovery.vue');
const IrohaConnect = () => import('@/screens/irohaConnect/IrohaConnectPage.vue');
const Farming = () => import('@/screens/defi/FarmingPage.vue');
const Polkamarkt = () => import('@/screens/defi/polkamarkt/PolkamarktPage.vue');

const firstQueryValue = (value: LocationQueryValue | LocationQueryValue[] | undefined): string =>
  (Array.isArray(value) ? value[0] : value) ?? '';

const MigrationDescription = (/* webpackChunkName: "migration */) =>
  import('@/screens/addWallet/keyringMigration/MigrationDescription.vue');

const MigrationAccounts = (/* webpackChunkName: "migration */) =>
  import('@/screens/addWallet/keyringMigration/MigrationAccounts.vue');

const UniversalWalletMigration = (/* webpackChunkName: "migration */) =>
  import('@/screens/addWallet/universalWalletMigration/UniversalWalletMigration.vue');

const SecurityNotice = () => import('@/screens/securityNotice/SecurityNotice.vue');
const SecurityNoticeGuide = () => import('@/screens/securityNotice/SecurityNoticeGuide.vue');

export enum Components {
  MigrationDescription = 'MigrationDescription',
  MigrationAccounts = 'MigrationAccounts',
  UniversalWalletMigration = 'UniversalWalletMigration',
  SecurityNotice = 'SecurityNotice',
  SecurityNoticeGuide = 'SecurityNoticeGuide',
  Unlock = 'Unlock',
  ResetWallet = 'ResetWallet',
  ChangePassword = 'ChangePassword',
  Welcome = 'Welcome',
  AddWallet = 'AddWallet',
  MobileWalletAuth = 'MobileWalletAuth',
  Main = 'Main',
  Wallet = 'Wallet',
  Defi = 'Defi',
  Asset = 'Asset',
  AccountsLayout = 'AccountsLayout',
  AccountSetting = 'AccountSetting',
  ChainAccounts = 'ChainAccounts',
  Nodes = 'Nodes',
  Export = 'Export',
  Authorize = 'Authorize',
  ManageAuths = 'ManageAuths',
  DAppDetails = 'DAppDetails',
  MetaRequest = 'MetaRequest',
  Transaction = 'Transaction',
  CreateGoogle = 'CreateGoogle',
  AddFromGoogle = 'AddFromGoogle',
  Polkaswap = 'Polkaswap',
  TokenLocations = 'TokenLocations',
  TokenOverview = 'TokenOverview',
  ManageAssets = 'ManageAssets',
  PortfolioAllocation = 'PortfolioAllocation',
  Polkamarkt = 'Polkamarkt',
  PolkaswapDisclaimer = 'PolkaswapDisclaimer',
  SoraSwap = 'SoraSwap',
  SendForm = 'SendForm',
  ReceiveForm = 'ReceiveForm',
  CrossChainForm = 'CrossChainForm',
  CrossChain = 'CrossChain',
  HashiBridge = 'HashiBridge',
  Staking = 'Staking',
  MyStake = 'MyStake',
  Pools = 'Pools',
  PoolDetails = 'PoolDetails',
  Farming = 'Farming',
  Settings = 'Settings',
  SettingsNetworksAssets = 'SettingsNetworksAssets',
  SettingsChangePassword = 'SettingsChangePassword',
  AccountAccessRecovery = 'AccountAccessRecovery',
  StorageRecovery = 'StorageRecovery',
  IrohaConnect = 'IrohaConnect',
  TonConnectApprove = 'TonConnectApprove',
  TonConnectSessions = 'TonConnectSessions',
  AssetHistory = 'AssetHistory',
  AssetNetworks = 'AssetNetworks',
  WalletConnectInitAuth = 'WalletConnectInitAuth',
  WalletConnectAuthConfirmation = 'WalletConnectAuthConfirmation',
  WalletConnectAuthDetails = 'WalletConnectAuthDetails',
  WalletConnectSessionDetails = 'WalletConnectSessionDetails',
  WalletConnectSessionRequest = 'WalletConnectSessionRequest',
  WalletConnectSignConfirmation = 'WalletConnectSignConfirmation',
  WalletConnectNotSupportedRequest = 'WalletConnectNotSupportedRequest',
  DAppsAuths = 'DAppsAuths',
  WcAuths = 'WcAuths',
  Onboarding = 'Onboarding',
  Currencies = 'Currencies',
  Nfts = 'Nfts',
  NftDetails = 'NftDetails',
  NftCollection = 'NftCollection',
  NftSendForm = 'NftSendForm',
}

// Behind a build flag (src/portfolio/dashboard/dashboardFlag.ts): a build without the dashboard folds this away, import
// included. Where it lives for one token, opened from the portfolio dashboard.
const portfolioDashboardRoutes: RouteRecordRaw[] =
  process.env.FW_PORTFOLIO_DASHBOARD === 'true'
    ? [
        {
          path: 'portfolio/where',
          name: Components.TokenLocations,
          component: () => import('@/screens/portfolio/TokenLocations.vue'),
          props: (route) => ({
            token: firstQueryValue(route.query.token),
            holding: firstQueryValue(route.query.holding),
          }),
          meta: { title: 'wallet', primaryNavigation: 'portfolio' },
        },
      ]
    : [];

// The wallet screen's Portfolio view (the sun-crow allocation chart), behind the same flag and folded away with it.
const portfolioAllocationRoutes: RouteRecordRaw[] =
  process.env.FW_PORTFOLIO_DASHBOARD === 'true'
    ? [
        {
          path: 'allocation',
          name: Components.PortfolioAllocation,
          component: () => import('@/screens/portfolio/PortfolioAllocation.vue'),
          meta: { title: 'wallet', primaryNavigation: 'portfolio' },
        },
      ]
    : [];

const routes: Array<RouteRecordRaw> = [
  {
    path: '/storage-recovery',
    name: Components.StorageRecovery,
    component: () => import('@/screens/settings/StorageRecovery.vue'),
    meta: { title: 'export', calm: true },
  },
  {
    path: '/migration-description',
    name: Components.MigrationDescription,
    component: MigrationDescription,
    meta: {
      title: 'migration',
      calm: true,
    },
  },
  {
    path: '/migration-accounts',
    name: Components.MigrationAccounts,
    component: MigrationAccounts,
    meta: {
      title: 'migration',
      calm: true,
    },
  },
  {
    path: '/universal-wallet-migration',
    name: Components.UniversalWalletMigration,
    component: UniversalWalletMigration,
    meta: {
      title: 'migration',
      calm: true,
    },
  },
  {
    path: '/security-notice',
    name: Components.SecurityNotice,
    component: SecurityNotice,
    meta: {
      title: 'securityNotice',
      calm: true,
    },
  },
  {
    path: '/security-notice/guide',
    name: Components.SecurityNoticeGuide,
    component: SecurityNoticeGuide,
    meta: {
      title: 'securityNotice',
      calm: true,
    },
  },

  {
    path: PASSWORD_SETUP_PATH,
    name: Components.ChangePassword,
    component: ChangePassword,
    meta: {
      title: 'changePassword',
      calm: true,
    },
  },
  {
    path: '/unlock',
    name: Components.Unlock,
    component: Unlock,
    meta: {
      title: 'unlock',
      calm: true,
    },
  },
  {
    path: '/reset',
    name: Components.ResetWallet,
    component: ResetWallet,
    meta: {
      title: 'reset',
      calm: true,
    },
  },
  {
    path: '/welcome',
    name: Components.Welcome,
    component: Welcome,
    meta: {
      title: 'welcome',
    },
  },
  {
    path: '/onboarding',
    name: Components.Onboarding,
    component: Onboarding,
    meta: {
      title: 'onboarding',
    },
  },
  {
    path: '/google/:access_token',
    name: Components.AddFromGoogle,
    component: AddFromGoogle,
    meta: {
      title: 'google',
    },
  },
  {
    path: '/google-create/:access_token',
    name: Components.CreateGoogle,
    component: CreateGoogle,
  },
  {
    path: ADD_WALLET_PATH,
    name: Components.AddWallet,
    component: AddWallet,
    meta: {
      title: 'addWallet',
      calm: true,
    },
  },
  {
    path: '/add-mobile-wallet',
    name: Components.MobileWalletAuth,
    component: MobileWalletAuth,
    meta: {
      title: 'addMobileWallet',
    },
  },
  {
    path: '/authorize',
    name: Components.Authorize,
    component: Authorize,
    meta: {
      title: 'authorize',
      calm: true,
    },
  },
  {
    path: '/ton-connect',
    name: Components.TonConnectApprove,
    component: TonConnectApprove,
    meta: {
      title: 'authorize',
      calm: true,
    },
    beforeEnter: (to, from, next) => {
      if (useExtensionStore().tonConnectRequests?.length) next();
      else next({ name: Components.Wallet });
    },
  },
  {
    path: '/wc-authorize',
    name: Components.WalletConnectAuthConfirmation,
    component: WalletConnectAuthConfirmation,
    meta: {
      calm: true,
    },
  },
  {
    path: '/wc-transaction',
    name: Components.WalletConnectSignConfirmation,
    component: WalletConnectSignConfirmation,
    meta: {
      calm: true,
    },
  },
  {
    path: '/wc-not-supported',
    name: Components.WalletConnectNotSupportedRequest,
    component: WalletConnectNotSupportedRequest,
  },
  {
    path: '/wallet-connect',
    redirect: { name: Components.WalletConnectInitAuth },
  },
  {
    path: '/wc-sign',
    name: Components.WalletConnectSessionRequest,
    component: WalletConnectInitAuth,
  },
  {
    path: '/collection/:contract',
    redirect: { name: Components.Nfts },
  },
  {
    path: '/collection/:contract/:id',
    redirect: { name: Components.Nfts },
  },
  {
    path: '/send-nft/:contract/:id',
    redirect: { name: Components.Nfts },
  },
  {
    path: '/meta',
    name: Components.MetaRequest,
    component: MetaRequest,
    meta: {
      title: 'meta',
      calm: true,
    },
  },
  {
    path: '/transaction',
    name: Components.Transaction,
    component: Transaction,
    meta: {
      title: 'transaction',
      calm: true,
    },
    beforeEnter: (to, from, next) => {
      const extensionStore = useExtensionStore();

      if (haveSignRequests(extensionStore)) next();
      else next({ name: Components.Wallet });
    },
  },
  {
    path: '/send/:assetId/:network',
    redirect: (to) => ({ name: Components.SendForm, params: to.params, query: to.query }),
  },
  {
    path: '/receive/:assetId/:network',
    redirect: (to) => ({ name: Components.ReceiveForm, params: to.params, query: to.query }),
  },
  {
    path: '/cross-chain/:assetId/:network',
    redirect: (to) => ({ name: Components.CrossChainForm, params: to.params }),
  },
  {
    path: '/currencies/:access_token?',
    redirect: (to) => ({ name: Components.Currencies, params: to.params, query: to.query }),
  },
  {
    path: '/nft-collections/:access_token?',
    redirect: (to) => ({ name: Components.Nfts, params: to.params, query: to.query }),
  },
  {
    path: '/auth-management',
    redirect: { name: Components.DAppsAuths, params: { type: 'substrate' } },
  },
  {
    path: '/dapps/:type',
    redirect: (to) => ({ name: Components.DAppsAuths, params: to.params, query: to.query }),
  },
  {
    path: '/wc',
    redirect: { name: Components.WcAuths },
  },
  {
    path: '/dapp-details/:type/:id',
    redirect: (to) => ({ name: Components.DAppDetails, params: to.params, query: to.query }),
  },
  {
    path: '/auth-management/wc-details/:topic',
    redirect: (to) => ({ name: Components.WalletConnectAuthDetails, params: to.params, query: to.query }),
  },
  {
    path: '/sora-swap',
    name: Components.SoraSwap,
    redirect: { name: Components.Polkaswap },
  },
  {
    path: '/pools',
    redirect: { name: Components.Pools },
  },
  {
    path: '/pool-details/:poolName',
    redirect: (to) => ({ name: Components.PoolDetails, params: to.params }),
  },
  {
    path: '/polkaswap-disclaimer',
    redirect: { name: Components.PolkaswapDisclaimer },
  },
  {
    path: '/my-stake/:network',
    redirect: (to) => ({ name: Components.MyStake, params: to.params, query: to.query }),
  },
  {
    path: '/fearless',
    component: Main,
    children: [
      {
        path: '',
        redirect: { name: Components.Wallet },
        meta: {
          title: 'wallet',
        },
      },
      {
        path: 'portfolio/:access_token?',
        alias: 'wallet/:access_token?',
        props: (route) => ({ query: route.query.wallet }),
        name: Components.Wallet,
        component: Wallet,
        redirect: { name: Components.Currencies },
        beforeEnter: async (to, from, next) => {
          if (IS_EXTENSION) await initialAccountsReady;
          const extensionStore = useExtensionStore();

          // Approval selects its own accounts, independently of the wallet
          // currently being viewed in the portfolio.
          if (haveAuthRequests(extensionStore)) {
            next({ name: Components.Authorize });
            return;
          }
          if (extensionStore.tonConnectRequests?.length) {
            next({ name: Components.TonConnectApprove });
            return;
          }
          // Signing also belongs to the queued account. The background checks that signer,
          // so an unrelated recovery-only portfolio selection must not hide the review.
          if (haveSignRequests(extensionStore)) {
            next({ name: Components.Transaction });
            return;
          }
          if (IS_EXTENSION) {
            const accounts = useAccountsStore();
            if (isSelectedWalletRecoveryOnly(accounts.accounts, accounts.selectedWallet.address)) {
              next();
              return;
            }
          }
          if (haveMetaRequests(extensionStore)) next({ name: Components.MetaRequest });
          else next();
        },
        meta: {
          title: 'wallet',
          primaryNavigation: 'portfolio',
        },
        children: [
          {
            path: 'tokens',
            name: Components.Currencies,
            component: Currencies,
            meta: {
              title: 'wallet',
              primaryNavigation: 'portfolio',
            },
          },
          {
            path: 'nfts',
            name: Components.Nfts,
            component: NftCollectionList,
            meta: {
              title: 'wallet',
              primaryNavigation: 'portfolio',
            },
          },
          ...portfolioAllocationRoutes,
        ],
      },
      // One token across the networks it is on: the level between the wallet's list and one network's asset page.
      {
        path: 'portfolio/token/:token',
        name: Components.TokenOverview,
        component: TokenOverview,
        props: (route) => ({ token: String(route.params.token), search: firstQueryValue(route.query.search) }),
        meta: { title: 'wallet', primaryNavigation: 'portfolio' },
      },
      // Which assets the wallet's list shows: what it holds is found on its own, and any other token can be added.
      {
        path: 'portfolio/manage',
        name: Components.ManageAssets,
        component: ManageAssets,
        props: (route) => ({ focus: firstQueryValue(route.query.focus), search: firstQueryValue(route.query.search) }),
        meta: { title: 'wallet', primaryNavigation: 'portfolio' },
      },
      {
        path: 'portfolio/nfts/:chainId/collection/:contract',
        name: Components.NftCollection,
        component: NftCollection,
        meta: { title: 'wallet', primaryNavigation: 'portfolio' },
      },
      {
        path: 'portfolio/nfts/:chainId/collection/:contract/:id',
        name: Components.NftDetails,
        component: NftDetails,
        meta: { title: 'wallet', primaryNavigation: 'portfolio' },
      },
      {
        path: 'portfolio/nfts/:chainId/send/:contract/:id',
        name: Components.NftSendForm,
        component: NftSendForm,
        meta: { title: 'wallet', primaryNavigation: 'portfolio' },
      },
      {
        path: 'portfolio/nfts/collection/:contract/:id?',
        redirect: { name: Components.Nfts },
      },
      {
        path: 'portfolio/nfts/send/:contract/:id',
        redirect: { name: Components.Nfts },
      },
      {
        path: 'portfolio/send/:assetId/:network',
        name: Components.SendForm,
        component: SendForm,
        meta: { title: 'send', primaryNavigation: 'portfolio' },
      },
      {
        path: 'portfolio/receive/:assetId?/:network',
        name: Components.ReceiveForm,
        component: ReceiveForm,
        meta: { title: 'receive', primaryNavigation: 'portfolio' },
      },
      ...portfolioDashboardRoutes,
      {
        path: 'asset/:assetId',
        component: Asset,
        meta: {
          primaryNavigation: 'portfolio',
        },
        children: [
          {
            path: '',
            name: Components.AssetNetworks,
            component: AssetNetworks,
          },
          {
            path: ':selectedNetwork',
            name: Components.AssetHistory,
            component: AssetHistory,
          },
        ],
      },
      {
        path: 'defi',
        name: Components.Defi,
        component: DeFi,
        meta: { title: 'defi', primaryNavigation: 'defi' },
      },
      {
        path: 'defi/staking',
        name: Components.Staking,
        component: Staking,
        meta: { title: 'staking', primaryNavigation: 'defi' },
      },
      {
        path: 'defi/staking/:network',
        name: Components.MyStake,
        component: MyStake,
        beforeEnter: async (to, from, next) => {
          const network = (Array.isArray(to.params.network) ? to.params.network[0] : to.params.network) as NetworkName;
          const stakingStore = useStakingStore();
          const stakingParams = await getStakingNetwork(stakingStore, network);
          if (!stakingParams) return next({ name: Components.Staking });
          const accountsStore = useAccountsStore();
          const recoveryOnly = IS_EXTENSION && isSelectedWalletRecoveryOnly(accountsStore.accounts, accountsStore.selectedWallet.address);

          if (stakingParams.totalStake === '0' && !recoveryOnly) next({ name: Components.Staking });
          else next();
        },
        meta: { title: 'myStake', primaryNavigation: 'defi' },
      },
      {
        path: 'defi/pools',
        name: Components.Pools,
        component: Pools,
        meta: { title: 'pools', primaryNavigation: 'defi' },
      },
      {
        path: 'defi/pools/:poolName',
        name: Components.PoolDetails,
        component: PoolDetails,
        meta: { title: 'poolDetails', primaryNavigation: 'defi' },
      },
      {
        path: 'defi/farming',
        name: Components.Farming,
        component: Farming,
        meta: { title: 'farming', primaryNavigation: 'defi' },
      },
      {
        path: 'defi/polkamarkt/:marketId?',
        name: Components.Polkamarkt,
        component: Polkamarkt,
        meta: { title: 'polkamarkt', primaryNavigation: 'defi' },
      },
      {
        path: 'polkaswap',
        name: Components.Polkaswap,
        component: SoraSwap,
        meta: { title: 'soraSwap', primaryNavigation: 'polkaswap', embedded: true },
      },
      {
        path: 'polkaswap/disclaimer',
        name: Components.PolkaswapDisclaimer,
        component: PolkaswapDisclaimer,
        meta: { title: 'polkaswapDisclaimer', primaryNavigation: 'polkaswap' },
      },
      {
        path: 'cross-chain',
        name: Components.CrossChain,
        component: CrossChain,
        props: (route) => ({
          requestedOriginChainId: firstQueryValue(route.query.originChainId),
          requestedAssetKey: firstQueryValue(route.query.assetKey),
        }),
        meta: { title: 'crossChain', primaryNavigation: 'cross-chain' },
      },
      {
        path: 'cross-chain/hashi',
        name: Components.HashiBridge,
        component: HashiBridge,
        props: (route) => ({ requestedDirection: firstQueryValue(route.query.direction) }),
        meta: { title: 'crossChain', primaryNavigation: 'cross-chain' },
      },
      {
        path: 'cross-chain/transfer/:assetId/:network',
        name: Components.CrossChainForm,
        component: CrossChainForm,
        meta: { title: 'crossChain', primaryNavigation: 'cross-chain' },
      },
      {
        path: 'settings',
        name: Components.Settings,
        component: Settings,
        meta: { title: 'settings', primaryNavigation: 'settings' },
      },
      {
        path: 'settings/networks-assets',
        name: Components.SettingsNetworksAssets,
        component: NetworksAssetsSettings,
        meta: { title: 'settings', primaryNavigation: 'settings' },
      },
      {
        path: 'settings/change-password',
        name: Components.SettingsChangePassword,
        component: ChangePassword,
        meta: { title: 'changePassword', primaryNavigation: 'settings', calm: true },
      },
      {
        path: 'settings/account-access',
        name: Components.AccountAccessRecovery,
        component: AccountAccessRecovery,
        props: (route) => ({
          address: firstQueryValue(route.query.address),
          mode: firstQueryValue(route.query.mode),
        }),
        meta: { title: 'settings', primaryNavigation: 'settings', calm: true },
      },
      {
        path: 'settings/iroha-connect',
        name: Components.IrohaConnect,
        component: IrohaConnect,
        meta: { title: 'settings', primaryNavigation: 'settings' },
        beforeEnter: createIrohaConnectRouteGuard(Components.Settings),
      },
      {
        path: 'settings/ton-connect',
        name: Components.TonConnectSessions,
        component: TonConnectSessions,
        meta: { title: 'settings', primaryNavigation: 'settings' },
      },
      {
        path: 'settings/wallet-connect',
        name: Components.WalletConnectInitAuth,
        component: WalletConnectInitAuth,
        meta: { title: 'settings', primaryNavigation: 'settings' },
      },
      {
        path: 'settings/connections',
        component: AuthManagement,
        meta: { title: 'settings', primaryNavigation: 'settings' },
        children: [
          {
            path: '',
            name: Components.ManageAuths,
            component: ManageAuths,
            redirect: { name: Components.DAppsAuths, params: { type: 'substrate' } },
            children: [
              {
                path: 'dapps/:type',
                name: Components.DAppsAuths,
                component: DAppsAuths,
                meta: { primaryNavigation: 'settings', calm: true },
              },
              {
                path: 'wallet-connect',
                name: Components.WcAuths,
                component: WcAuths,
                meta: { primaryNavigation: 'settings' },
              },
            ],
          },
          {
            path: 'dapp/:type/:id',
            name: Components.DAppDetails,
            component: DAppDetails,
            meta: { primaryNavigation: 'settings', calm: true },
          },
          {
            path: 'wallet-connect/:topic',
            name: Components.WalletConnectAuthDetails,
            component: WalletConnectAuthDetails,
            meta: { primaryNavigation: 'settings' },
          },
        ],
      },
      {
        path: 'settings/accounts',
        component: AccountsLayout,
        meta: { title: 'settings', primaryNavigation: 'settings' },
        children: [
          {
            path: '',
            name: Components.AccountSetting,
            component: AccountSetting,
            meta: { title: 'accountSetting', primaryNavigation: 'settings' },
          },
          {
            path: 'chains/:type',
            name: Components.ChainAccounts,
            component: ChainAccounts,
            meta: { title: 'accounts', primaryNavigation: 'settings' },
          },
          {
            path: 'network/:network',
            name: Components.Nodes,
            component: Nodes,
            meta: { title: 'nodes', primaryNavigation: 'settings' },
          },
          {
            path: 'network/:network/export',
            name: Components.Export,
            component: Export,
            meta: { title: 'export', primaryNavigation: 'settings', calm: true },
          },
        ],
      },
    ],
    beforeEnter: async (to, from, next) => {
      const accountsStore = useAccountsStore();
      await initialAccountsReady;
      if (!hasSelectedWallet(accountsStore)) next({ name: Components.Welcome });
      else next();
    },
  },
  {
    path: '/accounts',
    redirect: { name: Components.AccountSetting },
  },
  {
    path: '/chain-accounts/:type',
    redirect: (to) => ({ name: Components.ChainAccounts, params: to.params, query: to.query }),
  },
  {
    path: '/accounts/:network/export',
    redirect: (to) => ({ name: Components.Export, params: to.params, query: to.query }),
  },
  {
    path: '/accounts/:network',
    redirect: (to) => ({ name: Components.Nodes, params: to.params, query: to.query }),
  },
  {
    path: '/:pathMatch(.*)*',
    component: Welcome,
    beforeEnter: async (to, from, next) => {
      const isLock = await keyringIsLocked();

      if (isLock) next({ name: Components.Unlock });
      else if (hasSelectedWallet(useAccountsStore())) next({ name: Components.Currencies });
      else next();
    },
  },
];

export default routes;
