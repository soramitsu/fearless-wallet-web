import type {
  RequestHashiAssets,
  RequestHashiContinue,
  RequestHashiContinueQuote,
  RequestHashiQuote,
  RequestHashiTransfer,
  ResponseHashiAssets,
  ResponseHashiContinueQuote,
  ResponseHashiQuote,
  ResponseHashiTransfer,
  RequestHashiTransfers,
  ResponseHashiTransfers,
} from '@/hashi/types';
import type { RecoveryRecordSummary } from '@extension-base/stores/WalletRecoveryRecords';
import type { NetworkMapEdit } from '@extension-base/services/network-service/preferences';
import type { EvmRequests, SolanaRequests, TonRequests } from '@extension-base/services/request-service/types';
import type {
  TonConnectApprovalRequest,
  TonConnectEvent,
  TonConnectSessionView,
  TonConnectWalletResponse,
} from '@extension-base/services/ton-connect-service';
import type { TonSwapWebRequest } from '@extension-base/services/ton-connect-service/tonSwapWeb';
import type { AccountLiquidity } from '@/sora/types';
import type { RequestArguments } from '@extension-base/utils/jsonRpc';
import type {
  RequestEvmEvents,
  EvmEvent,
  ResponseEvmProviderSend,
  RequestEvmProviderSend,
  IrohaConnectRequest,
  IrohaConnectResponse,
  SolanaConnectRequest,
  SolanaConnectResponse,
  SolanaSignAllTransactionsRequest,
  SolanaSignAllTransactionsResponse,
  SolanaSignAndSendTransactionRequest,
  SolanaSignAndSendTransactionResponse,
  SolanaSignMessageRequest,
  SolanaSignMessageResponse,
  SolanaSignTransactionRequest,
  SolanaSignTransactionResponse,
} from '@extension-base/page/types';
import type {
  PoolsParamsRequest,
  PoolsParamsResponse,
  MakePoolsRequest,
  GetShareOfPoolResponse,
  GetShareOfPoolRequest,
  DefaultParams as DefaultPoolParams,
  DemeterMutationRequest,
  DemeterPoolsResponse,
} from '@extension-base/services/pools-service/types';
import type {
  NftSendTx,
  NftTx,
  NftSettings,
  CheckNftResponse,
  AvailableNftPayload,
  AvailableNftResponse,
  RequestSettingsChangePayload,
  ChainNftState,
  AlchemyOwnedNftsResponse,
} from '@extension-base/services/nft-service/types';
import type { AssetDiscoverySweepResult } from '@extension-base/services/asset-discovery-service';
import type {
  PairingSubjectType,
  RequestApproveConnectWalletSession,
  RequestApproveWalletConnect,
  // RequestApproveWalletConnectNotSupport,
  RequestConnectWalletConnect,
  RequestDisconnectWalletConnectSession,
  RequestReconnectConnectWalletSession,
  RequestRejectConnectWalletSession,
  RequestRejectWalletConnectNotSupport,
  WalletConnectNotSupportRequest,
  WalletConnectSessionRequest,
  WalletConnectTransactionRequest,
} from '@extension-base/services/wallet-connect-service/types';
import type {
  IrohaConnectAccountRequest,
  IrohaConnectPendingRequest,
  IrohaConnectSnapshot,
  IrohaConnectStartRequest,
} from '@extension-base/services/iroha-connect-service/types';
import type {
  StakingParamsRequest,
  StakingParamsResponse,
  MyStakingInfoResponse,
  MakeStakingRequest,
  RewardsResponse,
  CheckControllerRequest,
  getRewardsRequest,
  StakingNetworkRequest,
  GetPayoutsFeeRequest,
  GetNominateNetworkFeeRequest,
  RequestBond,
} from '@extension-base/services/staking-service/types';
import type { SignerPayloadRaw, SignerPayloadJSON } from '@polkadot/types/types';
import type { WcSession } from '@extension-base/services/wallet-connect-service/protocol/types';
import type {
  BasicTxResponse,
  NotificationResponse,
  RequestCrossChain,
  RequestSwap,
  RequestTransfer,
  ResponseCheckTransfer,
  RequestEvmCancelPreviousSend,
  ResponseCheckEvmCancel,
  SigningRequest,
  RequestAccountCreateSuri,
  RequestAddressCreate,
  RequestAccountExport,
  ResponseAccountExport,
  RequestAccountForget,
  RequestAccountName,
  AccountJson,
  RequestAccountValidate,
  RequestAuthorizeApprove,
  ResponseAuthorizeList,
  AuthorizeRequest,
  RequestUpdateAuthorizedAccounts,
  RequestActiveTabsUrlUpdate,
  RequestJsonRestore,
  RequestJsonValidate,
  ValidateJsonResult,
  RequestMetadataApprove,
  RequestMetadataReject,
  MetadataRequest,
  RequestSigningApprove,
  RequestSigningApproveSignature,
  RequestSigningCancel,
  RequestTonConnectApprove,
  RequestTonConnectConnect,
  RequestTonConnectDisconnect,
  RequestTonConnectEvents,
  RequestTonConnectReject,
  GoogleFileId,
  ActiveTabAuthorizeStatus,
  RequestCheckTransfer,
  RequestCheckCrossChain,
  ResponseCheckCrossChain,
  BalanceJson,
  PriceJson,
  RequestAccountUnsubscribe,
  RequestAuthorizeTab,
  AuthResponse,
  ResponseSigning,
  ResponseRpcListProviders,
  RequestRpcSend,
  RequestRpcSubscribe,
  RequestCheckSwap,
  ResponseCheckSwap,
  ResponseMakeSwap,
  SwapProgress,
  RequestUpdateMeta,
  RequestTotalBalances,
  ResponseTotalBalances,
  RequestPortfolioHoldings,
  ResponsePortfolioHoldings,
  RequestSigningSubscribe,
  FetchBalanceRequest,
  ResponseNftTransfer,
  FetchBalancePayload,
  RequestCheckScam,
  ResponseCheckScam,
  RequestExportSeed,
  ResponseExportSeed,
  RequestRawSeedAvailable,
  RequestChangePassword,
  RequestUnlockExtension,
  RequestMigratePassword,
  LegacyPasswordAccountSummary,
  AccountAccessStatus,
  RequestRecoverAccountWithPassword,
  ResponseRecoverAccountWithPassword,
  RequestRecoverAccountWithPhrase,
  ResponseRecoverAccountWithPhrase,
  RequestUniversalWalletPasswordAccount,
  RequestUniversalWalletPasswordDiscovery,
  RequestUniversalWalletPasswordPath,
  ResponseUniversalWalletPasswordPath,
  ResponseUniversalWalletWatchedCheck,
  UniversalWalletPasswordDiscoveryItem,
  UniversalWalletPasswordStatus,
  UniversalWalletPasswordSwitchResult,
  DeletedWalletSummary,
  RequestRestoreDeletedWallet,
  ResponseRestoreDeletedWallet,
  RequestGenerateMnemonic,
  RequestValidateMnemonic,
  RequestTonImportCandidates,
  TonImportCandidateInfo,
  RequestSubstratePasswordAccounts,
  SubstratePasswordAccountInfo,
  RequestUpdateCurrentAccount,
  ResponseBalanceRequest,
  RequestGetHistory,
  DecryptForCosignerData,
  EncryptByCosignerData,
  FinalEncryptedStructure,
} from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import type {
  InjectedAccount,
  MetadataDef,
  InjectedMetadataKnown,
  ProviderMeta,
} from '@polkadot/extension-inject/types';
import type { JsonRpcResponse } from '@polkadot/rpc-provider/types';
import type { KeyringPair$Json } from '@subwallet/keyring/types';
import type { UniversalWalletMigrationSnapshot } from '@/util/universalWalletMigrationContract';
import type {
  PolkamarktMutationRequest,
  PolkamarktMutationResponse,
  PolkamarktQuote,
  PolkamarktQuoteRequest,
  PolkamarktSnapshot,
} from '@/defi/polkamarkt/types';
import type {
  LegacyExposureStatus,
  RequestUpdateLegacyExposure,
} from '@extension-base/services/legacy-exposure-service';
import type { SoraDisclaimerStatus } from '@/defi/soraDisclaimer';
import type {
  DerivationPath,
  GoogleAuthTypes,
  VerifyTokenResponse,
  IGetFilesResponse,
  ICreateFile,
  FilesResponse,
  SoraFees,
  OnboardingStories,
  FiatJson,
  TonEventTokens,
  TonHistorySnapshot,
} from '@/interfaces';

export interface RequestSignatures {
  // Keyring state
  'pri(keyring.hasMasterPassword)': [null, boolean];
  'pri(keyring.hasAccounts)': [null, boolean];
  'pri(keyring.keyringIsLocked)': [null, boolean];
  'pri(keyring.subscribeLock)': [null, boolean, boolean];
  'pri(keyring.changePassword)': [RequestChangePassword, boolean];
  'pri(keyring.unlock)': [RequestUnlockExtension, boolean | 'ton-recovery-required' | 'ton-storage-unavailable'];
  'pri(keyring.lock)': [boolean, boolean];
  'pri(keyring.reset)': [null, boolean];
  'pri(keyring.getAccessStatus)': [null, AccountAccessStatus];
  'pri(keyring.getMigrationAccounts)': [null, LegacyPasswordAccountSummary[]];
  'pri(keyring.isNeedMigration)': [null, boolean];
  'pri(keyring.getUniversalWalletMigrationSnapshot)': [null, UniversalWalletMigrationSnapshot];
  'pri(keyring.migrateMasterPassword)': [RequestMigratePassword, boolean];
  'pri(keyring.deferLegacyPasswordMigration)': [null, boolean];
  'pri(keyring.recoverAccountWithPassword)': [RequestRecoverAccountWithPassword, ResponseRecoverAccountWithPassword];
  'pri(keyring.recoverAccountWithPhrase)': [RequestRecoverAccountWithPhrase, ResponseRecoverAccountWithPhrase];

  // Account Management
  'pri(accounts.validate.path)': [DerivationPath, boolean];
  'pri(accounts.create)': [RequestAccountCreateSuri, string];
  'pri(accounts.create.mobile)': [RequestAddressCreate, boolean];
  'pri(addresses.create)': [RequestAddressCreate, boolean];
  'pri(accounts.update.meta)': [RequestUpdateMeta, boolean];
  'pri(accounts.export.json)': [RequestAccountExport, ResponseAccountExport];
  'pri(accounts.export.backup)': [string, ResponseAccountExport];
  'pri(migrate.export.json)': [string, ResponseAccountExport];
  'pri(keyring.export.mnemonic)': [RequestExportSeed, ResponseExportSeed];
  'pri(keyring.export.rowSeed)': [RequestExportSeed, ResponseExportSeed];
  'pri(keyring.export.rawSeedAvailable)': [RequestRawSeedAvailable, boolean];
  'pri(keyring.generateMnemonic)': [RequestGenerateMnemonic, string];
  'pri(keyring.mnemonicValidate)': [RequestValidateMnemonic, boolean];
  'pri(keyring.tonImportCandidates)': [RequestTonImportCandidates, TonImportCandidateInfo[]];
  'pri(keyring.substratePasswordAccounts)': [RequestSubstratePasswordAccounts, SubstratePasswordAccountInfo[]];
  'pri(keyring.universalWalletPasswordDiscovery)': [RequestUniversalWalletPasswordDiscovery, UniversalWalletPasswordDiscoveryItem[]];
  'pri(accounts.universalWalletPassword.status)': [RequestUniversalWalletPasswordAccount, UniversalWalletPasswordStatus];
  'pri(accounts.universalWalletPassword.addPath)': [RequestUniversalWalletPasswordPath, ResponseUniversalWalletPasswordPath];
  'pri(accounts.universalWalletPassword.switch)': [RequestUniversalWalletPasswordAccount, UniversalWalletPasswordSwitchResult[]];
  'pri(accounts.universalWalletPassword.checkWatched)': [RequestUniversalWalletPasswordAccount, ResponseUniversalWalletWatchedCheck];
  'pri(accounts.forget)': [RequestAccountForget, boolean];
  'pri(accounts.recovery.list)': [null, RecoveryRecordSummary[]];
  'pri(accounts.recovery.export)': [null, { json: string }];
  'pri(accounts.deleted.list)': [null, DeletedWalletSummary[]];
  'pri(accounts.deleted.restore)': [RequestRestoreDeletedWallet, ResponseRestoreDeletedWallet];
  'pri(accounts.list)': [null, InjectedAccount[]];
  'pri(accounts.name)': [RequestAccountName, boolean];
  'pri(accounts.subscribe)': [null, AccountJson[], AccountJson[]];
  'pri(accounts.validate)': [RequestAccountValidate, boolean];
  'pri(accounts.update.current)': [RequestUpdateCurrentAccount, boolean];
  'pri(accounts.update.currentNetwork)': [string, boolean];
  'pri(accounts.totalBalances)': [RequestTotalBalances | null, ResponseTotalBalances[]];
  'pri(accounts.portfolioHoldings)': [RequestPortfolioHoldings | null, ResponsePortfolioHoldings[]];
  'pri(accounts.getHistory)': [RequestGetHistory, TonEventTokens | TonHistorySnapshot];

  // App Management - networks
  // Network, APIs, Custom tokens functions
  'pri(app.port.ping)': [null, boolean];
  'pri(app.isReady)': [null, boolean];
  'pri(networkMap.upsert)': [NetworkMapEdit, void];
  'pri(networkMap.getSubscription)': [null, Record<string, NetworkJson>, Record<string, NetworkJson>];
  'pri(selectedNetworks.getSubscription)': [null, string, string];
  'pri(networkMap.toggle.favorite)': [string | { networkName: string; address: string; favorite?: boolean }, void];

  // Authorize
  'pri(authorize.approve)': [RequestAuthorizeApprove, boolean];
  'pri(authorize.list)': [null, ResponseAuthorizeList];
  'pri(authorize.requests)': [null, AuthorizeRequest[], AuthorizeRequest[]];
  'pri(authorize.remove)': [string, ResponseAuthorizeList];
  'pri(authorize.delete.request)': [string, void];
  'pri(authorize.cancel)': [string, boolean];
  'pri(authorize.update)': [RequestUpdateAuthorizedAccounts, void];
  'pri(tabs.update.activeTabsUrl)': [RequestActiveTabsUrlUpdate, void];
  'pri(accounts.json.restore)': [RequestJsonRestore, string];
  'pri(accounts.json.valid)': [RequestJsonValidate, ValidateJsonResult];
  'pri(metadata.approve)': [RequestMetadataApprove, boolean];
  'pri(metadata.reject)': [RequestMetadataReject, boolean];
  'pri(metadata.requests)': [null, MetadataRequest[], MetadataRequest[]];
  'pri(signing.approve)': [RequestSigningApprove, boolean | BasicTxResponse];
  'pri(signing.approve.signature)': [RequestSigningApproveSignature, boolean];
  'pri(signing.cancel)': [RequestSigningCancel, boolean];
  'pri(signing.requests)': [null, SigningRequest[], SigningRequest[]];
  'pri(signing.solanaRequests)': [null, SolanaRequests, SolanaRequests];
  'pri(signing.tonRequests)': [null, TonRequests, TonRequests];

  // TON Connect: connect prompts and connected pages
  'pri(tonConnect.requests)': [null, TonConnectApprovalRequest[], TonConnectApprovalRequest[]];
  'pri(tonConnect.tonSwapWeb)': [TonSwapWebRequest, TonConnectEvent | TonConnectWalletResponse | boolean];
  'pri(tonConnect.cancelTonSwapWeb)': [string, boolean];
  'pri(tonConnect.approve)': [RequestTonConnectApprove, boolean];
  'pri(tonConnect.reject)': [RequestTonConnectReject, boolean];
  'pri(tonConnect.sessions)': [null, TonConnectSessionView[], TonConnectSessionView[]];
  'pri(tonConnect.disconnect)': [RequestTonConnectDisconnect, TonConnectSessionView[]];

  'pri(window.open)': [string, boolean];
  'pri(google.auth)': [GoogleAuthTypes, void];
  'pri(google.verify.token)': [{ token: string }, VerifyTokenResponse | null];
  'pri(google.get.files)': [{ token: string }, IGetFilesResponse];
  'pri(google.get.file)': [GoogleFileId, KeyringPair$Json];
  'pri(google.create.file)': [ICreateFile, FilesResponse];
  'pri(google.delete.file)': [GoogleFileId, void];
  'pri(tab.status)': [null, ActiveTabAuthorizeStatus];

  // Transfer, CrossChain, Sora Swap
  'pri(accounts.checkTransfer)': [RequestCheckTransfer, ResponseCheckTransfer];
  'pri(accounts.makeTransfer)': [RequestTransfer, BasicTxResponse, BasicTxResponse];
  // The cancel of an EVM send whose outcome is unknown: its fee, then the cancel itself.
  'pri(accounts.checkEvmCancel)': [RequestEvmCancelPreviousSend, ResponseCheckEvmCancel];
  'pri(accounts.makeEvmCancel)': [RequestEvmCancelPreviousSend, BasicTxResponse];
  // The outcome of this request of the same page, a send or an EVM cancel, is on screen.
  'pri(accounts.outcomeShown)': [string, boolean];

  'pri(accounts.checkCrossChain)': [RequestCheckCrossChain, ResponseCheckCrossChain];
  'pri(accounts.makeCrossChain)': [RequestCrossChain, BasicTxResponse, BasicTxResponse];

  'pri(accounts.swapReceiptStatus)': [
    import('@extension-base/stores/SoraSwapJournal').SwapReceiptRequest,
    import('@extension-base/stores/SoraSwapJournal').SwapReceiptStatus
  ];
  'pri(accounts.checkSwap)': [RequestCheckSwap, ResponseCheckSwap];
  'pri(accounts.makeSwap)': [RequestSwap, ResponseMakeSwap, SwapProgress];

  'pri(policy.soraDisclaimer.status)': [null, SoraDisclaimerStatus];
  'pri(policy.soraDisclaimer.accept)': [{ version: number }, SoraDisclaimerStatus];

  'pri(security.legacyExposure.status)': [null, LegacyExposureStatus];
  'pri(security.legacyExposure.acknowledge)': [null, LegacyExposureStatus];
  'pri(security.legacyExposure.update)': [RequestUpdateLegacyExposure, LegacyExposureStatus];

  'pri(accounts.soraFees.subscribe)': [null, SoraFees, SoraFees];

  // HASHI: SORA ↔ Ethereum bridge
  'pri(hashi.assets)': [RequestHashiAssets, ResponseHashiAssets];
  'pri(hashi.quote)': [RequestHashiQuote, ResponseHashiQuote];
  'pri(hashi.send)': [RequestHashiTransfer, ResponseHashiTransfer];
  'pri(hashi.continueQuote)': [RequestHashiContinueQuote, ResponseHashiContinueQuote];
  'pri(hashi.continue)': [RequestHashiContinue, ResponseHashiTransfer];
  'pri(hashi.transfers)': [RequestHashiTransfers, ResponseHashiTransfers];
  'pri(accounts.checkScamAddress)': [RequestCheckScam, ResponseCheckScam];

  // Staking
  'pri(staking.stakingParams)': [StakingParamsRequest, StakingParamsResponse];
  'pri(staking.checkController)': [CheckControllerRequest, boolean];
  'pri(staking.rewards)': [getRewardsRequest, RewardsResponse];
  'pri(staking.myStaking)': [StakingNetworkRequest, MyStakingInfoResponse];
  'pri(staking.makeStaking)': [MakeStakingRequest, BasicTxResponse];
  'pri(staking.getPayoutsFee)': [GetPayoutsFeeRequest, string];
  'pri(staking.getNominateNetworkFee)': [GetNominateNetworkFeeRequest, string];
  'pri(staking.getBondAndNominateNetworkFee)': [RequestBond, string];

  // Pools
  'pri(pools.poolsParams)': [PoolsParamsRequest, PoolsParamsResponse];
  'pri(pools.makePool)': [MakePoolsRequest, BasicTxResponse];
  'pri(pools.shareOfPool)': [GetShareOfPoolRequest, GetShareOfPoolResponse];
  'pri(pools.unsubscribePools)': [null, void];
  'pri(pools.accountLiquidity)': [null, boolean, AccountLiquidity[]];
  'pri(pools.getAmountValue)': [DefaultPoolParams, string];
  'pri(pools.demeter.get)': [null, DemeterPoolsResponse];
  'pri(pools.demeter.mutate)': [DemeterMutationRequest, BasicTxResponse];

  // Native SORA Polkamarkt
  'pri(defi.polkamarkt.snapshot)': [{ marketId?: string }, PolkamarktSnapshot];
  'pri(defi.polkamarkt.quote)': [PolkamarktQuoteRequest, PolkamarktQuote];
  'pri(defi.polkamarkt.mutate)': [PolkamarktMutationRequest, PolkamarktMutationResponse];

  // Ether
  'pri(balance)': [null, BalanceJson];
  'pri(balance.refresh)': [null, boolean];
  'pri(fetch.evm.balance)': [FetchBalancePayload, void];
  'pri(balance.subscription)': [null, BalanceJson, BalanceJson];
  'pri(fetch.balance)': [FetchBalanceRequest, ResponseBalanceRequest[]];
  'pri(asset.discovery.sweep)': [null, AssetDiscoverySweepResult];
  'pri(signing.evmRequests)': [null, EvmRequests, EvmRequests];

  // price
  'pri(price.update.currency)': [string, void];
  'pri(price.subscription)': [null, PriceJson, PriceJson];
  'pri(price.getFiats)': [null, FiatJson[]];

  // Evm
  'evm(events.subscribe)': [RequestEvmEvents, boolean, EvmEvent];
  'evm(request)': [RequestArguments, unknown];
  'evm(authorizeUrl)': [RequestArguments, unknown];
  'evm(provider.send)': [RequestEvmProviderSend, string | number, ResponseEvmProviderSend];

  // Solana dApp provider
  'solana(authorizeUrl)': [SolanaConnectRequest, SolanaConnectResponse];
  'solana(accounts)': [null, SolanaConnectResponse];
  'solana(disconnect)': [null, SolanaConnectResponse];
  'solana(events.subscribe)': [null, boolean, SolanaConnectResponse];
  'solana(signMessage)': [SolanaSignMessageRequest, SolanaSignMessageResponse];
  'solana(signTransaction)': [SolanaSignTransactionRequest, SolanaSignTransactionResponse];
  'solana(signAndSendTransaction)': [SolanaSignAndSendTransactionRequest, SolanaSignAndSendTransactionResponse];
  'solana(signAllTransactions)': [SolanaSignAllTransactionsRequest, SolanaSignAllTransactionsResponse];

  // TON Connect JS bridge (window.Fearless.tonconnect)
  'ton(connect)': [RequestTonConnectConnect, TonConnectEvent];
  'ton(restoreConnection)': [null, TonConnectEvent];
  'ton(send)': [unknown, TonConnectWalletResponse];
  'ton(disconnect)': [null, boolean];
  'ton(events.subscribe)': [RequestTonConnectEvents, boolean, TonConnectEvent];

  // Iroha/Nexus dApp provider
  'iroha(authorizeUrl)': [IrohaConnectRequest, IrohaConnectResponse];
  'iroha(accounts)': [IrohaConnectRequest | null, IrohaConnectResponse];
  'iroha(disconnect)': [null, IrohaConnectResponse];
  'iroha(events.subscribe)': [IrohaConnectRequest | null, boolean, IrohaConnectResponse];

  // OnBoarding
  'pri(onboarding.isRequired)': [null, boolean];
  'pri(onboarding.getStories)': [string, OnboardingStories];
  'pri(onboarding.setComplete)': [null, void];

  // Public/external requests, i.e. from a page
  'pub(decrypt.cosigner)': [DecryptForCosignerData, string];
  'pub(encrypt.cosigner)': [EncryptByCosignerData, FinalEncryptedStructure];
  'pub(accounts.list)': [null, InjectedAccount[]];
  'pub(accounts.subscribe)': [null, string, InjectedAccount[]];
  'pub(accounts.unsubscribe)': [RequestAccountUnsubscribe, boolean];
  'pub(authorize.tab)': [RequestAuthorizeTab, Promise<AuthResponse>];
  'pub(bytes.sign)': [SignerPayloadRaw, ResponseSigning];
  'pub(extrinsic.sign)': [SignerPayloadJSON, ResponseSigning];
  'pub(metadata.list)': [null, InjectedMetadataKnown[]];
  'pub(metadata.provide)': [MetadataDef, boolean];
  'pub(phishing.redirectIfDenied)': [null, boolean];
  'pub(rpc.listProviders)': [void, ResponseRpcListProviders];
  'pub(rpc.send)': [RequestRpcSend, JsonRpcResponse<unknown>];
  'pub(rpc.startProvider)': [string, ProviderMeta];
  'pub(rpc.subscribe)': [RequestRpcSubscribe, number, JsonRpcResponse<unknown>];
  'pub(rpc.subscribeConnected)': [null, boolean, boolean];

  // Wallet Connect
  'pri(walletConnect.connect)': [RequestConnectWalletConnect, boolean];
  'pri(walletConnect.requests.connect.subscribe)': [null, WalletConnectSessionRequest[], WalletConnectSessionRequest[]];
  'pri(walletConnect.session.approve)': [RequestApproveConnectWalletSession, NotificationResponse];
  'pri(walletConnect.session.reject)': [RequestRejectConnectWalletSession, boolean];
  'pri(walletConnect.session.reconnect)': [RequestReconnectConnectWalletSession, boolean];
  'pri(walletConnect.session.subscribe)': [null, WcSession[], WcSession[]];
  'pri(walletConnect.session.disconnect)': [RequestDisconnectWalletConnectSession, boolean];
  'pri(walletConnect.requests.notSupport.subscribe)': [
    null,
    WalletConnectNotSupportRequest[],
    WalletConnectNotSupportRequest[]
  ];
  // 'pri(walletConnect.notSupport.approve)': [RequestApproveWalletConnectNotSupport, boolean];
  'pri(walletConnect.notSupport.reject)': [RequestRejectWalletConnectNotSupport, boolean];

  'pri(walletConnect.signing.requests.subscribe)': [
    RequestSigningSubscribe,
    WalletConnectTransactionRequest[],
    WalletConnectTransactionRequest[]
  ];
  'pri(walletConnect.request.approve)': [RequestApproveWalletConnect, boolean | BasicTxResponse];
  'pri(walletConnect.request.reject)': [{ approvalId: string }, boolean];

  // Wallet Connect dApp
  'pri(walletConnect.app.connect)': [null, string];
  'pri(walletConnect.app.disconnect)': [null, string];
  'pri(walletConnect.app.subscribePairing)': [string, PairingSubjectType, PairingSubjectType];
  'pri(walletConnect.app.pairing)': [string, string];
  'pri(walletConnect.app.cancelPairing)': [string, boolean];

  // IrohaConnect wallet relay (Uranai-compatible v1)
  'pri(irohaConnect.connect)': [IrohaConnectStartRequest, IrohaConnectSnapshot];
  'pri(irohaConnect.subscribe)': [null, IrohaConnectSnapshot, IrohaConnectSnapshot];
  'pri(irohaConnect.session.approve)': [IrohaConnectAccountRequest, IrohaConnectSnapshot];
  'pri(irohaConnect.session.reject)': [null, IrohaConnectSnapshot];
  'pri(irohaConnect.request.approve)': [IrohaConnectPendingRequest, IrohaConnectSnapshot];
  'pri(irohaConnect.request.reject)': [IrohaConnectPendingRequest, IrohaConnectSnapshot];
  'pri(irohaConnect.disconnect)': [null, IrohaConnectSnapshot];
  'pri(irohaConnect.error.clear)': [null, IrohaConnectSnapshot];

  // Nfts
  'pri(nft.get.all)': [string, AlchemyOwnedNftsResponse];
  'pri(nft.subscribe)': [null, ChainNftState, ChainNftState];
  'pri(nft.fetch)': [string, void];
  'pri(nft.send)': [NftSendTx, ResponseNftTransfer];
  'pri(nft.fetchNftsForContract)': [AvailableNftPayload, AvailableNftResponse];
  'pri(nft.checkSend)': [NftTx, CheckNftResponse];
  'pri(nft.settings.get)': [string, NftSettings];
  'pri(nft.settings)': [RequestSettingsChangePayload, void];

  // popup
  'pri(popup.getIds)': [null, number[]];
}
