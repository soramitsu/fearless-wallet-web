import WalletRecoveryRecords from '@extension-base/stores/WalletRecoveryRecords';
import { walletAddressIdentity } from '@extension-base/services/keyring-service/DeletedWallets';
import { validatePolkadotSigningContext } from '@extension-base/services/wallet-connect-service/polkadotSigningContext';
import { chrome } from '@extension-base/utils/crossenv';
import { subscriptionIdentity } from '@extension-base/utils/subscriptionIdentity';
import { type UntilShown } from '@extension-base/utils/onceShown';
import { stoppedByPreviousSend, type ReportTransfer } from '@extension-base/api/previousSend';
import { checkIfDenied } from '@polkadot/phishing';
import { assert } from '@polkadot/util';
import { isEthereumAddress } from '@polkadot/util-crypto';
import {
  assertSubstrateSigningPair,
  validateSubstrateSigningAccount,
} from '@extension-base/services/request-service/handlers/substrateSigningAccount';
import { ethers, formatUnits, Wallet } from 'ethers';
import {
  cancelEvmInDoubtSend,
  evmPreviousSendResponse,
  makeEVMTransfer,
  quoteEvmCancel,
  quoteEVMTransfer,
  signAndSendSiteEvmTransaction,
} from '@extension-base/api/evm/transfer';
import { EVM_NO_PREVIOUS_SEND, EvmPreviousSendError } from '@extension-base/api/evm/inDoubtSends';
import { currentEvmAsset, reviewedEvmAsset } from '@extension-base/api/evm/assetReview';
import {
  isBitcoinTransferNetwork,
  makeBitcoinTransfer,
  quoteBitcoinTransfer,
} from '@extension-base/api/bitcoin/transfer';
import {
  estimateIrohaTransferFee,
  isIrohaTransferNetwork,
  makeIrohaTransfer,
} from '@extension-base/api/iroha/transfer';
import {
  getIrohaTransferFrameBytes,
  requireProductionIrohaTransferCodec,
} from '@extension-base/api/iroha/productionTransferCodec';
import {
  isSolanaTransferNetwork,
  makeSolanaTransfer,
  quoteSolanaTransfer,
  SolanaTransactionStatusUnknownError,
} from '@extension-base/api/solana/transfer';
import { withSiteSolanaSend } from '@extension-base/api/solana/siteSend';
import { estimateFee, makeTransfer } from '@extension-base/api/substrate/transfer';
import { assertSubstrateSendAvailable } from '@extension-base/api/substrate/shared/sendsInDoubt';
import { captureWalletResetGuard, WalletResetContextChanged } from '@extension-base/api/walletResetGuard';
import { createSwap, prepareSwapExecution } from '@extension-base/api/substrate/sora';
import FWExtensionBase from '@extension-base/background/handlers/ExtensionBase';
import { getInternalError, type SdkErrorKey } from '@extension-base/services/wallet-connect-service/protocol/errors';
import {
  makeCrossChain,
  estimateCrossChainQuote,
  refreshCrossChainOriginBalance,
  assertCrossChainSignerCapability,
  assertCrossChainSendAvailable,
  crossChainSendOrigin,
} from '@extension-base/api/substrate/crossChain';
import {
  isProposalExpired,
  isSupportWalletConnectNamespace,
  isSupportWalletConnectChain,
} from '@extension-base/services/wallet-connect-service/utils';
import { BasicTxErrorCode, TransferErrorCode } from '@extension-base/background/types/types';
import {
  type RequestConnectWalletConnect,
  type WalletConnectSessionRequest,
  type RequestApproveConnectWalletSession,
  type ResultApproveWalletConnectSession,
  type RequestRejectConnectWalletSession,
  type RequestWalletConnectSession,
  type RequestDisconnectWalletConnectSession,
  type WalletConnectTransactionRequest,
  type RequestApproveWalletConnect,
  type RequestRejectWalletConnect,
  type WalletConnectNotSupportRequest,
  // type RequestApproveWalletConnectNotSupport,
  type RequestRejectWalletConnectNotSupport,
  EIP155_SIGNING_METHODS,
} from '@extension-base/services/wallet-connect-service/types';
import {
  WALLET_CONNECT_EIP155_NAMESPACE,
  WALLET_CONNECT_POLKADOT_NAMESPACE,
  walletConnectNamespaceMethods,
} from '@extension-base/services/wallet-connect-service/consts';
import {
  findSolanaSigningAccount,
  resolveSolanaSignAndSendTransaction,
  resolveSolanaSigning,
} from '@extension-base/services/request-service/handlers/solanaSigning';
import {
  siteApprovalsInProgress,
  sitePagesGone,
  siteTransactionsBeingSent,
  untilSiteAnswered,
} from '@extension-base/services/request-service/siteApprovals';
import { createClusterBoundSolanaRpcClient } from '@extension-base/services/solana-rpc-service';
import { assertSendCapability } from '@extension-base/services/send-kill-switch-service';
import { isDappSigningAllowed } from '@extension-base/services/dapp-signing-kill-switch-service';
import { IrohaTransactionStatusUnknownError } from '@extension-base/services/iroha-torii-service';
import { validateWalletConnectSigningContext } from '@extension-base/services/wallet-connect-service/signingContext';
import { validateEvmSigningContext } from '@extension-base/services/request-service/handlers/evmSigningContext';
import {
  prepareMobileTransaction,
  verifyMobileTransaction,
} from '@extension-base/services/wallet-connect-service/mobileTransaction';
import {
  createSubstrateSigningRegistry,
  validateSubstrateSigningContext,
} from '@extension-base/services/request-service/handlers/substrateSigningContext';
import { CrossChainDestinationRetiredError } from '@extension-base/services/request-service/handlers/substrateCallReview';
import {
  assertEvmExternalSignature,
  assertSubstrateExternalSignature,
} from '@extension-base/services/request-service/handlers/externalSignature';
import { filterNetworksByEcosystem } from '@extension-base/background/helpers/balance';
import { pickDefaultCurrentAccount } from '@extension-base/background/helpers/currentAccount';
import { PolkamarktService } from '@extension-base/services/polkamarkt-service';
import { createPolkamarktFinalAuthorizationGuard } from '@extension-base/services/polkamarkt-service/finalAuthorization';
import {
  requireEnabledIrohaConnect,
  subscribeIrohaConnectState,
} from '@extension-base/services/iroha-connect-service/releaseGate';
import {
  balanceServiceFundsProbe,
  exportUniversalWalletSecret,
  probeUniversalWalletLegacyAccounts,
} from '@extension-base/services/keyring-service/UniversalWalletPassword';
import { HashiBridgeService, HashiError, type HashiWallet } from '@extension-base/services/hashi-bridge-service';
import { createHashiEnvironment, resolveHashiWallet } from '@extension-base/services/hashi-bridge-service/environment';
import { SoraSwapJournal, SwapStorageError, swapReceiptGenesis, type SwapReceiptRequest, type SwapReceiptStatus } from '@extension-base/stores/SoraSwapJournal';
import { handleTonSwapWeb, type TonSwapWebRequest } from '@extension-base/services/ton-connect-service/tonSwapWeb';
import { type MakeCrossChainProps } from '../../api/substrate/types';
import { EXTENSION_URL } from '../../const';
import { makeTonTransfer, quoteTonTransfer, requireTonTransferPlan } from '../../api/ton/transfer';
import { TonTransactionStatusUnknownError } from '../../api/ton/pendingSends';
import type { BalanceItem } from '@extension-base/api/evm/types';
import type { NetworkMapEdit } from '@extension-base/services/network-service/preferences';
import type { SigningRequestKind } from '@extension-base/services/request-service/signingRequestId';
import type {
  IrohaConnectAccountRequest,
  IrohaConnectPendingRequest,
  IrohaConnectSnapshot,
  IrohaConnectStartRequest,
} from '@extension-base/services/iroha-connect-service/types';
import type {
  EvmRequests,
  EvmRequestsSubjectPayload,
  SolanaRequests,
  SolanaRequestsSubjectPayload,
  TonRequests,
  TonRequestsSubjectPayload,
} from '@extension-base/services/request-service/types';
import type { TonConnectApprovalRequest, TonConnectSessionView } from '@extension-base/services/ton-connect-service';
import type {
  AccountAuthType,
  RequestUpdateMeta,
  PriceJson,
  NotificationResponse,
  ResponseCheckTransfer,
  RequestEvmCancelPreviousSend,
  ResponseCheckEvmCancel,
  SigningRequest,
  ActiveTabAuthorizeStatus,
  BalanceJson,
  BasicTxError,
  Port,
  RequestCheckSwap,
  RequestCheckTransfer,
  RequestCheckCrossChain,
  RequestSwap,
  RequestTransfer,
  RequestCrossChain,
  ResponseCheckSwap,
  ResponseCheckCrossChain,
  ResponseMakeSwap,
  SwapProgress,
  AccountJson,
  SignRequest,
  AuthorizeRequest,
  GoogleFileId,
  MessageTypes,
  MetadataRequest,
  RequestAccountCreateSuri,
  RequestAccountExport,
  RequestAccountForget,
  RequestRestoreDeletedWallet,
  ResponseRestoreDeletedWallet,
  RequestAccountName,
  RequestAccountValidate,
  RequestActiveTabsUrlUpdate,
  RequestAddressCreate,
  RequestAuthorizeApprove,
  RequestJsonRestore,
  RequestMetadataApprove,
  RequestMetadataReject,
  RequestSigningApprove,
  RequestSigningApproveSignature,
  RequestSigningCancel,
  RequestTonConnectApprove,
  RequestTonConnectDisconnect,
  RequestTonConnectReject,
  RequestTypes,
  RequestUpdateAuthorizedAccounts,
  ResponseAuthorizeList,
  ResponseType,
  BasicTxResponse,
  FetchBalanceRequest,
  RequestNftTransfer,
  FetchBalancePayload,
  RequestCheckScam,
  AuthUrls,
  RequestExportSeed,
  RequestChangePassword,
  RequestUnlockExtension,
  RequestMigratePassword,
  RequestRecoverAccountWithPassword,
  RequestRecoverAccountWithPhrase,
  RequestGenerateMnemonic,
  RequestValidateMnemonic,
  RequestTonImportCandidates,
  RequestSubstratePasswordAccounts,
  SubstratePasswordAccountInfo,
  RequestUniversalWalletPasswordAccount,
  RequestUniversalWalletPasswordDiscovery,
  RequestUniversalWalletPasswordPath,
  UniversalWalletPasswordDiscoveryItem,
  UniversalWalletPasswordStatus,
  UniversalWalletPasswordSwitchResult,
  TonImportCandidateInfo,
  RequestUpdateCurrentAccount,
  ResponseBalanceRequest,
  RequestGetHistory,
  RequestTotalBalances,
  RequestPortfolioHoldings,
  EvmProvider,
  ResponseSigning,
} from '@extension-base/background/types/types';
import type { SolanaSignAndSendTransactionResponse } from '@extension-base/page/types';
import type {
  PoolsParamsRequest,
  MakePoolsRequest,
  GetShareOfPoolRequest,
  DefaultParams as DefaultPoolParams,
  DemeterMutationRequest,
} from '@extension-base/services/pools-service/types';
import type {
  StakingNetworkRequest,
  StakingParamsRequest,
  MyStakingInfoResponse,
  CheckControllerRequest,
  getRewardsRequest,
  MakeStakingRequest,
  GetPayoutsFeeRequest,
  GetNominateNetworkFeeRequest,
  RequestBond,
} from '@extension-base/services/staking-service/types';
import type {
  RequestSettingsChangePayload,
  AvailableNftPayload,
  NftTx,
} from '@extension-base/services/nft-service/types';
import type { RequestUpdateLegacyExposure } from '@extension-base/services/legacy-exposure-service';
import type { FWKeyringMeta, NetworkJson } from '@extension-base/types';
import type State from '@extension-base/background/handlers/State';
import type { WcProposalNamespaces, WcSession, WcSessionNamespaces } from '@extension-base/services/wallet-connect-service/protocol/types';
import type { HexString } from '@polkadot/util/types';
import type { SubjectInfo } from '@subwallet/ui-keyring/observable/types';
import type { PolkamarktMutationRequest, PolkamarktQuoteRequest } from '@/defi/polkamarkt/types';
import type { DerivationPath, GoogleAuthTypes, ICreateFile, RequestGoogleToken } from '@/interfaces';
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
import { lostTransferConfirmation, publicEvmTransferError } from '@/helpers/transferErrors';
import { DappSigningPausedError, type DappSigningFamily } from '@/util/dappSigningKillSwitch';
import { api as apiSora, FPNumber } from '@/sora';
import { UNIVERSAL_WALLET_PASSWORD_NETWORKS } from '@/util/universalWalletPassphrase';
import { withTimeout } from '@/util/endpointFailover';
import { SoraDispatchError, soraSubmissionUnknownResponse, soraTransactionHash } from '@/sora/submission';
import { crossChainQuoteTokens } from '@/cross-chain/quoteTokens';
import { CrossChainPreviousSendUnresolvedError } from '@/cross-chain/sendLedger';
import { BitcoinTransactionStatusUnknownError } from '@/util/bitcoinSend';
import { evmMessageBytes } from '@/util/evmMessageBytes';
import { evmTransaction, MobileTransactionUnconfirmedError } from '@/util/evmTransaction';
import { evmTypedData } from '@/util/evmTypedData';
import { irohaAddressBelongsTo, irohaAddressPublicKey } from '@/util/iroha';
import { isCapturedSoraPairStillSelected, isLocallySignableSelectedSoraPair } from '@/defi/soraAccountBinding';
import { type SwapOptions, WalletEcosystem } from '@/interfaces';
import { getTabAuthorizationTarget, withErrorLog } from '@/extension/background/extension-base/src/background/helpers';
import {
  isNativeEVMNetwork,
  uniqueStringArray,
  getBalanceItem,
} from '@/extension/background/extension-base/src/background/handlers/utils';
import { LIQUID_SOURCE_FOR_MARKET } from '@/consts/currencies';
import { IS_EXTENSION, IS_EXTENSION_SMOKE } from '@/consts/global';
import { assertWalletAllowsConnection } from '@/util/walletRecoveryPolicy';
import {
  assertWalletAllowsRecoveryAction, isRecoveryStakingAction, isRecoveryPoolAction,
  isRecoveryDemeterAction, isRecoveryPolkamarktAction,
} from '@/util/walletRecoveryActions';
import { ALL_NETWORKS } from '@/consts/networks';
import { SORA_NETWORK_NAME } from '@/consts/sora';
import { XOR } from '@/sora/runtime';
import { validateReviewedCrossChainRequest, type ValidatedCrossChainRoute } from '@/cross-chain/requestValidation';
import { validateAuthoritativePolkaswapExecution, validatePolkaswapExecution } from '@/defi/polkaswapExecutionGuard';
import { isSameString, isTonNetwork } from '@/helpers';
import { deriveTonImportCandidates } from '@/util/tonKeyring';

type QueuedSignRequest = SignRequest | EvmRequestsSubjectPayload | SolanaRequestsSubjectPayload | TonRequestsSubjectPayload;

function isEvmSignRequest(value: QueuedSignRequest): value is EvmRequestsSubjectPayload {
  return 'data' in value;
}

function isSolanaSignRequest(value: QueuedSignRequest): value is SolanaRequestsSubjectPayload {
  return 'ecosystem' in value && value.ecosystem === 'solana';
}

function isTonSignRequest(value: QueuedSignRequest): value is TonRequestsSubjectPayload {
  return 'ecosystem' in value && value.ecosystem === 'ton';
}

// The queue a request was admitted to, by the same shapes the popup reads to show it.
function signingKindOf(value: object): SigningRequestKind {
  if ('data' in value) return 'evm';

  const ecosystem = 'ecosystem' in value ? (value as { ecosystem?: unknown }).ecosystem : undefined;

  return ecosystem === 'solana' ? 'solana' : ecosystem === 'ton' ? 'ton' : 'substrate';
}

function formatSoraAddress(address: string): string {
  return apiSora.formatAddress(address);
}

function swapRead<T>(read: Promise<T>) {
  return withTimeout(read, 30_000, () => new Error('SORA swap preparation timed out'));
}

// Price this particular call, including its direction, DEX and liquidity sources.
// The generic Swap fee uses a zero-amount XOR/VAL call and is only an initial estimate.
async function priceSwapCall(options: SwapOptions) {
  const { assetA, assetB, amountA, amountB, slippage, isExchangeB, marketType, swapDexId } = options;
  const call = apiSora.swap.build(
    assetA, assetB, amountA, amountB, slippage, isExchangeB, LIQUID_SOURCE_FOR_MARKET[marketType], swapDexId
  );
  // Match signAsync's pending-pool nonce policy when estimating the encoded call size.
  const fee = FPNumber.fromCodecValue(await swapRead(apiSora.fee(call, { nonce: -1 })));
  if (!fee.isFinity() || !fee.gt(0)) throw new Error('transfer_fee_unavailable');
  return { call, networkFee: fee.toString() };
}

/** How long a wallet page's non-forced lock waits for an unlock or password change that is still starting the session. */
export const SESSION_START_LOCK_WAIT_MS = 30_000;

// Whether `work` settles within `ms`. Never rejects.
function settlesWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  return Promise.race([
    work.then(() => true, () => true),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export default class Extension extends FWExtensionBase {
  private assertConnectionAllowed(address: string, authType: AccountAuthType, url: string): void {
    if (!IS_EXTENSION) return;
    // A Substrate connection exposes only the approved public account. Existing/imported keys are shared only with
    // Polkaswap (its account migration) and retain their separate signing restrictions.
    if (authType === 'substrate') {
      assertWalletAllowsConnection([
        ...this.state.keyringService.getAllAccounts(),
        ...this.state.keyringService.tonKeyring.getAccounts(),
      ], address, url);
    } else this.assertNormalWalletUse(address);
  }

  private assertNormalWalletUse(address: string, recoveryAction = false): void {
    if (!IS_EXTENSION) return;
    assertWalletAllowsRecoveryAction([
      ...this.state.keyringService.getAllAccounts(),
      ...this.state.keyringService.tonKeyring.getAccounts(),
    ], address, recoveryAction);
  }

  private readonly pendingSiteApprovals = siteApprovalsInProgress;
  private readonly pendingTonSwapWeb = new Map<string, AbortController>();
  private readonly activeSwapAccounts = new Set<string>();
  /** The requests whose send or cancel has an outcome that no page has shown yet (`untilShown`). */
  private readonly unshownOutcomes = new Map<string, () => void>();

  // An unlock or password change that has accepted a password and not yet started its session (armed the deadline) or
  // failed. Meanwhile the keyring holds the password without a deadline.
  private sessionStart?: Promise<void>;

  private assertSigningRequestCurrent(request: { id: string }): void {
    this.state.keyringLockService?.lockIfExpired();
    if (this.state.requestService.getSignRequest(request.id, signingKindOf(request)) !== request) {
      throw new Error('Signing request was cancelled or replaced');
    }
  }

  private assertNonEvmSigningAuthorization(request: SignRequest | SolanaRequestsSubjectPayload): void {
    this.assertSigningRequestCurrent(request);
    if (!isSolanaSignRequest(request) && request.walletConnectContext) {
      validatePolkadotSigningContext(this.state, request.walletConnectContext, request.request.payload, request.url);
    } else {
      this.state.requestService.authRequestHandler.assertSigningAuthorization(
        request.url,
        isSolanaSignRequest(request) ? 'solana' : 'substrate',
        request.account.address,
        request.authorizationRevision
      );
    }
    if (!isSolanaSignRequest(request)) {
      validateSubstrateSigningContext(this.state, request);
      validateSubstrateSigningAccount(this.state, request);
    }
  }

  private async assertSigningSiteAllowed(request: {
    id: string;
    url: string;
    reject(error: Error): void;
  }): Promise<void> {
    const denied = await checkIfDenied(request.url);
    this.assertSigningRequestCurrent(request);
    if (denied) {
      const error = new Error('Signing requester is flagged as phishing');
      request.reject(error);
      throw error;
    }
  }

  /**
   * The remote dApp-signing kill switch, checked once the phishing lookup has answered and before an approval touches a
   * key, asks a mobile wallet or delivers an external signature. A paused family ends the request as the person's
   * Reject would (`rejection`), so the dApp gets the usual rejection, and the popup gets the reason.
   */
  private async assertDappSigningAllowed(
    family: DappSigningFamily,
    request: { reject(error: Error): void },
    rejection = 'Cancelled'
  ): Promise<void> {
    if (await isDappSigningAllowed(this.state, family)) return;
    request.reject(new Error(rejection));
    throw new DappSigningPausedError(family);
  }

  constructor(state: State) {
    super(state);
  }

  private cancelSubscription(id: string, port?: Port): boolean {
    return this.state.subscriptionService.cancelSubscription(id, port);
  }

  /**
   * Settles when the page that made this request says that its outcome is on screen (`outcomeShown`). A send's record
   * stays until then. It never settles for a page, a dialog or a tab that closed first, or a wallet that locked: the
   * account's next send then says what became of this one.
   */
  private untilShown(id: string, port?: Port): UntilShown {
    const key = subscriptionIdentity(id, port);
    const onScreen = new Promise<void>((resolve) => {
      const drop = () => { this.unshownOutcomes.delete(key); };

      port?.onDisconnect.addListener(drop);
      this.unshownOutcomes.set(key, () => {
        drop();
        port?.onDisconnect.removeListener?.(drop);
        resolve();
      });
    });

    return { onScreen };
  }

  /** The page shows the outcome of one of its own requests. False when no outcome waits for that. */
  private outcomeShown(id: string, port?: Port): boolean {
    const shown = this.unshownOutcomes.get(subscriptionIdentity(id, port));

    shown?.();

    return shown !== undefined;
  }

  async accountsForget({ address, type }: RequestAccountForget): Promise<boolean> {
    const pair = this.state.keyringService.getPair(address);
    const mobileAccount = type === 'mobile' ? this.state.keyringService.getAddress(address) : undefined;
    const meta = pair?.meta ?? mobileAccount?.meta;
    const ethereumAddress = meta?.ethereumAddress as string | undefined;
    const solanaAddress = meta?.solanaAddress as string | undefined;
    const irohaAddress = meta?.irohaAddress as string | undefined;
    // A site can hold this account's address on either network, and one from before the network changed its format.
    const irohaKey = (meta?.irohaPublicKeyHex as string | undefined) || irohaAddressPublicKey(irohaAddress) || irohaAddressPublicKey(address);
    const topic = mobileAccount?.meta.wcTopic;
    // An EVM account that another wallet also links keeps its key, site grants and sessions.
    const linkedElsewhere = () => !!ethereumAddress &&
      this.state.keyringService.isEthereumAccountLinkedElsewhere(ethereumAddress, address);
    const keepsEthereum = linkedElsewhere();
    const removedEthereumAddress = keepsEthereum ? undefined : ethereumAddress;
    const assertCurrent = () => {
      const currentPair = this.state.keyringService.getPair(address);
      const currentMobile = type === 'mobile' ? this.state.keyringService.getAddress(address) : undefined;
      const currentMeta = currentPair?.meta ?? currentMobile?.meta;
      if (currentPair !== pair || currentMeta?.ethereumAddress !== ethereumAddress ||
        currentMeta?.solanaAddress !== solanaAddress || currentMeta?.irohaAddress !== irohaAddress ||
        currentMobile?.meta.wcTopic !== topic || linkedElsewhere() !== keepsEthereum)
        throw new Error('Wallet changed during removal. Retry with the current wallet.');
    };

    await this.state.requestService.mutateAuthorizations((authUrls) => {
      for (const auth of Object.values(authUrls)) {
        auth.authorizedAccounts = auth.authorizedAccounts.filter((candidate) => walletAddressIdentity(candidate) !== walletAddressIdentity(address));
        if (auth.evmAuthorizedAccount && ((isEthereumAddress(address) && isSameString(auth.evmAuthorizedAccount, address)) ||
          (removedEthereumAddress && isSameString(auth.evmAuthorizedAccount, removedEthereumAddress)))) auth.evmAuthorizedAccount = '';
        if (auth.solanaAuthorizedAccount === address || (solanaAddress && auth.solanaAuthorizedAccount === solanaAddress))
          auth.solanaAuthorizedAccount = '';
        if (auth.irohaAuthorizedAccount === address || (irohaAddress && auth.irohaAuthorizedAccount === irohaAddress) ||
          (irohaKey && auth.irohaAuthorizedAccount && irohaAddressBelongsTo(auth.irohaAuthorizedAccount, irohaKey)))
          auth.irohaAuthorizedAccount = '';
      }
    });

    let clearedSelection = false;
    let clearedRevision = 0;
    const beforeRemoval = async () => {
      assertCurrent();
      const selected = this.state.currentAccount?.address;
      if (!selected || (walletAddressIdentity(selected) !== walletAddressIdentity(address) &&
        (!removedEthereumAddress || walletAddressIdentity(selected) !== walletAddressIdentity(removedEthereumAddress)))) return;
      await this.state.setCurrentAccount(null, undefined, assertCurrent);
      clearedSelection = true;
      clearedRevision = this.state.keyringService.currentAccountRevision;
    };

    if (type === 'native') {
      await this.state.walletConnectService.removeSessions(address, removedEthereumAddress);

      try { await this.state.keyringService.forgetAccount(address, beforeRemoval, assertCurrent); }
      catch { console.error('Could not forget the account'); return false; }
      // Pages connected to a removed TON wallet hear a disconnect.
      await this.state.tonConnectService?.forgetAddress(address).catch(() => console.error('Could not disconnect the removed TON wallet'));
    } else {
      if (typeof topic === 'string') await this.state.walletConnectDappService.disconnect(topic);
      try { await this.state.keyringService.forgetAddress(address, beforeRemoval, assertCurrent); }
      catch { console.error('Could not forget the address'); return false; }
    }

    const isWasCurrentAccount = clearedSelection && !this.state.currentAccount &&
      this.state.keyringService.currentAccountRevision === clearedRevision;

    // Never leave the removed account selected; no account means none.
    if (isWasCurrentAccount) {
      const nextAccount = pickDefaultCurrentAccount(this.state.keyringService.getAllMainAccounts());

      if (nextAccount)
        await this.state.updateCurrentAccount({
          address: nextAccount.address,
          walletEcosystem: nextAccount.meta.walletEcosystem,
        });
    }

    this.state.cleanupDeletedAccount(address, removedEthereumAddress);

    return true;
  }

  // Back in the wallet list and selected, as after an import of the same wallet.
  async restoreDeletedWallet({ id }: RequestRestoreDeletedWallet): Promise<ResponseRestoreDeletedWallet> {
    const result = await this.state.keyringService.restoreDeletedWallet(id);

    if (result.ok && result.address && !isEthereumAddress(result.address)) {
      const walletEcosystem = result.walletEcosystem ?? WalletEcosystem.Substrate;

      if (walletEcosystem !== WalletEcosystem.Ton) this.state.updateNetworkForNewWallet(result.address);

      await this.state.updateCurrentAccount({ address: result.address, walletEcosystem });
    }

    return result;
  }

  async accountsCreate({
    suri, type, meta, walletEcosystem, tonImport, requireFreshGeneration, substratePasswordRule,
  }: RequestAccountCreateSuri): Promise<string> {
    const address = await this.state.keyringService.addAccount(
      suri,
      { ...meta, isMobile: false },
      walletEcosystem,
      type,
      tonImport,
      requireFreshGeneration,
      substratePasswordRule
    );

    if (!isEthereumAddress(address) && !IS_EXTENSION_SMOKE) {
      await this.state.updateCurrentAccount({ address, walletEcosystem });
    }

    return address;
  }

  substratePasswordAccounts({ suri, type }: RequestSubstratePasswordAccounts): SubstratePasswordAccountInfo[] {
    return this.state.keyringService.substratePasswordAccounts(suri, type);
  }

  // Every TON address the typed text can open. Addresses are only looked up on the network when
  // there is a choice to make; a phrase with a single address shares nothing before it is imported.
  async tonImportCandidates({ mnemonic }: RequestTonImportCandidates): Promise<TonImportCandidateInfo[]> {
    const tonAccounts = this.state.keyringService.tonKeyring.accountSubject.value;
    const candidates = (await deriveTonImportCandidates(mnemonic)).map(({ derivation, address }) => ({
      derivation,
      address,
      ...(tonAccounts[address] ? { inWallet: true } : {}),
    }));

    if (candidates.length < 2) return candidates.map((candidate) => ({ ...candidate, activity: 'unknown' }));

    const activity = await this.state.balanceService.tonBalanceService.fetchAddressActivity(
      candidates.map(({ address }) => address)
    );

    return candidates.map((candidate) => ({
      ...candidate,
      ...(activity[candidate.address] ?? { activity: 'unknown' }),
    }));
  }

  // A password import keeps each no-password address that holds funds, or that could not be checked, as the
  // TON chooser does; the rest open only with the password. Nothing is looked up for wallets without one.
  async universalWalletPasswordDiscovery({
    mnemonic, skipLegacyIroha,
  }: RequestUniversalWalletPasswordDiscovery): Promise<UniversalWalletPasswordDiscoveryItem[]> {
    return probeUniversalWalletLegacyAccounts(balanceServiceFundsProbe(this.state.balanceService), mnemonic,
      skipLegacyIroha ? UNIVERSAL_WALLET_PASSWORD_NETWORKS.filter((network) => network !== 'iroha') : undefined);
  }

  universalWalletPasswordStatus({ address }: RequestUniversalWalletPasswordAccount): UniversalWalletPasswordStatus {
    try {
      return this.state.keyringService.universalWalletPasswordStatus(address);
    } catch {
      // An account waiting for its password, or one the phrase cannot open, has nothing to offer here yet.
      console.warn('Universal Wallet password status unavailable');

      return { state: 'none' };
    }
  }

  universalWalletPasswordSwitch({ address }: RequestUniversalWalletPasswordAccount): Promise<UniversalWalletPasswordSwitchResult[]> {
    return this.state.keyringService.switchUniversalWalletAccounts(address, balanceServiceFundsProbe(this.state.balanceService));
  }

  accountsValidatePassword({ password }: RequestAccountValidate): boolean {
    return this.state.keyringService.getPassword() === password;
  }

  convertAccounts(accounts: SubjectInfo, walletEcosystem = WalletEcosystem.Substrate): AccountJson[] {
    const linkedEthereumAddresses = new Set(Object.values(accounts)
      .filter(({ json: { address } }) => !isEthereumAddress(address))
      .map(({ json: { meta } }) => (meta.ethereumAddress as string | undefined)?.toLowerCase())
      .filter(Boolean));
    return Object.values(accounts).flatMap<AccountJson>(({ json: { address, meta }, type }) => {
      const isEvm = isEthereumAddress(address);
      if (isEvm && linkedEthereumAddresses.has(address.toLowerCase())) return [];

      const pair = this.state.keyringService.getPair(address);
      const haveEntropy = pair?.haveEntropy && !meta.isMnemonicUnverified;

      return {
        ethereumAddress: meta.ethereumAddress as string,
        active: address === this.state.currentAccount?.address,
        name: meta.name ?? '',
        haveEntropy,
        network: this.state.networkService.selectedNetworks[address] ?? ALL_NETWORKS,
        walletEcosystem,
        ...meta,
        // Backup metadata cannot replace the keyring identity used by selection
        // and authorization. Keep its original fields only in the stored backup.
        address,
        type,
        // Linked keys appear on their parent; independently imported EVM keys
        // retain their own selectable identity without rewriting legacy metadata.
        ...(isEvm ? { ethereumAddress: address, walletEcosystem: WalletEcosystem.Evm } : {}),
      };
    });
  }

  async accountsSubscribe(id: string, port?: Port): Promise<AccountJson[]> {
    const cb = this.state.subscriptionService.createSubscription<'pri(accounts.subscribe)'>(id, port);

    const substrateTransformedAddresses = this.convertAccounts(this.state.keyringService.addressSubject.value);
    const substrateTransformedAccounts = this.convertAccounts(this.state.keyringService.accountSubject.value);
    const tonTransformedAccounts = this.convertAccounts(this.state.keyringService.tonKeyring.accountSubject.value, WalletEcosystem.Ton);

    const substrateAddressesSubscription = this.state.keyringService.addressSubject.subscribe(
      (addresses: SubjectInfo): void => {
        cb([
          ...this.convertAccounts(addresses),
          ...this.convertAccounts(this.state.keyringService.accountSubject.value),
          ...this.convertAccounts(this.state.keyringService.tonKeyring.accountSubject.value, WalletEcosystem.Ton),
        ]);
      }
    );

    const substrateAccountsSubscription = this.state.keyringService.accountSubject.subscribe(
      (accounts: SubjectInfo): void => {
        cb([
          ...this.convertAccounts(this.state.keyringService.addressSubject.value),
          ...this.convertAccounts(accounts),
          ...this.convertAccounts(this.state.keyringService.tonKeyring.accountSubject.value, WalletEcosystem.Ton),
        ]);
      }
    );

    const tonSubscription = this.state.keyringService.tonKeyring.accountSubject.subscribe(
      (accounts: SubjectInfo): void => {
        cb([
          ...this.convertAccounts(this.state.keyringService.addressSubject.value),
          ...this.convertAccounts(this.state.keyringService.accountSubject.value),
          ...this.convertAccounts(accounts, WalletEcosystem.Ton),
        ]);
      }
    );

    // Restoring the selected account is asynchronous in the web store. Publish
    // that selection even when the account collection itself has not changed.
    const currentAccountSubscription = this.state.keyringService.currentAccountSubject.subscribe(() => {
      cb([
        ...this.convertAccounts(this.state.keyringService.addressSubject.value),
        ...this.convertAccounts(this.state.keyringService.accountSubject.value),
        ...this.convertAccounts(this.state.keyringService.tonKeyring.accountSubject.value, WalletEcosystem.Ton),
      ]);
    });

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => {
      substrateAddressesSubscription.unsubscribe();
      substrateAccountsSubscription.unsubscribe();
      tonSubscription.unsubscribe();
      currentAccountSubscription.unsubscribe();
    }, port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return [...substrateTransformedAddresses, ...substrateTransformedAccounts, ...tonTransformedAccounts];
  }

  async authorizeApprove({ authorizedAccounts, id }: RequestAuthorizeApprove): Promise<boolean> {
    const authRequest = this.state.requestService.getAuthRequest(id);

    assert(authRequest, 'Unable to find request');
    // Use this request's protocol, not the accumulated scopes of an older grant.
    const authType = authRequest.request.accountAuthType ?? 'substrate';
    authorizedAccounts.forEach((address) => this.assertConnectionAllowed(address, authType, authRequest.url));

    await authRequest.resolve({ authorizedAccounts });

    return true;
  }

  async authorizeUpdate({ authorizedAccounts, url, authType }: RequestUpdateAuthorizedAccounts): Promise<void> {
    authorizedAccounts.forEach((address) => this.assertConnectionAllowed(address, authType, url));
    return this.state.requestService.updateAuthorizedAccounts([[url, authorizedAccounts, authType]]);
  }

  async authList(): Promise<AuthUrls> {
    const authUrls = await this.state.requestService.getAuthList();
    const addresses = this.state.keyringService.getAllAccounts().map(({ address }) => address);
    // This is a display projection. Listing permissions must never persist a
    // whole map captured before a concurrent revoke/approval.
    for (const auth of Object.values(authUrls)) {
      auth.allowedAccountsMap = Object.fromEntries(addresses.map((address) => [address, auth.allowedAccountsMap?.[address] === true]));
    }
    return authUrls;
  }

  async getAuthList(): Promise<ResponseAuthorizeList> {
    const list = await this.authList();

    return { list };
  }

  async isTabAuthorize(): Promise<ActiveTabAuthorizeStatus> {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });

    const target = getTabAuthorizationTarget(tab?.url);
    if (!target) {
      return {
        isAuthorize: false,
        authorizeAccountsCount: 0,
        dAppName: '',
      };
    }

    const { hostname: tabHostName, key: tabAuthKey } = target;

    const authUrls = await this.state.requestService.getAuthList();
    const auth = authUrls[tabAuthKey];
    const isAuthorize = auth?.isAllowed === true;
    return {
      isAuthorize,
      authorizeAccountsCount: isAuthorize ? auth.authorizedAccounts?.length ?? 0 : 0,
      dAppName: tabHostName,
    };
  }

  authorizeSubscribe(id: string, port?: Port): AuthorizeRequest[] {
    const cb = this.state.subscriptionService.createSubscription<'pri(authorize.requests)'>(id, port);

    const authSubscription = this.state.authSubject.subscribe((requests: AuthorizeRequest[]): void => cb(requests));

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => authSubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.authSubject.value;
  }

  async metadataApprove({ id }: RequestMetadataApprove): Promise<boolean> {
    const queued = this.state.requestService.getMetaRequest(id);

    assert(queued, 'Unable to find request');

    const { request, resolve } = queued;

    // Answered only once stored; a failed save leaves the request open for the person to try again or reject.
    await this.state.saveMetadata(request);

    resolve(true);

    return true;
  }

  metadataReject({ id }: RequestMetadataReject): boolean {
    const queued = this.state.requestService.getMetaRequest(id);

    assert(queued, 'Unable to find request');

    const { reject } = queued;

    reject(new Error('Rejected'));

    return true;
  }

  metadataSubscribe(id: string, port?: Port): MetadataRequest[] {
    const cb = this.state.subscriptionService.createSubscription<'pri(metadata.requests)'>(id, port);

    const metaSubscription = this.state.requestService.metaSubject.subscribe((requests: MetadataRequest[]): void =>
      cb(requests)
    );

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => metaSubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.requestService.metaSubject.value;
  }

  async jsonRestore({ file, password, linkedEthereumAddress }: RequestJsonRestore): Promise<string> {
    const stringFile = JSON.stringify(file);
    if (ethers.isKeystoreJson(stringFile)) {
      const { privateKey } = ethers.decryptKeystoreJsonSync(stringFile, password);
      return await this.state.keyringService.addAccount(
        privateKey,
        { name: (file.meta?.name ?? '') as string, isMobile: false },
        WalletEcosystem.Substrate,
        'ethereum'
      );
    }
    const { address } = await this.state.keyringService.restoreAccount(file, password, linkedEthereumAddress);
    if (!isEthereumAddress(address)) {
      this.state.updateNetworkForNewWallet(address);
      await this.state.updateCurrentAccount({ address });
    }
    return address;
  }

  private async toggleNetworkFavorite(request: string | { networkName: string; address: string; favorite?: boolean }): Promise<void> {
    await this.state.setFavoriteNetwork(typeof request === 'string' ? request : request.networkName,
      typeof request === 'string' ? undefined : request.address, typeof request === 'string' ? undefined : request.favorite);
  }

  private async upsertNetworkMap(data: NetworkMapEdit): Promise<void> {
    if ('network' in data) await this.state.networkService.upsertNetworkMap(data.network, data.expected);
    else await this.state.networkService.upsertNetworkMap(data);
    this.state.updateServiceInfo();
  }

  /**
   * Signs and sends the transaction of an approval, injected or WalletConnect, in one journal with the wallet's own
   * sends. When an earlier send of the account may still go through, or did and nobody was told, nothing is signed and
   * this answers with that: the approval window says it, and the request waits there for the user to approve it again
   * or to reject it. False when the node refused the transaction.
   */
  private async sendSiteEvmTransaction({ provider, network, owner, txData, assertCurrent, markSubmitting, answerId, request, untilShown }: {
    provider: EvmProvider;
    network: { name: string; chainId: string };
    owner: string;
    txData: ethers.TransactionRequest;
    assertCurrent: () => void;
    markSubmitting: () => void;
    answerId: string;
    request: { resolve(result: ResponseSigning): void; reject(error: Error): void };
    untilShown?: () => UntilShown;
  }): Promise<boolean | BasicTxResponse> {
    const answer: ResponseSigning = { id: answerId, payload: '0x' };
    let submitted = false;

    try {
      answer.payload = (await signAndSendSiteEvmTransaction({
        api: provider,
        networkKey: network.name,
        owner,
        tx: { ...txData, chainId: BigInt(network.chainId) },
        acquireKey: () => this.state.keyringService.accountExportPrivateKey({ address: owner }).privateKey,
        assertCurrent,
        beforeSend: () => {
          assertCurrent();
          markSubmitting();
          submitted = true;
        },
        report: (previous) => (previous ? untilShown?.() : untilSiteAnswered(answer)),
      })) as HexString;
    } catch (error) {
      const stop = stoppedByPreviousSend(error);

      if (stop) return stop;
      if (!submitted) throw error;
      // The site gets the hash of a transaction the network may have: told it failed, it could ask for the amount again.
      // Only the node's refusal ends here.
      request.reject(error instanceof Error ? error : new Error('EVM submission was refused'));

      return false;
    }
    request.resolve(answer);

    return true;
  }

  async signEvmApprove({ id }: RequestSigningApprove, untilShown?: () => UntilShown): Promise<boolean | BasicTxResponse> {
    const queued = this.state.requestService.getSignRequest(id, 'evm');
    assert(queued, 'Unable to find request');
    this.assertNormalWalletUse(queued.account.address);
    const handler = this.state.requestService.evmRequestHandler;
    const request = handler.claimEvmSignRequest(id);
    const assertCurrent = (reportedHash?: string) => {
      if (handler.getEvmSignRequest(id) !== request) throw new Error('EVM signing request was cancelled');
      validateEvmSigningContext(this.state, request, reportedHash);
    };
    try {
      await this.assertSigningSiteAllowed(request);
      await this.assertDappSigningAllowed('evm', request);
      assertCurrent();
      const address = request.account.address;
      this.assertNormalWalletUse(address);
      if (request.account.isMobile) {
        if (!request.mobileSession) throw new Error('Mobile signing context is unavailable');
        try {
          const prepared =
            request.method === EIP155_SIGNING_METHODS.ETH_SEND_TRANSACTION
              ? prepareMobileTransaction(request.data, address, request.network.chainId)
              : undefined;
          const transaction = prepared?.intent;
          const provider = transaction ? this.state.getEvmApi(request.network.name)?.api : undefined;
          const assertProviderCurrent = (reportedHash?: string) => {
            assertCurrent(reportedHash);
            if (transaction && this.state.getEvmApi(request.network.name)?.api !== provider) {
              if (reportedHash) throw new MobileTransactionUnconfirmedError(reportedHash);
              throw new Error('EVM provider changed before mobile completion');
            }
          };
          if (transaction) {
            if (!provider || (await provider.getNetwork()).chainId !== transaction.chainId)
              throw new Error('EVM provider does not match the reviewed network');
            assertProviderCurrent();
          }
          const result = await this.state.walletConnectDappService.onEvmRequest(
            id,
            request.method,
            structuredClone(prepared?.params ?? request.data),
            request.mobileSession,
            assertProviderCurrent
          );
          if (result) {
            const assertEvidenceCurrent = () => assertProviderCurrent(transaction ? result.payload : undefined);
            assertEvidenceCurrent();
            if (transaction) {
              await verifyMobileTransaction(transaction, result.payload, (hash) => provider!.getTransaction(hash), assertEvidenceCurrent);
              assertEvidenceCurrent();
            } else assertEvmExternalSignature(request, result.payload);
            request.resolve(result);
          }
        } catch (error) {
          request.reject(error instanceof Error ? error : new Error('Unable to sign on the mobile wallet'));
          if (error instanceof MobileTransactionUnconfirmedError) throw error;
          return false;
        }
        return true;
      }

      const provider = this.state.getEvmApi(request.network.name)?.api;
      const assertProviderCurrent = () => {
        assertCurrent();
        if (this.state.getEvmApi(request.network.name)?.api !== provider)
          throw new Error('EVM provider changed before approval');
      };
      const params = request.data as unknown[];
      const typed = request.method.startsWith('eth_signTypedData') ? evmTypedData(request.method, params) : undefined;
      const txData =
        request.method === EIP155_SIGNING_METHODS.ETH_SEND_TRANSACTION ? evmTransaction(params[0]) : undefined;
      if (txData) {
        if (!provider || (await provider.getNetwork()).chainId !== BigInt(request.network.chainId)) {
          throw new Error('EVM provider does not match the reviewed network');
        }
        assertProviderCurrent();

        return await this.sendSiteEvmTransaction({
          provider,
          network: request.network,
          owner: address,
          txData,
          assertCurrent: assertProviderCurrent,
          markSubmitting: () => handler.markEvmSubmitting(request),
          answerId: request.id,
          request,
          untilShown,
        });
      }
      const { privateKey } = this.state.keyringService.accountExportPrivateKey({ address });
      const signer = new Wallet(privateKey);
      if (signer.address.toLowerCase() !== address.toLowerCase())
        throw new Error('Exported key does not match the reviewed account');
      const signature = await (typed
        ? signer.signTypedData(typed.domain, typed.types, typed.message)
        : signer.signMessage(evmMessageBytes(request.method, params)));
      assertCurrent();
      request.resolve({ id: request.id, payload: signature as HexString });
      return true;
    } finally {
      handler.releaseEvmSignRequest(request);
    }
  }

  /**
   * A Solana request the popup showed. A sign-and-send shares one journal with the wallet's own sends: see
   * `sendSiteEvmTransaction` for what it answers when an earlier send stops it.
   */
  async signSolanaApprove({ id }: RequestSigningApprove, untilShown?: () => UntilShown): Promise<boolean | BasicTxResponse> {
    const request = this.state.requestService.getSignRequest(id, 'solana') as SolanaRequestsSubjectPayload | undefined;

    assert(request, 'Unable to find request');
    // Checked before the request is marked as under approval: a refusal here must not leave it marked, which would
    // keep Reject and a closed page from ending it.
    this.assertNormalWalletUse(request.account.publicKey);
    if (this.pendingSiteApprovals.has(request)) throw new Error('Signing approval already pending');
    this.pendingSiteApprovals.add(request);

    try {
      await this.assertSigningSiteAllowed(request);
      await this.assertDappSigningAllowed('solana', request);
      this.assertNonEvmSigningAuthorization(request);
      const exportMnemonic = ({ address, walletEcosystem }: { address: string; walletEcosystem: string }) => {
        this.assertNonEvmSigningAuthorization(request);
        return exportUniversalWalletSecret(this.state.keyringService, {
          address,
          password: this.state.keyringService.getPassword(),
          walletEcosystem: walletEcosystem as WalletEcosystem,
        }, 'solana', this.state.keyringService.getPair(address)?.meta as FWKeyringMeta | undefined);
      };
      // A dApp's sign-and-send moves funds too, so the Solana send kill switch
      // covers it; sign-only requests are unaffected.
      if (request.method === 'signAndSendTransaction') await assertSendCapability(this.state, 'solanaSend');
      this.assertNonEvmSigningAuthorization(request);
      const accounts = this.state.keyringService.getAllAccounts();

      if (request.method === 'signAndSendTransaction') {
        const client = createClusterBoundSolanaRpcClient({ network: 'mainnet' });
        const answer = {} as SolanaSignAndSendTransactionResponse;
        const assertCurrent = () => {
          this.assertNonEvmSigningAuthorization(request);
          // Locking or resetting the wallet cancels a request before it is sent, and only then.
          if (this.state.requestService.getSignRequest(id, 'solana') !== request)
            throw new Error('Solana signing request was cancelled');
        };

        Object.assign(answer, await withSiteSolanaSend(
          {
            client,
            network: 'mainnet',
            accountAddress: findSolanaSigningAccount(accounts, request.account.address)?.address ?? request.account.address,
            senderAddress: request.account.address,
            assertCurrent,
            report: (previous) => (previous ? untilShown?.() : untilSiteAnswered(answer)),
          },
          (sendRecorded) => resolveSolanaSignAndSendTransaction({
            accounts,
            broadcastTransaction: (transactionBase64, options) => sendRecorded(
              transactionBase64,
              () => {
                assertCurrent();
                siteTransactionsBeingSent.add(request);
              },
              () => client.sendRawTransaction(transactionBase64, options)
            ),
            exportMnemonic,
            request,
          })
        ));
        // Sent: the site gets the signature whatever changed since. Told it failed, it could ask for the amount again.
        request.resolve(answer);

        return true;
      }
      const response = resolveSolanaSigning({ accounts, exportMnemonic, request });

      this.assertNonEvmSigningAuthorization(request);
      request.resolve(response);

      return true;
    } catch (error) {
      const stop = stoppedByPreviousSend(error);

      if (stop && this.state.requestService.getSignRequest(id, 'solana') === request && !sitePagesGone.has(request)) return stop;
      if (this.state.requestService.getSignRequest(id, 'solana') === request)
        request.reject(error instanceof Error ? error : new Error('Unable to sign Solana request'));
      // The popup says signing is paused; the request already ended as a Reject.
      if (error instanceof DappSigningPausedError) throw error;

      return false;
    } finally {
      this.pendingSiteApprovals.delete(request);
    }
  }

  /**
   * A TON Connect transaction or signData request the popup showed. The page must still be connected to its wallet.
   * When an earlier TON transfer went through, or may have, and nobody was told, or may still go through, this answers
   * with that: the popup says it, and the request waits there for the user to approve it again or to reject it.
   */
  async signTonApprove({ id }: RequestSigningApprove, untilShown?: () => UntilShown): Promise<boolean | BasicTxResponse> {
    const request = this.state.requestService.getSignRequest(id, 'ton') as TonRequestsSubjectPayload | undefined;

    assert(request, 'Unable to find request');
    this.assertNormalWalletUse(request.account.address);
    if (this.pendingSiteApprovals.has(request)) throw new Error('Signing approval already pending');
    this.pendingSiteApprovals.add(request);

    try {
      await this.assertSigningSiteAllowed(request);
      await this.assertDappSigningAllowed('ton', request);
      this.assertSigningRequestCurrent(request);

      const response = await this.state.tonConnectService.approveSigning(
        request, () => this.assertSigningRequestCurrent(request), () => untilShown?.());

      request.resolve(response);

      return true;
    } catch (error) {
      const stop = stoppedByPreviousSend(error);

      if (stop && this.state.requestService.getSignRequest(id, 'ton') === request && !sitePagesGone.has(request)) return stop;
      if (this.state.requestService.getSignRequest(id, 'ton') === request)
        request.reject(error instanceof Error ? error : new Error('Unable to sign TON request'));
      if (error instanceof DappSigningPausedError) throw error;

      return false;
    } finally {
      this.pendingSiteApprovals.delete(request);
    }
  }

  signingTonSubscribe(id: string, port?: Port): TonRequests {
    const cb = this.state.subscriptionService.createSubscription<'pri(signing.tonRequests)'>(id, port);
    const subscription = this.state.requestService.signTonSubject.subscribe((requests: TonRequests): void => cb(requests));

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => subscription.unsubscribe(), port);
    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.requestService.signTonSubject.value;
  }

  tonConnectRequestsSubscribe(id: string, port?: Port): TonConnectApprovalRequest[] {
    const cb = this.state.subscriptionService.createSubscription<'pri(tonConnect.requests)'>(id, port);
    const subscription = this.state.tonConnectService.connectRequestsSubject.subscribe(cb);

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => subscription.unsubscribe(), port);
    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.tonConnectService.connectRequestsSubject.value;
  }

  async tonConnectSessionsSubscribe(id: string, port?: Port): Promise<TonConnectSessionView[]> {
    const cb = this.state.subscriptionService.createSubscription<'pri(tonConnect.sessions)'>(id, port);
    const sessions = await this.state.tonConnectService.listSessions();
    const subscription = this.state.tonConnectService.sessionsSubject.subscribe(cb);

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => subscription.unsubscribe(), port);
    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return sessions;
  }

  // The popup names the queue of the request it shows (`kind`): an approval only reaches that request.
  async signingApprove({ id, kind }: RequestSigningApprove, untilShown?: () => UntilShown): Promise<boolean | BasicTxResponse> {
    const queued = this.state.requestService.getSignRequest(id, kind);

    assert(queued, 'Unable to find request');

    if (isSolanaSignRequest(queued)) return this.signSolanaApprove({ id }, untilShown);
    if (isTonSignRequest(queued)) return this.signTonApprove({ id }, untilShown);
    if (isEvmSignRequest(queued)) return this.signEvmApprove({ id }, untilShown); // sign evm requests

    this.assertNormalWalletUse(queued.account.address);
    if (this.pendingSiteApprovals.has(queued)) throw new Error('Signing approval already pending');
    this.pendingSiteApprovals.add(queued);
    try {
      await this.assertSigningSiteAllowed(queued);
      // The Substrate queue holds polkadot-js and WalletConnect `polkadot_*` requests.
      await this.assertDappSigningAllowed('polkadot', queued);
      this.assertNonEvmSigningAuthorization(queued);
      const { request, resolve } = queued;

      if (queued.signingAccount?.kind === 'mobile') {
        const res = await this.state.walletConnectDappService.onRequest(
          structuredClone(queued.request.payload),
          queued.signingAccount.mobileSession!,
          () => this.assertNonEvmSigningAuthorization(queued)
        );
        this.assertNonEvmSigningAuthorization(queued);
        assertSubstrateExternalSignature(queued, res.signature);
        resolve({ payload: res.signature, id });

        return true;
      }

      if (queued.signingAccount?.kind !== 'local') throw new Error('Substrate account requires an external signer');
      const pair = this.state.keyringService.getPair(queued.signingAccount.address);
      assertSubstrateSigningPair(queued, pair);

      // if the keyring pair is locked, the password is needed
      if (pair.isLocked) this.state.keyringService.unlockPair(pair);
      this.assertNonEvmSigningAuthorization(queued);
      assertSubstrateSigningPair(queued, pair);

      const result = await request.sign(createSubstrateSigningRegistry(queued.signingContext, request.payload), pair);
      this.assertNonEvmSigningAuthorization(queued);
      assertSubstrateSigningPair(queued, pair);
      assertSubstrateExternalSignature(queued, result.signature);
      resolve({ id, payload: result.signature });

      return true;
    } catch (error) {
      if (this.state.requestService.getSignRequest(id, 'substrate') === queued)
        queued.reject(error instanceof Error ? error : new Error('Unable to sign Substrate request'));
      // The popup names this refusal: the request sends funds to a destination that cannot deliver them.
      if (error instanceof CrossChainDestinationRetiredError) throw error;
      // The popup says signing is paused; the request already ended as a Reject.
      if (error instanceof DappSigningPausedError) throw error;
      return false;
    } finally {
      this.pendingSiteApprovals.delete(queued);
    }
  }

  async signingApproveSignature({ id, signature, kind }: RequestSigningApproveSignature): Promise<boolean> {
    const queued = this.state.requestService.getSignRequest(id, kind);

    assert(queued, 'Unable to find request');

    if (isTonSignRequest(queued)) {
      queued.reject(new Error('External signature approval is not supported for TON'));

      return false;
    }

    this.assertNormalWalletUse(isEvmSignRequest(queued)
      ? queued.account.address
      : isSolanaSignRequest(queued) ? queued.account.publicKey : queued.account.address);

    if (isSolanaSignRequest(queued)) {
      queued.reject(new Error('External signature approval is not supported for Solana'));

      return false;
    }

    const evmHandler = this.state.requestService.evmRequestHandler;
    if (isEvmSignRequest(queued)) {
      assert(evmHandler.claimEvmSignRequest(id) === queued, 'Signing request was replaced');
    } else {
      if (this.pendingSiteApprovals.has(queued)) throw new Error('Signing approval already pending');
      this.pendingSiteApprovals.add(queued);
    }
    try {
      await this.assertSigningSiteAllowed(queued);
      await this.assertDappSigningAllowed(isEvmSignRequest(queued) ? 'evm' : 'polkadot', queued);
      if (isEvmSignRequest(queued)) {
        validateEvmSigningContext(this.state, queued);
        assertEvmExternalSignature(queued, signature);
      } else {
        this.assertNonEvmSigningAuthorization(queued);
        assertSubstrateExternalSignature(queued, signature);
      }
      queued.resolve({ id, payload: signature });
      return true;
    } catch (error) {
      if (this.state.requestService.getSignRequest(id, signingKindOf(queued)) === queued)
        queued.reject(error instanceof Error ? error : new Error('Unable to approve external signature'));
      throw error;
    } finally {
      if (isEvmSignRequest(queued)) evmHandler.releaseEvmSignRequest(queued);
      else this.pendingSiteApprovals.delete(queued);
    }
  }

  signingCancel({ id, kind }: RequestSigningCancel): boolean {
    const queued = this.state.requestService.getSignRequest(id, kind);

    assert(queued, 'Unable to find request');

    // An approval that submits the transaction may already have sent it. The dApp then gets that outcome, not
    // Cancelled, which it could answer by asking the user to pay again.
    if (isSolanaSignRequest(queued)) {
      if (queued.method === 'signAndSendTransaction' && this.pendingSiteApprovals.has(queued)) return false;
    } else if (isTonSignRequest(queued)) {
      if (queued.method === 'sendTransaction' && this.pendingSiteApprovals.has(queued)) return false;
    } else if (isEvmSignRequest(queued) && queued.method === EIP155_SIGNING_METHODS.ETH_SEND_TRANSACTION) {
      const handler = this.state.requestService.evmRequestHandler;

      // An approval in progress holds the request, so it cannot be claimed.
      try {
        handler.releaseEvmSignRequest(handler.claimEvmSignRequest(id));
      } catch {
        return false;
      }
    }

    queued.reject(new Error('Cancelled'));

    return true;
  }

  signingSubscribe(id: string, port?: Port): SigningRequest[] {
    const cb = this.state.subscriptionService.createSubscription<'pri(signing.requests)'>(id, port);

    const signSubscription = this.state.requestService.signSubject.subscribe((requests: SigningRequest[]): void =>
      cb(requests)
    );

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => signSubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.requestService.signSubject.value;
  }

  signingEvmSubscribe(id: string, port?: Port): EvmRequests {
    const cb = this.state.subscriptionService.createSubscription<'pri(signing.evmRequests)'>(id, port);

    const signEvmSubscription = this.state.requestService.signEvmSubject.subscribe((requests: EvmRequests): void =>
      cb(requests)
    );

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => signEvmSubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.requestService.signEvmSubject.value;
  }

  signingSolanaSubscribe(id: string, port?: Port): SolanaRequests {
    const cb = this.state.subscriptionService.createSubscription<'pri(signing.solanaRequests)'>(id, port);

    const signSolanaSubscription = this.state.requestService.signSolanaSubject.subscribe(
      (requests: SolanaRequests): void => cb(requests)
    );

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => signSolanaSubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.requestService.signSolanaSubject.value;
  }

  async windowOpen(path: string): Promise<boolean> {
    const [tab] = await chrome.tabs.query({ url: EXTENSION_URL });

    if (tab && tab.id) {
      chrome.tabs.update(tab.id, { active: true });

      return true;
    }

    const url = `${chrome.runtime.getURL(`popup.html#${path}`)}`;

    withErrorLog(() => chrome.tabs.create({ url }));

    return true;
  }

  async removeAuthorization(url: string): Promise<ResponseAuthorizeList> {
    const list = await this.state.requestService.mutateAuthorizations((entries) => {
      delete entries[url];
    });
    return { list };
  }

  deleteAuthRequest(requestId: string): void {
    this.state.requestService.authorizeCancel({ id: requestId });
  }

  updateCurrentTabs({ tabs }: RequestActiveTabsUrlUpdate) {
    this.state.updateCurrentTabsUrl(tabs);
  }

  cancelAuthRequest(id: string) {
    this.state.requestService.authorizeCancel({ id });
  }

  private async fetchEvmBalance({ assetId, ethereumAddress }: FetchBalancePayload) {
    if (!this.state.isReady()) return;

    // Every active EVM network, as at start-up; a fixed list left out networks such as Kaia and ZetaChain.
    this.state.balanceService.evmBalanceService.fetchBalance({
      networks: this.state.networkService.activeNetworkByEcosystem.evmList,
      assetId,
      ethereumAddress,
    });
  }

  private subscribeBalance(id: string, port?: Port): Promise<BalanceJson> {
    const cb = this.state.subscriptionService.createSubscription<'pri(balance.subscription)'>(id, port);

    const balanceSubscription = this.state.balanceService.balanceSubject.subscribe({ next: (rs) => cb(rs) });

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => balanceSubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.balanceService.getBalance();
  }

  private updateCurrencySymbol(symbol: string) {
    this.state.pricesService.setFiatSymbol(symbol);
    this.state.pricesService.refreshPrice();
  }

  private getPrice(): Promise<PriceJson> {
    return new Promise<PriceJson>((resolve) => {
      this.state.pricesService.getPrice((rs: PriceJson) => resolve(rs));
    });
  }

  private subscribePrice(id: string, port?: chrome.runtime.Port): Promise<PriceJson> {
    const cb = this.state.subscriptionService.createSubscription<'pri(price.subscription)'>(id, port);

    const priceSubscription = this.state.pricesService.getSubject().subscribe({
      next: (rs) => {
        cb(rs);
      },
    });

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => priceSubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.getPrice();
  }

  public async soraFeesSubscribe(id: string, port?: Port) {
    const cb = this.state.subscriptionService.createSubscription<'pri(accounts.soraFees.subscribe)'>(id, port);

    const soraFeesSubscription = this.state.soraFees.subscribe({
      next: (rs) => cb(rs),
    });

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => soraFeesSubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));
  }

  private hashiService?: HashiBridgeService;

  /** HASHI, SORA's bridge to Ethereum: one service per background, over the wallet's own connections. */
  private get hashi(): HashiBridgeService {
    this.hashiService ??= new HashiBridgeService(createHashiEnvironment(this.state));

    return this.hashiService;
  }

  /** The selected wallet's SORA and Ethereum accounts, or the error code saying which one it lacks. */
  private hashiWallet(): HashiWallet | HashiError {
    try {
      return resolveHashiWallet(this.state);
    } catch (error) {
      return error instanceof HashiError ? error : new HashiError('hashi_no_sora_account');
    }
  }

  private async hashiAssets({ direction }: RequestHashiAssets): Promise<ResponseHashiAssets> {
    const wallet = this.hashiWallet();

    if (wallet instanceof HashiError) return { assets: [], soraAddress: '', ethereumAddress: '', errors: [wallet.code] };

    return this.hashi.listAssets(wallet, direction);
  }

  private async hashiQuote(request: RequestHashiQuote): Promise<ResponseHashiQuote> {
    const wallet = this.hashiWallet();

    if (wallet instanceof HashiError) {
      return { ok: false, errors: [wallet.code], direction: request.direction, soraAddress: '', ethereumAddress: '' };
    }

    return this.hashi.quote(wallet, request);
  }

  private async hashiSend(request: RequestHashiTransfer): Promise<ResponseHashiTransfer> {
    this.assertNormalWalletUse(this.state.getAccountAddress());
    const wallet = this.hashiWallet();

    if (wallet instanceof HashiError) return { ok: false, errors: [wallet.code] };

    return this.hashi.send(wallet, request);
  }

  private async hashiContinueQuote({ id }: RequestHashiContinueQuote): Promise<ResponseHashiContinueQuote> {
    const wallet = this.hashiWallet();

    if (wallet instanceof HashiError) return { ok: false, errors: [wallet.code] };

    return this.hashi.continueQuote(wallet, id);
  }

  private async hashiContinue(request: RequestHashiContinue): Promise<ResponseHashiTransfer> {
    this.assertNormalWalletUse(this.state.getAccountAddress());
    const wallet = this.hashiWallet();

    if (wallet instanceof HashiError) return { ok: false, errors: [wallet.code] };

    return this.hashi.continue(wallet, request);
  }

  private async hashiTransfers({ refresh }: RequestHashiTransfers): Promise<ResponseHashiTransfers> {
    const wallet = this.hashiWallet();

    if (wallet instanceof HashiError) return { records: [] };

    return this.hashi.list(wallet, refresh);
  }

  private async swapReceiptStatus(request: SwapReceiptRequest): Promise<SwapReceiptStatus> {
    try {
      const address = this.state.getAccountAddress();
      const genesis = swapReceiptGenesis(apiSora.chainId);
      if (!address || address !== request.walletAddress || !genesis || genesis !== request.genesis ||
          !request.hash || soraTransactionHash(request.hash) !== request.hash) return 'changed';
      const canonical = formatSoraAddress(address);
      if (this.activeSwapAccounts.has(canonical)) return 'pending';
      const assertUnlocked = captureWalletResetGuard(this.state);
      const revision = this.state.keyringService.currentAccountRevision;
      const api = apiSora.api;
      const assertCurrent = () => {
        assertUnlocked();
        if (this.state.keyringService.currentAccountRevision !== revision || this.state.getAccountAddress() !== address ||
            apiSora.api !== api || swapReceiptGenesis(apiSora.chainId) !== genesis) throw new WalletResetContextChanged();
      };
      this.activeSwapAccounts.add(canonical);
      try {
        const journal = new SoraSwapJournal(canonical, genesis);
        return await journal.status(api, request.hash, assertCurrent, request.acknowledge);
      } finally {
        this.activeSwapAccounts.delete(canonical);
      }
    } catch {
      return 'unavailable';
    }
  }

  private async checkSwap(options: RequestCheckSwap): Promise<ResponseCheckSwap> {
    const quote = await swapRead(createSwap(options, apiSora, this.state));
    const { networkFee } = await priceSwapCall(quote.swapOptions);
    return { ...quote, networkFee };
  }

  private async makeSwap(id: string, options: RequestSwap, port?: Port): Promise<ResponseMakeSwap> {
    const address = this.state.getAccountAddress();
    this.assertNormalWalletUse(address);
    if (!address || options.walletAddress !== address) return { status: false, errors: [{ message: 'wallet_changed' }] };
    if (typeof options.approvedMaxFee !== 'string' || !/^\d+(?:\.\d{1,18})?$/u.test(options.approvedMaxFee) ||
        !new FPNumber(options.approvedMaxFee).gt(0)) {
      return { status: false, errors: [{ message: 'transfer_fee_approval_required' }] };
    }
    const canonical = formatSoraAddress(address);
    // Reserve before the first asynchronous check. Two popups can confirm before either repaints.
    if (this.activeSwapAccounts.has(canonical)) {
      return { status: false, errors: [{ message: 'sora_swap_in_progress' }] };
    }
    this.activeSwapAccounts.add(canonical);
    try {
      const assertUnlocked = captureWalletResetGuard(this.state);
      const revision = this.state.keyringService.currentAccountRevision;
      const api = apiSora.api;
      const pair = apiSora.account?.pair;
      const progress = this.state.subscriptionService.createSubscription<'pri(accounts.makeSwap)'>(id, port);
      const genesis = soraTransactionHash(apiSora.chainId);
      if (!genesis) return { status: false, errors: [{ message: 'sora_swap_recovery_unavailable' }] };
      const journal = new SoraSwapJournal(canonical, genesis);
      try {
        const previous = await swapRead(journal.previous());
        if (previous) {
          return {
            status: false, outcome: 'unknown', transactionHash: previous.hash, previousSwap: previous.previousSwap,
            errors: [{ message: 'sora_broadcast_ambiguous' }],
          };
        }
      } catch {
        return { status: false, errors: [{ message: 'sora_swap_recovery_unavailable' }] };
      }
      const assertCurrent = () => {
        assertUnlocked();
        if (this.state.keyringService.currentAccountRevision !== revision || this.state.getAccountAddress() !== address ||
            apiSora.api !== api || apiSora.account?.pair !== pair || soraTransactionHash(apiSora.chainId) !== genesis) {
          throw new WalletResetContextChanged();
        }
      };
      assertCurrent();
      const result = await this.executeSwap(options, progress, journal, assertCurrent);
      if (result.outcome === 'unknown') return result;
      if (result.status || result.errors?.some(({ message }) => message === 'sora_swap_dispatch_failed')) {
        const persisted = await swapRead(journal.finalize(result.transactionHash, result.status ? 'succeeded' : 'failed'))
          .catch(() => false);
        if (persisted) return { ...result, swapReceiptGenesis: genesis };
      } else {
        await swapRead(journal.discardRejected()).catch(() => undefined);
      }
      return result;
    } catch (error) {
      if (error instanceof WalletResetContextChanged) return { status: false, errors: [{ message: 'wallet_changed' }] };
      throw error;
    } finally {
      this.activeSwapAccounts.delete(canonical);
      this.cancelSubscription(id, port);
    }
  }

  private async executeSwap(
    options: RequestSwap, progress: (stage: SwapProgress) => void, journal: SoraSwapJournal, assertCurrent: () => void
  ): Promise<ResponseMakeSwap> {
    if (!this.state.actionCapabilityService.isActionEnabled('polkaswap')) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'Polkaswap actions are temporarily unavailable.' }],
      };
    }

    if (!this.state.soraDisclaimerService.isAccepted()) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'Accept the Polkaswap risk disclaimer first.' }],
      };
    }

    const soraRoot = apiSora as unknown as {
      account?: { pair?: { address?: string; meta?: Record<string, unknown> } };
    };
    const pair = soraRoot.account?.pair;
    const selectedAddress = (() => {
      try {
        return this.state.getAccountAddress();
      } catch {
        return '';
      }
    })();
    if (options.isMobile || !isLocallySignableSelectedSoraPair(pair, selectedAddress, formatSoraAddress)) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'A locally signable SORA account is required.' }],
      };
    }

    const soraNetwork = this.state.networkService.networkValues.find(
      ({ name }) => name.toLowerCase() === SORA_NETWORK_NAME
    );
    const apiProps = this.state.getSubstrateApiMap[SORA_NETWORK_NAME];
    let runtimeReady: boolean;
    try {
      runtimeReady = Boolean(
        soraNetwork?.active && !soraNetwork.disabled && (await swapRead(Promise.resolve(apiProps?.api?.isReady))) && apiSora.connected
      );
    } catch {
      runtimeReady = false;
    }
    if (!runtimeReady) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'The SORA runtime is unavailable.' }],
      };
    }

    let swapOptions;
    let maximumSourceAmount;
    try {
      progress('quote');
      ({ swapOptions, maximumSourceAmount } = await swapRead(prepareSwapExecution(options, apiSora, this.state)));
    } catch {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.SWAP_ERROR, message: 'Refresh the SORA quote before confirming.' }],
      };
    }
    assertCurrent();
    const { assetA, assetB } = swapOptions;
    let priced;
    try {
      progress('fee');
      priced = await priceSwapCall(swapOptions);
    } catch {
      return { status: false, errors: [{ message: 'transfer_fee_unavailable' }] };
    }
    const { call, networkFee } = priced;
    if (new FPNumber(networkFee).gt(options.approvedMaxFee)) {
      return { status: false, errors: [{ message: 'transfer_fee_changed' }] };
    }
    assertCurrent();
    const address = this.state.getAccountAddress();
    const balanceError = validatePolkaswapExecution({
      balances: this.state.balanceService.getAccountBalance(address) ?? [],
      networkFee,
      request: { ...options, amountA: maximumSourceAmount },
    });
    if (balanceError) return { status: false, errors: [balanceError] };

    let authoritativeError: BasicTxError | null;
    try {
      progress('balances');
      const [source, destination, xor] = await swapRead(Promise.all([
        apiSora.assets.getAccountAsset(assetA.address),
        apiSora.assets.getAccountAsset(assetB.address),
        apiSora.assets.getAccountAsset(XOR),
      ]));
      // The call is encoded in the reviewed units. A different runtime scale changes the amount it would transfer.
      if (source.decimals !== assetA.decimals || destination.decimals !== assetB.decimals || xor.decimals !== 18) {
        return { status: false, errors: [{ message: 'The selected SORA asset identity changed.' }] };
      }
      authoritativeError = validateAuthoritativePolkaswapExecution({
        source,
        destination,
        xor,
        sourceAddress: assetA.address,
        destinationAddress: assetB.address,
        sourceAmount: maximumSourceAmount,
        networkFee,
      });
    } catch {
      authoritativeError = {
        code: BasicTxErrorCode.INVALID_PARAM,
        message: 'Refresh the authoritative SORA balances and current network fee.',
      };
    }
    if (authoritativeError) return { status: false, errors: [authoritativeError] };

    const finalSoraNetwork = this.state.networkService.networkValues.find(
      ({ name }) => name.toLowerCase() === SORA_NETWORK_NAME
    );
    const finalApiProps = this.state.getSubstrateApiMap[SORA_NETWORK_NAME];
    let finalRuntimeReady: boolean;
    try {
      finalRuntimeReady = Boolean(
        finalSoraNetwork?.active &&
        !finalSoraNetwork.disabled &&
        (await swapRead(Promise.resolve(finalApiProps?.api?.isReady))) &&
        apiSora.connected
      );
    } catch {
      finalRuntimeReady = false;
    }

    const currentSelectedAddress = (() => {
      try {
        return this.state.getAccountAddress();
      } catch {
        return '';
      }
    })();
    if (
      !finalRuntimeReady ||
      !this.state.actionCapabilityService.isActionEnabled('polkaswap') ||
      !this.state.soraDisclaimerService.isAccepted() ||
      !isCapturedSoraPairStillSelected(pair, soraRoot.account?.pair, currentSelectedAddress, formatSoraAddress)
    ) {
      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.UNSUPPORTED,
            message: 'The SORA account, policy, or runtime changed. Review the swap again.',
          },
        ],
      };
    }

    assertCurrent();
    if (
      !this.state.keyringService.unlockPair(currentSelectedAddress) ||
      !this.state.actionCapabilityService.isActionEnabled('polkaswap') ||
      !this.state.soraDisclaimerService.isAccepted() ||
      !isCapturedSoraPairStillSelected(pair, soraRoot.account?.pair, currentSelectedAddress, formatSoraAddress)
    ) {
      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.UNSUPPORTED,
            message: 'Unlock the selected SORA account and review the swap again.',
          },
        ],
      };
    }

    apiSora.shouldPairBeLocked = false;

    try {
      progress('signing');
      const guard = () => {
        assertCurrent();
        this.assertNormalWalletUse(currentSelectedAddress);
        const network = this.state.networkService.networkValues.find(({ name }) => name.toLowerCase() === SORA_NETWORK_NAME);
        if (!network?.active || network.disabled || this.state.getSubstrateApiMap[SORA_NETWORK_NAME]?.api !== finalApiProps?.api ||
            !this.state.actionCapabilityService.isActionEnabled('polkaswap') || !this.state.soraDisclaimerService.isAccepted() ||
            !isCapturedSoraPairStillSelected(pair, soraRoot.account?.pair, this.state.getAccountAddress(), formatSoraAddress)) {
          throw new Error('SORA swap context changed');
        }
      };
      guard();
      const hash = await apiSora.swap.submit(call, progress, {
        remember: (api, tx) => journal.remember(api, tx),
        assertCurrent: guard,
      });
      const transactionHash = soraTransactionHash(hash);
      return { status: true, errors: [], ...(transactionHash ? { transactionHash } : {}) };
    } catch (ex) {
      if (ex instanceof SwapStorageError) return { status: false, errors: [{ message: ex.message }] };
      if (ex instanceof SoraDispatchError) {
        return {
          status: false,
          errors: [{ code: TransferErrorCode.SWAP_ERROR, message: 'sora_swap_dispatch_failed' }],
          ...(ex.transactionHash ? { transactionHash: ex.transactionHash } : {}),
        };
      }
      const unknown = soraSubmissionUnknownResponse(ex);
      if (unknown) return unknown;
      return {
        status: false,
        errors: [{ code: TransferErrorCode.SWAP_ERROR, message: 'The SORA swap was not submitted.' }],
      };
    }
  }

  private createPolkamarktService(): PolkamarktService {
    const network = Object.values(this.state.networkService.networkMap).find(
      ({ name }) => name.toLowerCase() === SORA_NETWORK_NAME
    );
    const soraRoot = apiSora as unknown as {
      api?: unknown;
      account?: { pair?: { address?: string; meta?: Record<string, unknown>; isLocked?: boolean } };
      shouldPairBeLocked?: boolean;
      submitExtrinsic?: (extrinsic: unknown, pair: unknown) => Promise<unknown>;
      getTransactionFee?: (extrinsic: unknown) => Promise<string>;
    };
    const pair = soraRoot.account?.pair;
    const getSelectedAddress = () => {
      try {
        return this.state.getAccountAddress();
      } catch {
        return '';
      }
    };
    const selectedAddress = getSelectedAddress();
    const accountAddress = pair?.address || '';
    const signable = isLocallySignableSelectedSoraPair(pair, selectedAddress, formatSoraAddress);
    const capturedRuntime = soraRoot.api;
    const capturedSubmitExtrinsic = soraRoot.submitExtrinsic;
    const capturedNetwork = network
      ? {
          key: network.key,
          genesisHash: network.genesisHash,
          currentProvider: network.currentProvider,
        }
      : undefined;
    const isRuntimeReady = async () => {
      const currentNetwork = Object.values(this.state.networkService.networkMap).find(
        ({ name }) => name.toLowerCase() === SORA_NETWORK_NAME
      );
      const apiProps = this.state.getSubstrateApiMap[SORA_NETWORK_NAME];

      try {
        return Boolean(
          capturedNetwork &&
          currentNetwork?.key === capturedNetwork.key &&
          currentNetwork.genesisHash === capturedNetwork.genesisHash &&
          currentNetwork.currentProvider === capturedNetwork.currentProvider &&
          currentNetwork.active &&
          !currentNetwork.disabled &&
          capturedRuntime &&
          soraRoot.api === capturedRuntime &&
          (await apiProps?.api?.isReady) &&
          apiSora.connected
        );
      } catch {
        return false;
      }
    };

    return new PolkamarktService({
      apiRoot: soraRoot as unknown as Record<string, unknown>,
      endpoint: network?.currentProvider ?? network?.nodes?.[0]?.url,
      indexerUrl: network?.externalApi?.history?.url,
      accountAddress: accountAddress || undefined,
      signable,
      isDisclaimerAccepted: () => this.state.soraDisclaimerService.isAccepted(),
      authorizeBeforeSubmit: createPolkamarktFinalAuthorizationGuard({
        capturedAccountAddress: accountAddress,
        capturedPair: pair,
        capturedRuntime,
        isActionEnabled: () => this.state.actionCapabilityService.isActionEnabled('polkamarkt'),
        isDisclaimerAccepted: () => this.state.soraDisclaimerService.isAccepted(),
        assertWalletAction: ({ accountAddress, request }) =>
          this.assertNormalWalletUse(accountAddress, isRecoveryPolkamarktAction(request.action)),
        isRuntimeReady,
        getCurrentPair: () => soraRoot.account?.pair,
        getCurrentRuntime: () => soraRoot.api,
        getSelectedAddress,
        isSubmitAvailable: () =>
          Boolean(capturedSubmitExtrinsic && soraRoot.submitExtrinsic === capturedSubmitExtrinsic),
        unlockPair: (address) => this.state.keyringService.unlockPair(address),
        formatAddress: formatSoraAddress,
        onAuthorized: () => {
          soraRoot.shouldPairBeLocked = false;
        },
      }),
      estimateFee: async (extrinsic) => {
        if (!soraRoot.getTransactionFee) throw new Error('SORA network fee estimation is unavailable.');
        return soraRoot.getTransactionFee(extrinsic);
      },
      submit: async (extrinsic) => {
        if (!pair || !capturedSubmitExtrinsic) throw new Error('Add a signable SORA account.');
        const txHash = (extrinsic as { hash?: { toHex?: () => string; toString?: () => string } }).hash;
        await capturedSubmitExtrinsic.call(soraRoot, extrinsic, pair);
        return { hash: txHash?.toHex?.() ?? txHash?.toString?.() };
      },
    });
  }

  private async getPolkamarktSnapshot(request: { marketId?: string }) {
    const snapshot = await this.createPolkamarktService().snapshot(request.marketId);
    // Release policy keeps trading and claims off; browsing stays available. The
    // flag is separate from `warnings`, which report market data problems.
    snapshot.actionsPaused = !this.state.actionCapabilityService.isActionEnabled('polkamarkt');
    if (snapshot.actionsPaused) {
      snapshot.capabilities.buy = false;
      snapshot.capabilities.sell = false;
      snapshot.capabilities.claimMarket = false;
      snapshot.capabilities.claimCreatorFees = false;
    }
    return snapshot;
  }

  private getPolkamarktQuote(request: PolkamarktQuoteRequest) {
    return this.createPolkamarktService().quote(request);
  }

  private async mutatePolkamarkt(request: PolkamarktMutationRequest) {
    this.assertNormalWalletUse(this.state.getAccountAddress(), isRecoveryPolkamarktAction(request.action));
    if (!this.state.actionCapabilityService.isActionEnabled('polkamarkt')) {
      return { status: false, error: 'Polkamarkt actions are temporarily paused.' };
    }
    return this.createPolkamarktService().mutate(request);
  }

  private async checkTransfer(request: RequestCheckTransfer): Promise<ResponseCheckTransfer> {
    const { from, networkKey, to, assetId, relayChain, amount, solanaComputeUnitPriceMicroLamports } = request;
    const network = this.state.networkService.networkMap[networkKey];

    let fee = '0';
    const errors: BasicTxError[] = [];

    if (isBitcoinTransferNetwork(network)) {
      try {
        const bitcoin = await quoteBitcoinTransfer({
          amount: amount ?? '0',
          bitcoinFeeRateSatPerVbyte: request.bitcoinFeeRateSatPerVbyte,
          bitcoinFeeTargetBlocks: request.bitcoinFeeTargetBlocks,
          bitcoinIncludeUnconfirmed: request.bitcoinIncludeUnconfirmed,
          bitcoinMaxInputs: request.bitcoinMaxInputs,
          from,
          networkKey,
          state: this.state,
          to,
        });

        if (bitcoin.unavailableReason) {
          errors.push({ message: bitcoin.unavailableReason, code: TransferErrorCode.TRANSFER_ERROR });
        }

        return { maxAmount: bitcoin.maxSendable, destEstimateFee: '0', estimateFee: bitcoin.fee, errors, bitcoin };
      } catch (e) {
        console.info('The Bitcoin transfer could not be checked');
        errors.push({
          message: (e as Error).message,
          code: TransferErrorCode.TRANSFER_ERROR,
        });
      }

      return {
        destEstimateFee: '0',
        estimateFee: fee.toString(),
        errors,
      };
    }

    if (isIrohaTransferNetwork(network)) {
      try {
        fee = await estimateIrohaTransferFee(
          {
            amount: amount ?? '0',
            assetId,
            from,
            networkKey,
            state: this.state,
            to,
          },
          getIrohaTransferFrameBytes
        );
      } catch (e) {
        console.info('The Iroha transfer could not be checked');
        errors.push({
          message: (e as Error).message,
          code: TransferErrorCode.TRANSFER_ERROR,
        });
      }

      return {
        destEstimateFee: '0',
        estimateFee: fee.toString(),
        errors,
      };
    }

    if (isSolanaTransferNetwork(network)) {
      try {
        // The Send screen passes the priority fee of the quote it is repricing, so the price does not move under it.
        const { fee: quotedFee, ...solana } = await quoteSolanaTransfer({
          amount: amount ?? '0',
          assetId,
          from,
          networkKey,
          solanaComputeUnitPriceMicroLamports,
          state: this.state,
          to,
        });

        if (solana.unavailableReason) {
          errors.push({ message: solana.unavailableReason, code: TransferErrorCode.TRANSFER_ERROR });
        }

        return { destEstimateFee: '0', estimateFee: quotedFee, maxAmount: solana.maxSendable, errors, solana };
      } catch (e) {
        console.info('The Solana transfer could not be checked');
        errors.push({
          message: (e as Error).message,
          code: TransferErrorCode.TRANSFER_ERROR,
        });
      }

      return {
        destEstimateFee: '0',
        estimateFee: fee.toString(),
        errors,
      };
    }

    if (isTonNetwork(networkKey)) {
      try {
        return quoteTonTransfer(request, this.state);
      } catch {
        return {
          destEstimateFee: '0',
          errors: [{ code: TransferErrorCode.TRANSFER_ERROR, message: 'ton_transfer_review_required' }],
        };
      }
    }

    const substrateAddress = this.state.keyringService.getSubstrateAddress(from);
    const tokenBalance = this.state.balanceService.getTokenBalance(substrateAddress, assetId, relayChain, networkKey);
    const balance = getBalanceItem(tokenBalance.balances, networkKey, assetId)!;

    // Estimate with EVM API
    if (isNativeEVMNetwork(networkKey)) {
      try {
        if (!currentEvmAsset(network, assetId, balance)) throw new Error('transfer_failed');
        // The send caps its fee at this quote, so the quote prices the amount being sent; without one, the balance.
        const entered = typeof amount === 'string' && /^\d+(?:\.\d+)?$/u.test(amount) && +amount > 0;
        const { fee: feeValue } = await quoteEVMTransfer(
          {
            balance,
            networkKey,
            to,
            from,
            amount: entered ? amount : balance?.transferable || '0',
          },
          this.state
        );

        fee = formatUnits(feeValue, 18);
      } catch {
        errors.push({
          message: 'common.estimateFeeError',
          code: TransferErrorCode.TRANSFER_ERROR,
        });
      }
    } else {
      try {
        // As for a cross-chain route, no send is offered while an earlier one from this account on this network may
        // still be included.
        await assertSubstrateSendAvailable(
          from,
          network?.chainId,
          this.state.getSubstrateApiMap?.[networkKey.toLowerCase()]?.api,
          networkKey
        );
        fee = await estimateFee(networkKey, to, amount, tokenBalance, this.state, substrateAddress, assetId);
      } catch (error) {
        const message = error instanceof Error ? error.message : undefined;
        errors.push({
          message: message === 'substrate_previous_send_unresolved' || message === 'substrate_send_in_progress'
            ? message
            : 'common.estimateFeeError',
          code: TransferErrorCode.TRANSFER_ERROR,
        });
      }
    }

    return {
      destEstimateFee: '0',
      estimateFee: fee.toString(),
      errors,
    };
  }

  private async makeTransfer(id: string, request: RequestTransfer, port?: Port): Promise<BasicTxResponse> {
    const evm = isNativeEVMNetwork(request.networkKey);
    let approvedBalance: BalanceItem | undefined;

    // Resolve once and copy the approved units before opening either linked pair.
    // Invalid requests keep the usual callback and final result, without an unlock.
    if (evm && typeof request.approvedMaxFee === 'string') {
      const { networkKey, assetId, relayChain, from } = request;

      try {
        const network = this.state.networkService.networkMap[networkKey];
        const address = this.state.keyringService.getSubstrateAddress(from);
        const group = this.state.balanceService.getTokenBalance(address, assetId, relayChain, networkKey);
        const item = getBalanceItem(group.balances, networkKey, assetId);

        if (item && reviewedEvmAsset(network, assetId, item, request.approvedEvmAsset) &&
          /^(\d+|0x[\da-f]+)$/i.test(network.chainId.trim()) && BigInt(network.chainId) > 0n &&
          ethers.parseEther(request.approvedMaxFee) >= 0n) {
          approvedBalance = { ...item };
        }
      } catch {
        // A failed lookup or invalid cap cannot authorize an EVM send.
      }
    }

    try {
      if (isTonNetwork(request.networkKey) || request.tonTransferPlan !== undefined) {
        const plan = requireTonTransferPlan(request, this.state);
        if (request.approvedMaxFee !== plan.fee) throw new Error('ton_transfer_review_required');
      }
    } catch (error) {
      // eslint-disable-next-line preserve-caught-error -- A keyring cause may contain private data.
      if (isNativeEVMNetwork(request.networkKey)) throw new Error(publicEvmTransferError(error));
      throw error;
    }

    const notify = this.state.subscriptionService.createSubscription<'pri(accounts.makeTransfer)'>(id, port);
    let subscribed = true;
    const close = () => {
      if (!subscribed) return;
      subscribed = false;
      port?.onDisconnect.removeListener?.(close);
      this.cancelSubscription(id, port);
    };
    port?.onDisconnect.addListener(close);

    const shown = this.untilShown(id, port);
    let outcome: BasicTxResponse | undefined;
    // An adapter keeps the send's record until the page has shown the outcome.
    const callback = (response: BasicTxResponse): UntilShown => {
      if (!outcome && subscribed) notify(response);
      outcome ??= response;

      return shown;
    };

    try {
      await this.executeTransfer(request, callback, approvedBalance);
      // Some adapters resolve after reporting a dispatch error. The final reply must agree with that callback.
      if (!outcome) callback(lostTransferConfirmation());
    } catch (ex) {
      // Lookup, export and preparation can fail before the EVM adapter reports a result.
      if (isNativeEVMNetwork(request.networkKey)) {
        callback({
          status: false,
          errors: [{ code: TransferErrorCode.TRANSFER_ERROR, message: publicEvmTransferError(ex) }],
        });
      } else {
        callback({
          status: false,
          // An earlier Substrate send from this account on this network that may still be included, or that was
          // included since it was reported unknown: its own hash, so that it can be checked before sending again.
          ...(ex instanceof IrohaTransactionStatusUnknownError ||
          ex instanceof BitcoinTransactionStatusUnknownError ||
          ex instanceof SolanaTransactionStatusUnknownError ||
          ex instanceof TonTransactionStatusUnknownError ||
          ex instanceof CrossChainPreviousSendUnresolvedError
            ? { outcome: 'unknown' as const, transactionHash: ex.transactionHash }
            : {}),
          errors: [{ code: TransferErrorCode.TRANSFER_ERROR, message: ex instanceof Error ? ex.message : String(ex) }],
        });
      }
    } finally {
      setTimeout(close, 500);
    }

    return outcome;
  }

  private async executeTransfer(
    request: RequestTransfer,
    callback: ReportTransfer,
    approvedBalance?: BalanceItem
  ): Promise<void> {
    const { networkKey, from, to, assetId, isMobile, relayChain, amount = '0' } = request;
    const network = this.state.networkService.networkMap[networkKey];

    let balance = approvedBalance;

    if (!isBitcoinTransferNetwork(network) && !isIrohaTransferNetwork(network) && !isSolanaTransferNetwork(network) &&
      !isTonNetwork(networkKey) && !isNativeEVMNetwork(networkKey)) {
      const substrateAddress = this.state.keyringService.getSubstrateAddress(from);
      const tokenBalance = this.state.balanceService.getTokenBalance(substrateAddress, assetId, relayChain, networkKey);

      balance = getBalanceItem(tokenBalance.balances, networkKey, assetId)!;
    }

    let transferProm: Promise<void>;

    const params = {
      networkKey,
      from,
      to,
      amount,
      callback,
      state: this.state,
      isMobile: !!isMobile,
      assetId,
      balance: balance!,
      tonTransferPlan: request.tonTransferPlan,
    };

    if (isBitcoinTransferNetwork(network)) {
      transferProm = makeBitcoinTransfer({
        amount,
        approvedMaxFee: request.approvedMaxFee,
        bitcoinFeeRateSatPerVbyte: request.bitcoinFeeRateSatPerVbyte,
        bitcoinFeeTargetBlocks: request.bitcoinFeeTargetBlocks,
        bitcoinIncludeUnconfirmed: request.bitcoinIncludeUnconfirmed,
        bitcoinIncludeWrapped: request.bitcoinIncludeWrapped,
        bitcoinMaxInputs: request.bitcoinMaxInputs,
        bitcoinSelectedOutpoints: request.bitcoinSelectedOutpoints,
        callback,
        from,
        networkKey,
        state: this.state,
        to,
      });
    } else if (isIrohaTransferNetwork(network)) {
      transferProm = requireProductionIrohaTransferCodec().then((codec) =>
        makeIrohaTransfer(
          {
            amount,
            approvedMaxFee: request.approvedMaxFee,
            assetId,
            callback,
            from,
            networkKey,
            state: this.state,
            to,
          },
          codec,
          getIrohaTransferFrameBytes
        )
      );
    } else if (isSolanaTransferNetwork(network)) {
      transferProm = makeSolanaTransfer({
        amount,
        approvedMaxFee: request.approvedMaxFee,
        assetId,
        callback,
        from,
        networkKey,
        solanaComputeUnitPriceMicroLamports: request.solanaComputeUnitPriceMicroLamports,
        solanaTokenPlan: request.solanaTokenPlan,
        state: this.state,
        to,
      });
    } else if (isNativeEVMNetwork(networkKey)) {
      // The reviewed fee caps the send, as it does for Bitcoin, Solana and Iroha. Without one no key is opened.
      if (typeof request.approvedMaxFee !== 'string') {
        transferProm = Promise.reject(new Error('transfer_fee_approval_required'));
      } else {
        const review = request.approvedEvmAsset && { ...request.approvedEvmAsset };
        const assertUnlocked = captureWalletResetGuard(this.state);
        const finalGuard = () => {
          assertUnlocked();
          const current = this.state.networkService.networkMap[networkKey];

          if (!approvedBalance || !reviewedEvmAsset(current, assetId, approvedBalance, review)) {
            throw new Error('transfer_failed');
          }
        };

        finalGuard();
        if (!review) throw new Error('transfer_failed');
        const approvedChainId = BigInt(review.chainId);
        const acquireKey = () => {
          finalGuard();
          if (!this.state.keyringService.unlockPair(from)) throw new Error('transfer_failed');
          finalGuard();
          return this.state.keyringService.accountExportPrivateKey({ address: from }).privateKey;
        };

        transferProm = makeEVMTransfer(
          {
            ...params,
            approvedMaxFee: request.approvedMaxFee,
            approvedChainId,
            finalGuard,
            acquireKey,
            networkKey,
          },
          this.state
        );
      }
    } else if (isTonNetwork(networkKey)) {
      transferProm = makeTonTransfer({ ...params, tonSender: request.tonSender }, this.state);
    } else {
      // As for EVM, the local key opens only once the call's fee is within the reviewed one, and a key that does
      // not open stops the send. Mobile signing does not use the local key.
      const unlockKey = () => {
        if (!isMobile && !this.state.keyringService.unlockPair(from)) throw new Error('transfer_failed');
      };

      transferProm = makeTransfer({ ...params, approvedMaxFee: request.approvedMaxFee, unlockKey });
    }

    await transferProm;
  }

  /**
   * The account and network an EVM cancel is for: an account of the wallet, and a network with an EVM node and a
   * chain ID. The cancel signs only for the record of that pair (`cancelEvmInDoubtSend`).
   */
  private evmCancelTarget({ address, networkKey }: RequestEvmCancelPreviousSend) {
    if (typeof address !== 'string' || !isEthereumAddress(address) || typeof networkKey !== 'string' ||
      !isNativeEVMNetwork(networkKey))
      throw new Error(EVM_NO_PREVIOUS_SEND);
    const owner = ethers.getAddress(address);
    this.assertNormalWalletUse(owner);
    const chainId = this.state.networkService.networkMap[networkKey]?.chainId;
    const id = typeof chainId === 'string' ? chainId.trim() : '';
    if (!/^(\d+|0x[\da-f]+)$/iu.test(id) || BigInt(id) <= 0n) throw new Error(EVM_NO_PREVIOUS_SEND);

    return { owner, networkKey, chainId: BigInt(id), api: this.state.getEvmApi(networkKey)?.api };
  }

  /** What the page is told when a cancel, or its quote, stops before anything is sent. Only public codes. */
  private evmCancelFailure(error: unknown): BasicTxResponse & { status: false; errors: BasicTxError[] } {
    if (EvmPreviousSendError.is(error)) return evmPreviousSendResponse(error, TransferErrorCode.TRANSFER_ERROR);

    return { status: false, errors: [{ code: TransferErrorCode.TRANSFER_ERROR, message: publicEvmTransferError(error) }] };
  }

  /** The most the cancel of the account's EVM send of unknown outcome on the network would pay now. Signs nothing. */
  private async checkEvmCancel(request: RequestEvmCancelPreviousSend, shown: UntilShown): Promise<ResponseCheckEvmCancel> {
    try {
      return { fee: formatUnits(await quoteEvmCancel({ ...this.evmCancelTarget(request), report: () => shown }), 18), errors: [] };
    } catch (error) {
      const { errors, outcome, transactionHash } = this.evmCancelFailure(error);

      return outcome === 'unknown' ? { errors, outcome, transactionHash } : { errors };
    }
  }

  /**
   * Cancels the account's EVM send of unknown outcome on the network within the approved fee. The key opens only for
   * that account, once the cancel is priced within the approval, as for a send.
   */
  private async makeEvmCancel(request: RequestEvmCancelPreviousSend, shown: UntilShown): Promise<BasicTxResponse> {
    try {
      const target = this.evmCancelTarget(request);
      const { owner, networkKey, chainId, api } = target;
      const assertUnlocked = captureWalletResetGuard(this.state);
      const finalGuard = () => {
        assertUnlocked();
        if (this.state.getEvmApi(networkKey)?.api !== api || this.evmCancelTarget(request).chainId !== chainId)
          throw new Error('transfer_failed');
      };
      const acquireKey = () => {
        finalGuard();
        if (!this.state.keyringService.unlockPair(owner)) throw new Error('transfer_failed');
        finalGuard();
        return this.state.keyringService.accountExportPrivateKey({ address: owner }).privateKey;
      };
      const { accepted, transactionHash } = await cancelEvmInDoubtSend({
        ...target, approvedMaxFee: request.approvedMaxFee as string, acquireKey, finalGuard, report: () => shown,
      });

      // Either way the earlier send stays recorded until the network includes the cancel or the call.
      return accepted
        ? { status: true, transactionHash }
        : {
            status: false,
            outcome: 'unknown',
            transactionHash,
            errors: [{ code: TransferErrorCode.TRANSFER_ERROR, message: 'evm_broadcast_ambiguous' }],
          };
    } catch (error) {
      return this.evmCancelFailure(error);
    }
  }

  private async checkCrossChain(request: RequestCheckCrossChain): Promise<ResponseCheckCrossChain> {
    const { from, originNet, destinationNet, to, assetId, assetKey, routeId, routeProviderId, relayChain, amount } =
      request;

    try {
      await refreshCrossChainOriginBalance({ from, originNet }, this.state);
      const substrateAddress = this.state.keyringService.getSubstrateAddress(from);
      const tokenBalance = this.state.balanceService.getTokenBalance(substrateAddress, assetId, relayChain, originNet);
      const validation = validateReviewedCrossChainRequest({
        routeId,
        providerId: routeProviderId,
        assetKey,
        assetId,
        origin: this.state.networkService.networkMap[originNet],
        destination: this.state.networkService.networkMap[destinationNet],
        tokenBalance,
        amount,
        to,
        requireAmount: Boolean(amount?.trim()),
      });
      if (!this.state.actionCapabilityService.isActionEnabled(validation.action)) {
        throw new Error('cross_chain_provider_temporarily_disabled');
      }
      await assertCrossChainSendAvailable(
        crossChainSendOrigin(substrateAddress, { execution: validation.execution, originNet }),
        this.state.getSubstrateApiMap[originNet.toLowerCase()]?.api
      );
      if (!amount?.trim()) return { estimateFee: '0', destEstimateFee: '0' };

      const quote = await estimateCrossChainQuote(
        {
          assetId,
          assetKey,
          routeId: validation.routeId,
          routeProviderId: validation.providerId,
          xcmAssetId: validation.xcmAssetId,
          execution: validation.execution,
          reviewedMinimum: validation.minimum,
          originNet,
          destinationNet,
          amount,
          from,
          to,
          tokenBalance,
        },
        this.state
      );

      const estimateFee = quote.originFee.toString();
      const destEstimateFee = quote.destinationFee.toString();

      return {
        estimateFee,
        destEstimateFee,
        minimum: quote.minimum.toString(),
        executionFingerprint: quote.executionFingerprint,
        // Only a send that presents this token, unchanged and in time, can use this quote.
        quoteToken: crossChainQuoteTokens.issue({
          from,
          to,
          amount,
          originNet,
          destinationNet,
          assetId,
          assetKey,
          routeId,
          routeProviderId,
          originFee: estimateFee,
          destinationFee: destEstimateFee,
          executionFingerprint: quote.executionFingerprint,
        }),
      };
    } catch (error) {
      return {
        estimateFee: '0',
        destEstimateFee: '0',
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: error instanceof Error ? error.message : String(error) }],
      };
    }
  }

  private async makeCrossChain(id: string, request: RequestCrossChain, port?: Port): Promise<BasicTxResponse> {
    this.assertNormalWalletUse(request.from);
    const {
      from,
      originNet,
      destinationNet,
      to,
      assetId,
      assetKey,
      routeId,
      routeProviderId,
      relayChain,
      isMobile,
      amount = '',
      expectedOriginFee = '',
      expectedDestinationFee = '',
      expectedExecutionFingerprint = '',
      quoteToken,
    } = request;
    let tokenBalance: ReturnType<State['balanceService']['getTokenBalance']>;
    let xcmAssetId: string;
    let execution: ValidatedCrossChainRoute['execution'];
    let reviewedMinimum: string | null;
    let capturedPair: ReturnType<State['keyringService']['getPair']>;

    try {
      // Spent before any other work: one quote the background issued allows one send of exactly that quote.
      crossChainQuoteTokens.consume(quoteToken, {
        from,
        to,
        amount,
        originNet,
        destinationNet,
        assetId,
        assetKey,
        routeId,
        routeProviderId,
        originFee: expectedOriginFee,
        destinationFee: expectedDestinationFee,
        executionFingerprint: expectedExecutionFingerprint,
      });
      await refreshCrossChainOriginBalance({ from, originNet }, this.state);
      const substrateAddress = this.state.keyringService.getSubstrateAddress(from);
      tokenBalance = this.state.balanceService.getTokenBalance(substrateAddress, assetId, relayChain, originNet);
      capturedPair = this.state.keyringService.getPair(substrateAddress);
      const validation = validateReviewedCrossChainRequest({
        routeId,
        providerId: routeProviderId,
        assetKey,
        assetId,
        origin: this.state.networkService.networkMap[originNet],
        destination: this.state.networkService.networkMap[destinationNet],
        tokenBalance,
        amount,
        to,
        requireAmount: true,
      });
      if (!this.state.actionCapabilityService.isActionEnabled(validation.action)) {
        throw new Error('cross_chain_provider_temporarily_disabled');
      }
      const selectedAddress = this.state.keyringService.getSubstrateAddress(this.state.getAccountAddress());
      if (!capturedPair || this.state.keyringService.getPair(selectedAddress) !== capturedPair) {
        throw new Error('cross_chain_selected_account_changed');
      }
      assertCrossChainSignerCapability(capturedPair, !!isMobile);
      if (!expectedOriginFee.trim()) throw new Error('cross_chain_fee_confirmation_required');
      if (!expectedDestinationFee.trim()) throw new Error('cross_chain_destination_fee_confirmation_required');
      if (!expectedExecutionFingerprint.trim()) throw new Error('cross_chain_runtime_fingerprint_required');
      xcmAssetId = validation.xcmAssetId;
      execution = validation.execution;
      reviewedMinimum = validation.minimum;
    } catch (error) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: error instanceof Error ? error.message : String(error) }],
      };
    }

    const notify = this.state.subscriptionService.createSubscription<'pri(accounts.makeCrossChain)'>(id, port);
    const shown = this.untilShown(id, port);
    let subscribed = true;
    let told = false;
    // The record stays until the page has shown the outcome, as for makeTransfer.
    const callback = (response: BasicTxResponse): UntilShown => {
      if (subscribed && !told) notify(response);
      told = true;

      return shown;
    };
    const closeSubscription = () => {
      if (!subscribed) return;
      subscribed = false;
      port?.onDisconnect.removeListener?.(closeSubscription);
      this.cancelSubscription(id, port);
    };
    // Closing the popup stops the updates, not the send: the outcome is still tracked and recorded.
    port?.onDisconnect.addListener(closeSubscription);

    const params: MakeCrossChainProps = {
      assetId,
      xcmAssetId,
      execution,
      reviewedMinimum,
      originNet,
      destinationNet,
      amount,
      from,
      to,
      tokenBalance,
      callback,
      isMobile: !!isMobile,
      assetKey,
      routeId,
      routeProviderId,
      relayChain,
      expectedOriginFee,
      expectedDestinationFee,
      expectedExecutionFingerprint,
      capturedPair,
    };

    let response: BasicTxResponse;

    try {
      response = await makeCrossChain(params, this.state);
    } catch (ex) {
      const message = ex instanceof Error ? ex.message : String(ex);

      console.error('Cross-chain send failed');

      response = {
        status: false,
        // A refused resend shows the earlier extrinsic, which may already have moved the funds.
        ...(ex instanceof CrossChainPreviousSendUnresolvedError
          ? { outcome: 'unknown' as const, transactionHash: ex.transactionHash }
          : {}),
        errors: [{ code: TransferErrorCode.CROSSCHAIN_ERROR, message }],
      };
      callback(response);
    }

    setTimeout(closeSubscription, 500);

    return response;
  }

  public checkScamAddress(request: RequestCheckScam) {
    return this.state.scamService.checkScamAddress(request);
  }

  private async createMobileWallet({ address, meta }: RequestAddressCreate) {
    const selected = this.state.currentAccount;
    const selectedAddress = selected?.address;
    const revision = this.state.keyringService.currentAccountRevision;
    const assertCurrent = () => {
      if (this.state.currentAccount !== selected || this.state.currentAccount?.address !== selectedAddress ||
        this.state.keyringService.currentAccountRevision !== revision)
        throw new Error('Wallet selection changed during mobile import. Retry with the current wallet.');
    };
    await this.state.keyringService.saveAddress(address, meta, 'address', { assertCurrent });

    assertCurrent();
    await this.state.updateCurrentAccount({ address }, true, { assertCurrent: () => {} });
    return true;
  }

  private subscribeNetworkMap(id: string, port?: Port): Record<string, NetworkJson> {
    const cb = this.state.subscriptionService.createSubscription<'pri(networkMap.getSubscription)'>(id, port);

    const networkMapSubscription = this.state.networkService.networkMapStore
      .getSubject()
      .subscribe({ next: (rs) => cb(rs) });

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => networkMapSubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.networkService.networkMap;
  }

  private subscribeSelectedNetworks(id: string, port?: Port) {
    const cb = this.state.subscriptionService.createSubscription<'pri(selectedNetworks.getSubscription)'>(id, port);

    const selectedNetworksSubscription = this.state.networkService.selectedNetworksStore.getSubject().subscribe({
      next: (rs) => {
        const network = rs[this.state.currentAccount?.address ?? ''];

        if (network) cb(network);
      },
    });

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => selectedNetworksSubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));
  }

  async checkController(params: CheckControllerRequest): Promise<boolean> {
    const address = this.state.getCurrentAddress('westend');
    const stashAddress = await this.state.stakingService.getStashByController(params.address);

    if (stashAddress === '') return true;

    // Если для address существует stashAddress и он отличается от address, тогда address уже является контроллер аккаунтом
    const isValidController = this.state.isSameAddress(
      { address: stashAddress, ethereumAddress: stashAddress },
      { address, ethereumAddress: address }
    );

    return isValidController;
  }

  async getMyStakingInfo(params: StakingNetworkRequest): Promise<MyStakingInfoResponse> {
    const validators = await this.state.stakingService.getValidators(params.network);

    return this.state.stakingService.getMyStakingInfo(params.network, validators);
  }

  async makeStaking(request: MakeStakingRequest): Promise<BasicTxResponse> {
    const recoveryAction = isRecoveryStakingAction(request.type);
    this.assertNormalWalletUse(request.params.from, recoveryAction);
    this.assertNormalWalletUse(this.state.getAccountAddress(), recoveryAction);
    const { from } = request.params;

    this.state.keyringService.unlockPair(from);

    return await this.state.stakingService.makeStaking(request);
  }

  async makePool(request: MakePoolsRequest): Promise<BasicTxResponse> {
    this.assertNormalWalletUse(this.state.getAccountAddress(), isRecoveryPoolAction(request.type));
    if (!this.state.actionCapabilityService.isActionEnabled('polkaswap')) {
      return {
        status: false,
        errors: [
          { code: TransferErrorCode.UNSUPPORTED, message: 'Polkaswap liquidity actions are temporarily unavailable.' },
        ],
      };
    }
    if (!this.state.soraDisclaimerService.isAccepted()) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'Accept the Polkaswap risk disclaimer first.' }],
      };
    }

    const signing = this.state.poolsService.getLiquiditySigningCapability();
    if (!signing.available) {
      return {
        status: false,
        errors: [
          { code: TransferErrorCode.UNSUPPORTED, message: signing.reason ?? 'A signable SORA account is required.' },
        ],
      };
    }

    return this.state.poolsService.makePool(request);
  }

  async mutateDemeter(request: DemeterMutationRequest): Promise<BasicTxResponse> {
    this.assertNormalWalletUse(this.state.getAccountAddress(), isRecoveryDemeterAction(request.operation));
    if (!this.state.actionCapabilityService.isActionEnabled('demeter')) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'Demeter actions are temporarily unavailable.' }],
      };
    }

    const signing = this.state.poolsService.getDemeterSigningCapability();
    if (!signing.available) {
      return {
        status: false,
        errors: [
          { code: TransferErrorCode.UNSUPPORTED, message: signing.reason ?? 'A signable SORA account is required.' },
        ],
      };
    }

    return this.state.poolsService.mutateDemeter(request);
  }

  async getShareOfPool(params: GetShareOfPoolRequest): Promise<string> {
    return params.type === 'addLiquidity'
      ? await this.state.poolsService.getShareOfPoolByAddLiquidity(params)
      : this.state.poolsService.getShareOfPoolByRemoveLiquidity(params);
  }

  private async fetchBalance({
    address,
    bitcoinRecoveryScan,
    networks,
    bitcoinAddress,
    bitcoinTestnetAddress,
    ethereumAddress,
    solanaAddress,
    irohaAddress,
    walletEcosystem,
  }: FetchBalanceRequest): Promise<ResponseBalanceRequest[]> {
    const account = this.state.keyringService
      .getAllMainAccounts()
      .find(({ address: accountAddress }) => isSameString(accountAddress, address));
    const publicAccounts = account?.meta.universalWallet?.publicAccounts ?? [];
    const isUniversal = new Set(publicAccounts.map(({ ecosystem }) => ecosystem)).size > 1;

    if (bitcoinRecoveryScan) {
      // This request must not join a poll that started under the old preference.
      const selected = filterNetworksByEcosystem(this.state.networkService.networkMap, networks, ['bitcoin']);
      if (!account || selected.length !== 1) return [];
      const result = await this.state.balanceService.bitcoinBalanceService.fetchBalance({
        address: account.address,
        bitcoinAddress: account.meta.bitcoinAddress as string | undefined,
        bitcoinTestnetAddress: account.meta.bitcoinTestnetAddress as string | undefined,
        networks: selected,
      });
      await this.state.balanceService.publishBalance();
      return result;
    }

    if (isUniversal) {
      return this.state.balanceService.fetchBalance({
        address,
        bitcoinAddress: bitcoinAddress ?? (account?.meta.bitcoinAddress as string | undefined),
        bitcoinTestnetAddress: bitcoinTestnetAddress ?? (account?.meta.bitcoinTestnetAddress as string | undefined),
        bitcoinNetworks: filterNetworksByEcosystem(this.state.networkService.networkMap, networks, ['bitcoin']),
        ethereumAddress: ethereumAddress ?? account?.meta.ethereumAddress ?? '',
        evmNetworks: filterNetworksByEcosystem(this.state.networkService.networkMap, networks, ['ethereum']),
        irohaAddress: irohaAddress ?? (account?.meta.irohaAddress as string | undefined),
        irohaNetworks: filterNetworksByEcosystem(this.state.networkService.networkMap, networks, ['iroha']),
        solanaAddress: solanaAddress ?? (account?.meta.solanaAddress as string | undefined),
        solanaNetworks: filterNetworksByEcosystem(this.state.networkService.networkMap, networks, ['solana']),
        substrateNetworks: filterNetworksByEcosystem(this.state.networkService.networkMap, networks, [
          'substrate',
          'ethereumBased',
        ]),
        tonNetworks: filterNetworksByEcosystem(this.state.networkService.networkMap, networks, ['ton']),
        walletEcosystem,
      });
    }

    if (walletEcosystem === WalletEcosystem.Bitcoin) {
      return await this.state.balanceService.fetchBalance({
        address,
        bitcoinAddress,
        bitcoinTestnetAddress,
        bitcoinNetworks: filterNetworksByEcosystem(this.state.networkService.networkMap, networks, ['bitcoin']),
        ethereumAddress: ethereumAddress ?? '',
        walletEcosystem,
      });
    }

    if (walletEcosystem === WalletEcosystem.Ton) {
      const tonNetworks = filterNetworksByEcosystem(this.state.networkService.networkMap, networks, ['ton']);

      return await this.state.balanceService.fetchBalance({
        address,
        tonNetworks,
        ethereumAddress: ethereumAddress ?? '',
        walletEcosystem,
      });
    }

    if (walletEcosystem === WalletEcosystem.Solana) {
      const solanaNetworks = filterNetworksByEcosystem(this.state.networkService.networkMap, networks, ['solana']);

      return await this.state.balanceService.fetchBalance({
        address,
        solanaAddress,
        solanaNetworks,
        ethereumAddress: ethereumAddress ?? '',
        walletEcosystem,
      });
    }

    if (walletEcosystem === WalletEcosystem.Iroha) {
      const irohaNetworks = filterNetworksByEcosystem(this.state.networkService.networkMap, networks, ['iroha']);

      return await this.state.balanceService.fetchBalance({
        address,
        irohaAddress,
        irohaNetworks,
        ethereumAddress: ethereumAddress ?? '',
        walletEcosystem,
      });
    }

    const evmNetworks = filterNetworksByEcosystem(this.state.networkService.networkMap, networks, ['ethereum']);

    const substrateNetworks = filterNetworksByEcosystem(this.state.networkService.networkMap, networks, [
      'substrate',
      'ethereumBased',
    ]);

    return await this.state.balanceService.fetchBalance({
      address,
      evmNetworks,
      substrateNetworks,
      ethereumAddress: ethereumAddress ?? '',
      walletEcosystem,
    });
  }

  async connectWalletConnect({ uri }: RequestConnectWalletConnect): Promise<Record<string, string> | boolean> {
    return this.state.walletConnectService
      .connect(uri)
      .then(() => true)
      .catch((error) => {
        if ((error.message as string).includes(getInternalError('MISSING_OR_INVALID').message))
          return { message: 'walletConnect.pairingErrorMessage' };
        if (error.message === getInternalError('UNKNOWN_TYPE').message)
          return { message: 'walletConnect.relayNotSupported' };

        return { message: 'Unknown error' };
      });
  }

  private connectWCSubscribe(id: string, port?: chrome.runtime.Port): WalletConnectSessionRequest[] {
    const cb = this.state.subscriptionService.createSubscription<'pri(walletConnect.requests.connect.subscribe)'>(
      id,
      port
    );

    const subscription = this.state.requestService.connectWCSubject.subscribe(
      (requests: WalletConnectSessionRequest[]): void => cb(requests)
    );

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => subscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.requestService.allConnectWCRequests;
  }

  private async approveWalletConnectSession({
    accounts: selectedAccounts,
    id,
  }: RequestApproveConnectWalletSession): Promise<NotificationResponse> {
    selectedAccounts.forEach((address) => this.assertNormalWalletUse(address));
    const request = this.state.requestService.getConnectWCRequest(id);

    if (isProposalExpired(request.request.params)) {
      request.reject(new Error('The proposal has been expired'));

      return {
        message: 'walletConnect.notifications.sessionExpired.message',
        title: 'walletConnect.notifications.sessionExpired.title',
        status: false,
      };
    }

    const { id: wcId, params } = request.request;
    const { requiredNamespaces, optionalNamespaces } = params;

    const availableNamespaces: WcProposalNamespaces = {};

    const namespaces: WcSessionNamespaces = {};
    const chainInfoMap = this.state.networkService.networkMap;
    const requiredEntries = Object.entries(requiredNamespaces);
    const optionalEntries = Object.entries(optionalNamespaces);

    for (const [key, namespace] of requiredEntries) {
      if (isSupportWalletConnectNamespace(key)) {
        if (namespace.chains) {
          const unSupportChains = namespace.chains.filter((chain) => !isSupportWalletConnectChain(chain, chainInfoMap));

          if (unSupportChains.length) return this.refuseWalletConnectProposal(request, 'UNSUPPORTED_CHAINS');

          availableNamespaces[key] = namespace;
        }
      } else {
        return this.refuseWalletConnectProposal(request, 'UNSUPPORTED_NAMESPACE_KEY');
      }
    }

    for (const [key, namespace] of optionalEntries) {
      if (!isSupportWalletConnectNamespace(key)) continue;
      if (!namespace.chains) continue;

      const supportChains = namespace.chains.filter((chain) => isSupportWalletConnectChain(chain, chainInfoMap)) || [];

      const requiredNameSpace = availableNamespaces[key];
      const defaultChains: string[] = [];

      if (requiredNameSpace) {
        const chains = [...(requiredNameSpace.chains || defaultChains), ...(supportChains || defaultChains)];
        availableNamespaces[key] = {
          chains,
          events: requiredNameSpace.events,
          methods: requiredNameSpace.methods,
        };
      } else {
        if (supportChains.length) {
          availableNamespaces[key] = {
            chains: supportChains,
            events: namespace.events,
            methods: namespace.methods,
          };
        }
      }
    }

    // Current dApp SDKs send every namespace as optional, so a proposal can get here without a chain the wallet supports.
    const availableEntries = Object.entries(availableNamespaces);

    if (!availableEntries.length) return this.refuseWalletConnectProposal(request, 'UNSUPPORTED_CHAINS');

    for (const [key, namespace] of availableEntries) {
      if (!namespace.chains) continue;

      const accounts: string[] = [];

      const chains = uniqueStringArray(namespace.chains);
      const substrateAddress = this.state.keyringService.getSubstrateAddress(selectedAccounts[0]);

      chains.forEach((chain) => {
        if (key === WALLET_CONNECT_EIP155_NAMESPACE) accounts.push(`${chain}:${selectedAccounts[0]}`);
        else if (key === WALLET_CONNECT_POLKADOT_NAMESPACE) accounts.push(`${chain}:${substrateAddress}`);
      });

      namespaces[key] = {
        accounts,
        // The namespace's own methods, never another namespace's or an optional one the wallet does not answer (the
        // dApp's provider would send it here instead of answering it). A dApp's SDK refuses a session that leaves out
        // a required method, so those stay; the approval screen warned about them.
        methods: uniqueStringArray([...walletConnectNamespaceMethods(key), ...(requiredNamespaces[key]?.methods ?? [])]),
        events: namespace.events,
        chains: chains,
      };
    }

    const result: ResultApproveWalletConnectSession = {
      id: wcId,
      namespaces,
      relayProtocol: params.relays[0].protocol,
    };

    try {
      await this.state.walletConnectService.approveSession(result);
    } catch {
      // The page shows this. The error's own text can come from the relay or the dApp.
      return { message: '', title: 'walletConnect.walletConnectErrorAlertTitle', status: false };
    }

    request.resolve();

    return {
      message: '',
      title: 'walletConnect.notifications.sessionApproved.title',
      status: true,
    };
  }

  // Tells the dApp, which would otherwise wait for its proposal to expire. An expired proposal is only dropped: the SDK
  // no longer answers it.
  private async refuseWalletConnectProposal(
    request: RequestWalletConnectSession,
    reason: SdkErrorKey
  ): Promise<NotificationResponse> {
    if (!isProposalExpired(request.request.params))
      await this.state.walletConnectService.rejectSession(request.request.id, reason).catch(() => console.error('Could not refuse the WalletConnect proposal'));
    request.reject(new Error('Unsupported chain'));

    return {
      message: 'walletConnect.notifications.unsupportedProposal.message',
      title: 'walletConnect.notifications.unsupportedProposal.title',
      status: false,
    };
  }

  private async rejectWalletConnectSession({ id }: RequestRejectConnectWalletSession): Promise<boolean> {
    const request = this.state.requestService.getConnectWCRequest(id);

    const wcId = request.request.id;

    if (isProposalExpired(request.request.params)) {
      request.reject(new Error('The proposal has been expired'));

      return true;
    }

    await this.state.walletConnectService.rejectSession(wcId);
    request.reject(new Error('USER_REJECTED'));

    return true;
  }

  private subscribeWalletConnectSessions(id: string, port?: chrome.runtime.Port): WcSession[] {
    const cb = this.state.subscriptionService.createSubscription<'pri(walletConnect.session.subscribe)'>(id, port);

    const subscription = this.state.walletConnectService.sessionSubject.subscribe((rs) => {
      cb(rs);
    });

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => subscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.walletConnectService.sessions ?? [];
  }

  private async disconnectWalletConnectSession({ topic }: RequestDisconnectWalletConnectSession): Promise<boolean> {
    await this.state.walletConnectService.disconnect(topic);

    return true;
  }

  wcSigningSubscribe(id: string, port?: Port): WalletConnectTransactionRequest[] {
    const cb = this.state.subscriptionService.createSubscription<'pri(walletConnect.signing.requests.subscribe)'>(
      id,
      port
    );

    const requestSubscription = this.state.requestService.signWcSubject.subscribe(
      (requests: WalletConnectTransactionRequest[]): void => cb(requests)
    );

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => requestSubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.requestService.signWcSubject.value;
  }

  async wcRequestApprove(
    { address, approvalId }: RequestApproveWalletConnect,
    untilShown?: () => UntilShown
  ): Promise<boolean | BasicTxResponse> {
    this.assertNormalWalletUse(address);
    const resolvedSigner = this.state.keyringService.getEthereumAddress(this.state.keyringService.getSubstrateAddress(address));
    this.assertNormalWalletUse(resolvedSigner);
    const handler = this.state.requestService.evmRequestHandler;
    const request = handler.claimWCSignRequest(approvalId);
    try {
      const context = validateWalletConnectSigningContext(this.state, request.request);
      const assertCurrent = () => {
        this.state.keyringLockService?.lockIfExpired();
        if (handler.getSignWCRequest(approvalId) !== request) throw new Error('WalletConnect request was cancelled');
        validateWalletConnectSigningContext(this.state, request.request);
      };
      this.assertNormalWalletUse(address);
      const substrateAddress = this.state.keyringService.getSubstrateAddress(address);
      const ethereumAddress = this.state.keyringService.getEthereumAddress(substrateAddress);
      this.assertNormalWalletUse(ethereumAddress);
      if (ethereumAddress.toLowerCase() !== context.account.address.toLowerCase())
        throw new Error('WalletConnect request does not match the selected signer');
      if (context.account.isMobile) throw new Error('WalletConnect mobile signing is unavailable');
      if (await checkIfDenied(context.session.origin)) {
        assertCurrent();
        request.reject(new Error('WalletConnect requester is blocked'));
        throw new Error('WalletConnect requester is blocked');
      }
      // This queue holds only `eip155` requests, signed with the Ethereum key; Reject answers USER_REJECTED.
      await this.assertDappSigningAllowed('evm', request, 'USER_REJECTED');
      assertCurrent();
      const method = request.request.params.request.method;
      const params = request.request.params.request.params;
      const messageBytes =
        method === 'personal_sign' || method === 'eth_sign' ? evmMessageBytes(method, params) : undefined;
      const typed = method.startsWith('eth_signTypedData') ? evmTypedData(method, params) : undefined;
      const txData = method === EIP155_SIGNING_METHODS.ETH_SEND_TRANSACTION ? evmTransaction(params[0]) : undefined;
      const provider = this.state.getEvmApi(context.network.name)?.api;
      const assertProviderCurrent = () => {
        assertCurrent();
        if (this.state.getEvmApi(context.network.name)?.api !== provider)
          throw new Error('WalletConnect provider changed before approval');
      };
      if (txData) {
        if (!provider || (await provider.getNetwork()).chainId !== BigInt(context.network.chainId))
          throw new Error('WalletConnect provider does not match the reviewed network');
        assertProviderCurrent();
        const sent = await this.sendSiteEvmTransaction({
          provider,
          network: context.network,
          owner: ethereumAddress,
          txData,
          assertCurrent: assertProviderCurrent,
          markSubmitting: () => handler.markWCSubmitting(request),
          answerId: request.request.topic,
          request,
          untilShown,
        });

        if (sent !== true) return sent;
      } else {
        const { privateKey } = this.state.keyringService.accountExportPrivateKey({ address: ethereumAddress });

        const signer = new Wallet(privateKey);
        if (signer.address.toLowerCase() !== ethereumAddress.toLowerCase())
          throw new Error('Exported key does not match the WalletConnect account');
        const signature = await (typed
          ? signer.signTypedData(typed.domain, typed.types, typed.message)
          : signer.signMessage(messageBytes!));
        assertCurrent();
        request.resolve({ id: request.request.topic, payload: signature as HexString });
      }

      // The dApp already has the hash or signature, so nothing after this point may report a failure:
      // the user would retry and pay twice. Opening the linked keys again is only housekeeping, and a
      // linked key that still needs its own password (Account access) is left as it is.
      for (const linkedAddress of [substrateAddress, ethereumAddress]) {
        try {
          this.state.keyringService.unlockPair(linkedAddress);
        } catch {
          // Listed in Account access until the user unlocks it.
        }
      }

      return true;
    } finally {
      handler.releaseWCSignRequest(request);
    }
  }

  wcRequestReject({ approvalId }: RequestRejectWalletConnect) {
    return this.state.requestService.evmRequestHandler.rejectWCSignRequest(approvalId);
  }

  private WCNotSupportSubscribe(id: string, port?: chrome.runtime.Port): WalletConnectNotSupportRequest[] {
    const cb = this.state.subscriptionService.createSubscription<'pri(walletConnect.requests.notSupport.subscribe)'>(
      id,
      port
    );

    const subscription = this.state.requestService.notSupportWCSubject.subscribe(
      (requests: WalletConnectNotSupportRequest[]): void => cb(requests)
    );

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => subscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));

    return this.state.requestService.allNotSupportWCRequests;
  }

  // private approveWalletConnectNotSupport({ id }: RequestApproveWalletConnectNotSupport): boolean {
  //   const request = this.state.requestService.getNotSupportWCRequest(id);

  //   request.resolve();

  //   return true;
  // }

  private rejectWalletConnectNotSupport({ id }: RequestRejectWalletConnectNotSupport): boolean {
    const request = this.state.requestService.getNotSupportWCRequest(id);

    request.reject(new Error('USER_REJECTED'));

    return true;
  }

  private async walletConnectDappSubscribePairing(uri: string, id: string, port?: Port) {
    return this.state.walletConnectDappService.subscribePairing(uri, id, port);
  }

  private async walletConnectDappPairing(attemptId: string, port?: Port) {
    return this.state.walletConnectDappService.initPairing(attemptId, port);
  }

  private irohaConnectSubscribe(id: string, port?: Port): IrohaConnectSnapshot {
    return subscribeIrohaConnectState(this.state, id, port);
  }

  private get enabledIrohaConnectService() {
    return requireEnabledIrohaConnect(this.state.irohaConnectService);
  }

  async changeMasterPassword(request: RequestChangePassword): Promise<boolean> {
    return this.startingSession(async () => {
      const success = await this.state.keyringService.changeMasterPassword(request);
      if (success) this.state.keyringLockService.setExtensionAutoLockTimeout();
      return success;
    });
  }

  lockKeyring(skipCheck: boolean): boolean | Promise<boolean> {
    const starting = skipCheck ? undefined : this.sessionStart;
    if (starting) return this.lockAfterSessionStart(starting);
    if (!skipCheck && this.state.keyringLockService.lockTimerIsExist()) return false;

    this.state.keyringLockService.clearLockTimer();

    return this.state.keyringService.lockKeyring();
  }

  // Every wallet page asks for the non-forced lock when it opens (App.vue), to end a session that has no deadline. An
  // unlock or password change still starting its session has none yet, and the page must not end it: the lock applies
  // to what the start leaves, a session with its deadline or a locked wallet. A forced lock (Lock) ends it at once.
  private async lockAfterSessionStart(starting: Promise<void>): Promise<boolean> {
    // A start stuck that long is ended, as every start was before the lock waited for it.
    if (!(await settlesWithin(starting, SESSION_START_LOCK_WAIT_MS)) && this.sessionStart === starting) {
      this.sessionStart = undefined;
    }

    return this.lockKeyring(false);
  }

  // Runs an unlock's or password change's work from the accepted password to the session's deadline (or its failure).
  private async startingSession<T>(start: () => Promise<T>): Promise<T> {
    let settle!: () => void;
    const starting = new Promise<void>((resolve) => { settle = resolve; });

    this.sessionStart = starting;
    try {
      return await start();
    } finally {
      // Before the locks that wait for it resume: they see the session this start left, not the start.
      if (this.sessionStart === starting) this.sessionStart = undefined;
      settle();
    }
  }

  async unlockKeyring(request: RequestUnlockExtension): Promise<boolean | 'ton-recovery-required' | 'ton-storage-unavailable'> {
    const isSuccess = this.state.keyringService.unlockKeyring(request as RequestUnlockExtension);
    if (isSuccess) {
      // The deadline starts only once the stronger verifier is stored; a failed upgrade locks instead and extends nothing.
      await this.startingSession(async () => {
        await this.state.keyringService.waitForPasswordVerifierUpgrade();
        this.state.keyringLockService.setExtensionAutoLockTimeout();
      });
    }

    return isSuccess && this.state.keyringService.tonKeyring.hasStorageIssues
      ? 'ton-storage-unavailable'
      : isSuccess;
  }

  async handle<TMessageType extends MessageTypes>(
    id: string,
    type: TMessageType,
    request: RequestTypes[TMessageType],
    port?: Port
  ): Promise<ResponseType<TMessageType>> {
    this.state.keyringLockService?.lockIfExpired();
    // Reset retains live keys until storage succeeds, but another popup must
    // not use that recovery window to export, sign or mutate the wallet.
    if (this.state.keyringService.isResetting &&
      type !== 'pri(keyring.reset)' && type !== 'pri(app.port.ping)' && type !== 'pri(app.isReady)')
      throw new Error('Wallet reset is in progress');
    switch (type) {
      // App Management, networks
      case 'pri(app.port.ping)':
        return true;

      case 'pri(app.isReady)':
        return this.state.isReady();

      case 'pri(networkMap.upsert)':
        return this.upsertNetworkMap(request as NetworkMapEdit);

      case 'pri(networkMap.toggle.favorite)':
        return this.toggleNetworkFavorite(request as string | { networkName: string; address: string; favorite?: boolean });

      case 'pri(window.open)':
        return this.windowOpen(request as string);

      // keyring
      case 'pri(keyring.hasMasterPassword)':
        return this.state.keyringService.hasMasterPassword;

      case 'pri(keyring.hasAccounts)':
        return this.state.keyringService.hasAccounts;

      case 'pri(keyring.keyringIsLocked)':
        return this.state.keyringService.keyringIsLocked;

      case 'pri(keyring.subscribeLock)': {
        const notify = this.state.subscriptionService.createSubscription<'pri(keyring.subscribeLock)'>(id, port);
        const subscription = this.state.keyringService.lockSubject.subscribe(() => notify(true));
        this.state.subscriptionService.setUnsubscriptionHandle(id, () => subscription.unsubscribe(), port);
        port?.onDisconnect.addListener(() => this.cancelSubscription(id, port));
        return this.state.keyringService.keyringIsLocked;
      }

      case 'pri(keyring.changePassword)':
        return this.changeMasterPassword(request as RequestChangePassword);

      case 'pri(keyring.unlock)':
        return this.unlockKeyring(request as RequestUnlockExtension);

      case 'pri(keyring.lock)':
        return this.lockKeyring(request as boolean);

      // There is no message that returns the master password: it stays in the background.
      case 'pri(keyring.reset)':
        return this.state.keyringService.resetWallet(async () => {
          await this.hashi.prepareForWalletReset();
          await this.state.requestService.resetWallet();
          await this.state.tonConnectService?.resetWallet();
          await this.state.walletConnectDappService.resetWallet();
          await this.state.walletConnectService.resetWallet();
          await this.state.setCurrentAccount(null);
        });

      case 'pri(keyring.getAccessStatus)':
        return this.state.keyringService.getAccessStatus();

      case 'pri(keyring.getMigrationAccounts)':
        return this.state.keyringService.getMigrationAccounts();

      case 'pri(keyring.isNeedMigration)':
        return this.state.keyringService.isNeedMigration();

      case 'pri(keyring.deferLegacyPasswordMigration)':
        return this.state.keyringService.deferLegacyPasswordMigration();

      case 'pri(keyring.recoverAccountWithPassword)':
        return this.state.keyringService.recoverAccountWithPassword(request as RequestRecoverAccountWithPassword);

      case 'pri(keyring.recoverAccountWithPhrase)':
        return this.state.keyringService.recoverAccountWithPhrase(request as RequestRecoverAccountWithPhrase);

      case 'pri(keyring.getUniversalWalletMigrationSnapshot)':
        return this.state.keyringService.getUniversalWalletMigrationSnapshot();

      case 'pri(keyring.migrateMasterPassword)':
        return this.state.keyringService.keyringMigrateMasterPassword(request as RequestMigratePassword);

      case 'pri(keyring.export.mnemonic)':
        return this.state.keyringService.exportAccountMnemonic(request as RequestExportSeed);

      case 'pri(keyring.export.rowSeed)':
        return this.state.keyringService.accountExportRawSeed(request as RequestExportSeed);

      case 'pri(keyring.export.rawSeedAvailable)':
        return this.state.keyringService.accountRawSeedAvailable(request as RequestTypes['pri(keyring.export.rawSeedAvailable)']);

      case 'pri(keyring.generateMnemonic)':
        return this.state.keyringService.mnemonicGenerate(request as RequestGenerateMnemonic);

      case 'pri(keyring.mnemonicValidate)':
        return this.state.keyringService.mnemonicValidate(request as RequestValidateMnemonic);

      case 'pri(keyring.tonImportCandidates)':
        return this.tonImportCandidates(request as RequestTonImportCandidates);
      case 'pri(keyring.substratePasswordAccounts)':
        return this.substratePasswordAccounts(request as RequestSubstratePasswordAccounts);
      case 'pri(keyring.universalWalletPasswordDiscovery)':
        return this.universalWalletPasswordDiscovery(request as RequestUniversalWalletPasswordDiscovery);
      case 'pri(accounts.universalWalletPassword.status)':
        return this.universalWalletPasswordStatus(request as RequestUniversalWalletPasswordAccount);
      case 'pri(accounts.universalWalletPassword.addPath)':
        return this.state.keyringService.addUniversalWalletPasswordPath(request as RequestUniversalWalletPasswordPath);
      case 'pri(accounts.universalWalletPassword.switch)':
        return this.universalWalletPasswordSwitch(request as RequestUniversalWalletPasswordAccount);
      case 'pri(accounts.universalWalletPassword.checkWatched)':
        return this.state.keyringService.checkWatchedUniversalWalletAccounts(
          (request as RequestUniversalWalletPasswordAccount).address,
          balanceServiceFundsProbe(this.state.balanceService)
        );

      case 'pri(networkMap.getSubscription)':
        return this.subscribeNetworkMap(id, port);

      case 'pri(selectedNetworks.getSubscription)':
        return this.subscribeSelectedNetworks(id, port);

      // authorize
      case 'pri(authorize.approve)':
        return this.authorizeApprove(request as RequestAuthorizeApprove);

      case 'pri(authorize.list)':
        return this.getAuthList();

      case 'pri(authorize.remove)':
        return this.removeAuthorization(request as string);

      case 'pri(authorize.delete.request)':
        return this.deleteAuthRequest(request as string);

      case 'pri(authorize.cancel)':
        return this.cancelAuthRequest(request as string);

      case 'pri(authorize.requests)':
        return this.authorizeSubscribe(id, port);

      case 'pri(authorize.update)':
        return this.authorizeUpdate(request as RequestUpdateAuthorizedAccounts);

      // accounts
      case 'pri(accounts.create.mobile)':
        return this.createMobileWallet(request as RequestAddressCreate);

      case 'pri(accounts.validate.path)':
        return this.validateDerivationPath(request as DerivationPath);

      case 'pri(accounts.create)':
        return this.accountsCreate(request as RequestAccountCreateSuri);

      case 'pri(accounts.update.current)':
        return this.state.updateCurrentAccount(request as RequestUpdateCurrentAccount, false);

      case 'pri(accounts.update.currentNetwork)':
        return this.state.setActiveNetworks(request as string);

      case 'pri(accounts.update.meta)':
        return this.updatePairMeta(request as RequestUpdateMeta);

      case 'pri(accounts.export.json)':
        return this.exportJSON(request as RequestAccountExport);

      case 'pri(accounts.export.backup)':
        return this.exportBackupJSON(request as string);

      case 'pri(migrate.export.json)':
        return this.migrateExportJSON(request as string);

      case 'pri(accounts.forget)':
        return this.accountsForget(request as RequestAccountForget);

      case 'pri(accounts.recovery.list)':
        return new WalletRecoveryRecords().inventory();
      case 'pri(accounts.recovery.export)':
        return new WalletRecoveryRecords().export();
      case 'pri(accounts.deleted.list)':
        return this.state.keyringService.getDeletedWallets();

      case 'pri(accounts.deleted.restore)':
        return this.restoreDeletedWallet(request as RequestRestoreDeletedWallet);

      case 'pri(accounts.subscribe)':
        return this.accountsSubscribe(id, port);

      case 'pri(accounts.name)':
        return this.accountUpdateName(request as RequestAccountName);

      case 'pri(accounts.json.restore)':
        return this.jsonRestore(request as RequestJsonRestore);

      case 'pri(accounts.json.valid)':
        return this.jsonValid(request as RequestJsonRestore);

      case 'pri(accounts.validate)':
        return this.accountsValidatePassword(request as RequestAccountValidate);

      case 'pri(accounts.totalBalances)':
        return this.state.balanceService.getTotalBalances(request as RequestTotalBalances | null);

      case 'pri(accounts.portfolioHoldings)':
        // Read only, and only for a build that carries the dashboard (src/portfolio/dashboard/dashboardFlag.ts): a
        // release answers it like any message it does not know.
        if (process.env.FW_PORTFOLIO_DASHBOARD !== 'true') throw new Error(`Unable to handle message of type ${type}`);

        return this.state.balanceService.getPortfolioHoldings(request as RequestPortfolioHoldings | null);

      case 'pri(accounts.getHistory)':
        return this.state.historyService.fetchTonAssetsHistory(request as RequestGetHistory);

      /// Transfer, CrossChain, Sora Swap
      case 'pri(accounts.checkTransfer)':
        return this.checkTransfer(request as RequestCheckTransfer);

      case 'pri(accounts.makeTransfer)':
        return this.makeTransfer(id, request as RequestTransfer, port);

      case 'pri(accounts.checkEvmCancel)':
        return this.checkEvmCancel(request as RequestEvmCancelPreviousSend, this.untilShown(id, port));

      case 'pri(accounts.makeEvmCancel)':
        return this.makeEvmCancel(request as RequestEvmCancelPreviousSend, this.untilShown(id, port));

      case 'pri(accounts.outcomeShown)':
        return this.outcomeShown(request as string, port);

      case 'pri(accounts.checkCrossChain)':
        return this.checkCrossChain(request as RequestCheckCrossChain);

      case 'pri(accounts.makeCrossChain)':
        return this.makeCrossChain(id, request as RequestCrossChain, port);

      case 'pri(accounts.swapReceiptStatus)':
        return this.swapReceiptStatus(request as SwapReceiptRequest);

      case 'pri(accounts.checkSwap)':
        return this.checkSwap(request as RequestCheckSwap);

      case 'pri(accounts.makeSwap)':
        return apiSora.answering(this.untilShown(id, port), () => this.makeSwap(id, request as RequestSwap, port));

      case 'pri(policy.soraDisclaimer.status)':
        return this.state.soraDisclaimerService.status;

      case 'pri(policy.soraDisclaimer.accept)':
        return this.state.soraDisclaimerService.accept((request as { version: number }).version);

      case 'pri(security.legacyExposure.status)':
        return this.state.legacyExposureService.getStatus();

      case 'pri(security.legacyExposure.acknowledge)':
        return this.state.legacyExposureService.acknowledge();

      case 'pri(security.legacyExposure.update)':
        return this.state.legacyExposureService.update(request as RequestUpdateLegacyExposure);

      case 'pri(accounts.soraFees.subscribe)':
        return this.soraFeesSubscribe(id, port);

      case 'pri(hashi.assets)':
        return this.hashiAssets(request as RequestHashiAssets);

      case 'pri(hashi.quote)':
        return this.hashiQuote(request as RequestHashiQuote);

      case 'pri(hashi.send)':
        return this.hashiSend(request as RequestHashiTransfer);

      case 'pri(hashi.continueQuote)':
        return this.hashiContinueQuote(request as RequestHashiContinueQuote);

      case 'pri(hashi.continue)':
        return this.hashiContinue(request as RequestHashiContinue);

      case 'pri(hashi.transfers)':
        return this.hashiTransfers(request as RequestHashiTransfers);

      case 'pri(defi.polkamarkt.snapshot)':
        return this.getPolkamarktSnapshot(request as { marketId?: string });

      case 'pri(defi.polkamarkt.quote)':
        return this.getPolkamarktQuote(request as PolkamarktQuoteRequest);

      case 'pri(defi.polkamarkt.mutate)':
        return apiSora.answering(this.untilShown(id, port), () => this.mutatePolkamarkt(request as PolkamarktMutationRequest));

      case 'pri(accounts.checkScamAddress)':
        return this.checkScamAddress(request as RequestCheckScam);

      // staking
      case 'pri(staking.stakingParams)':
        return this.state.stakingService.getStakingParams(request as StakingParamsRequest);

      case 'pri(staking.checkController)':
        return this.checkController(request as CheckControllerRequest);

      case 'pri(staking.rewards)':
        return this.state.stakingService.getRewards(request as getRewardsRequest);

      case 'pri(staking.myStaking)':
        return this.getMyStakingInfo(request as StakingNetworkRequest);

      case 'pri(staking.makeStaking)':
        return apiSora.answering(this.untilShown(id, port), () => this.makeStaking(request as MakeStakingRequest));

      case 'pri(staking.getPayoutsFee)':
        return this.state.stakingService.getPayoutsFee(request as GetPayoutsFeeRequest);

      case 'pri(staking.getNominateNetworkFee)':
        return this.state.stakingService.getNominateNetworkFee(request as GetNominateNetworkFeeRequest);

      case 'pri(staking.getBondAndNominateNetworkFee)':
        return this.state.stakingService.getBondAndNominateNetworkFee(request as RequestBond);

      // pools
      case 'pri(pools.poolsParams)':
        return this.state.poolsService.getPoolsParams(request as PoolsParamsRequest);

      case 'pri(pools.makePool)':
        return apiSora.answering(this.untilShown(id, port), () => this.makePool(request as MakePoolsRequest));

      case 'pri(pools.shareOfPool)':
        return this.getShareOfPool(request as GetShareOfPoolRequest);

      case 'pri(pools.unsubscribePools)':
        return this.state.poolsService.unsubscribePools();

      case 'pri(pools.accountLiquidity)':
        return this.state.poolsService.accountLiquiditySubscribe(id, port);

      case 'pri(pools.getAmountValue)':
        return this.state.poolsService.getPoolAmountValue(request as DefaultPoolParams);

      case 'pri(pools.demeter.get)':
        return this.state.poolsService.getDemeterPools();

      case 'pri(pools.demeter.mutate)':
        return apiSora.answering(this.untilShown(id, port), () => this.mutateDemeter(request as DemeterMutationRequest));

      // price
      case 'pri(price.update.currency)':
        return this.updateCurrencySymbol(request as string);

      case 'pri(price.subscription)':
        return this.subscribePrice(id, port);

      case 'pri(price.getFiats)':
        return this.state.pricesService.getFiats();

      // metadata
      case 'pri(metadata.approve)':
        return this.metadataApprove(request as RequestMetadataApprove);

      case 'pri(metadata.reject)':
        return this.metadataReject(request as RequestMetadataReject);

      case 'pri(metadata.requests)':
        return this.metadataSubscribe(id, port);

      // tabs, tab
      case 'pri(tabs.update.activeTabsUrl)':
        return this.updateCurrentTabs(request as RequestActiveTabsUrlUpdate);

      case 'pri(tab.status)':
        return this.isTabAuthorize();

      // signing
      case 'pri(signing.approve)':
        return this.signingApprove(request as RequestSigningApprove, () => this.untilShown(id, port));

      case 'pri(signing.approve.signature)':
        return this.signingApproveSignature(request as RequestSigningApproveSignature);

      case 'pri(signing.cancel)':
        return this.signingCancel(request as RequestSigningCancel);

      case 'pri(signing.requests)':
        return this.signingSubscribe(id, port);

      case 'pri(signing.evmRequests)':
        return this.signingEvmSubscribe(id, port);

      case 'pri(signing.solanaRequests)':
        return this.signingSolanaSubscribe(id, port);

      case 'pri(signing.tonRequests)':
        return this.signingTonSubscribe(id, port);

      // TON Connect
      case 'pri(tonConnect.tonSwapWeb)': {
        if (IS_EXTENSION || port) throw new Error('Standalone wallet required');
        const rpc = request as TonSwapWebRequest;
        const { cancelId } = rpc;
        if (!cancelId) return handleTonSwapWeb(this.state.tonConnectService, rpc);
        if (typeof cancelId !== 'string' || cancelId.length !== 36 || this.pendingTonSwapWeb.has(cancelId))
          throw new Error('Invalid TONSWAP review identifier');

        const controller = new AbortController();
        this.pendingTonSwapWeb.set(cancelId, controller);
        try {
          return await handleTonSwapWeb(this.state.tonConnectService, rpc, controller.signal);
        } finally {
          this.pendingTonSwapWeb.delete(cancelId);
        }
      }

      case 'pri(tonConnect.cancelTonSwapWeb)': {
        if (IS_EXTENSION || port) throw new Error('Standalone wallet required');
        const controller = this.pendingTonSwapWeb.get(request as string);
        controller?.abort();

        return !!controller;
      }

      case 'pri(tonConnect.requests)':
        return this.tonConnectRequestsSubscribe(id, port);

      case 'pri(tonConnect.approve)': {
        const { id: requestId, address, network } = request as RequestTonConnectApprove;

        return this.state.tonConnectService.approveConnect(requestId, address, network);
      }

      case 'pri(tonConnect.reject)':
        return this.state.tonConnectService.rejectConnect((request as RequestTonConnectReject).id);

      case 'pri(tonConnect.sessions)':
        return this.tonConnectSessionsSubscribe(id, port);

      case 'pri(tonConnect.disconnect)':
        return this.state.tonConnectService.disconnectSession((request as RequestTonConnectDisconnect).origin);

      // google
      case 'pri(google.get.files)':
        return this.state.googleService.getFiles(request as RequestGoogleToken);

      case 'pri(google.verify.token)':
        return this.state.googleService.verifyToken(request as RequestGoogleToken);

      case 'pri(google.auth)':
        return this.state.googleService.authExtension(request as GoogleAuthTypes);

      case 'pri(google.get.file)':
        return this.state.googleService.getFile(request as GoogleFileId);

      case 'pri(google.create.file)':
        return this.state.googleService.createFile(request as ICreateFile);

      case 'pri(google.delete.file)':
        return this.state.googleService.deleteFile(request as GoogleFileId);

      // balance
      case 'pri(balance)':
        return this.state.balanceService.getBalance();

      case 'pri(balance.refresh)':
        return this.state.subscriptionService.refreshCurrentWallet({ force: true });

      case 'pri(fetch.evm.balance)':
        return this.fetchEvmBalance(request as FetchBalancePayload);

      case 'pri(balance.subscription)':
        return this.subscribeBalance(id, port);

      case 'pri(fetch.balance)':
        return this.fetchBalance(request as FetchBalanceRequest);

      case 'pri(asset.discovery.sweep)':
        return this.state.assetDiscoverySweepService.runIfDue({ force: true });

      //Wallet Connect
      case 'pri(walletConnect.connect)':
        return this.connectWalletConnect(request as RequestConnectWalletConnect);

      case 'pri(walletConnect.requests.connect.subscribe)':
        return this.connectWCSubscribe(id, port);

      case 'pri(walletConnect.session.approve)':
        return this.approveWalletConnectSession(request as RequestApproveConnectWalletSession);

      case 'pri(walletConnect.session.reject)':
        return this.rejectWalletConnectSession(request as RequestRejectConnectWalletSession);

      case 'pri(walletConnect.session.subscribe)':
        return this.subscribeWalletConnectSessions(id, port);

      case 'pri(walletConnect.session.disconnect)':
        return this.disconnectWalletConnectSession(request as RequestDisconnectWalletConnectSession);

      case 'pri(walletConnect.request.approve)':
        return this.wcRequestApprove(request as RequestApproveWalletConnect, () => this.untilShown(id, port));

      case 'pri(walletConnect.request.reject)':
        return this.wcRequestReject(request as RequestRejectWalletConnect);

      case 'pri(walletConnect.signing.requests.subscribe)':
        return this.wcSigningSubscribe(id, port);

      // Not support
      case 'pri(walletConnect.requests.notSupport.subscribe)':
        return this.WCNotSupportSubscribe(id, port);

      case 'pri(walletConnect.notSupport.reject)':
        return this.rejectWalletConnectNotSupport(request as RequestRejectWalletConnectNotSupport);

      // WalletConnect mobilewallet
      case 'pri(walletConnect.app.subscribePairing)':
        return this.walletConnectDappSubscribePairing(request as string, id, port);

      case 'pri(walletConnect.app.pairing)':
        return this.walletConnectDappPairing(request as string, port);

      case 'pri(walletConnect.app.cancelPairing)':
        return this.state.walletConnectDappService.abortPairingAttempt(request as string, port);

      // IrohaConnect wallet relay
      case 'pri(irohaConnect.connect)':
        return this.enabledIrohaConnectService.connect((request as IrohaConnectStartRequest).uri);

      case 'pri(irohaConnect.subscribe)':
        return this.irohaConnectSubscribe(id, port);

      case 'pri(irohaConnect.session.approve)':
        return this.enabledIrohaConnectService.approveSession((request as IrohaConnectAccountRequest).accountId);

      case 'pri(irohaConnect.session.reject)':
        return this.enabledIrohaConnectService.rejectSession();

      case 'pri(irohaConnect.request.approve)':
        return this.enabledIrohaConnectService.approveRequest((request as IrohaConnectPendingRequest).requestId);

      case 'pri(irohaConnect.request.reject)':
        return this.enabledIrohaConnectService.rejectRequest((request as IrohaConnectPendingRequest).requestId);

      case 'pri(irohaConnect.disconnect)':
        return this.enabledIrohaConnectService.disconnect();

      case 'pri(irohaConnect.error.clear)':
        return this.enabledIrohaConnectService.clearError();

      // OnBoarding
      case 'pri(onboarding.getStories)':
        return this.state.onboardingService.getStories(request as string);

      case 'pri(onboarding.setComplete)':
        return this.state.onboardingService.setComplete();

      case 'pri(onboarding.isRequired)':
        return this.state.onboardingService.isRequired;

      // Nfts
      case 'pri(nft.subscribe)':
        return this.state.nftService.nftSubscribe(id, port);

      case 'pri(nft.fetch)':
        return this.state.nftService.fetchNfts(request as string);

      case 'pri(nft.send)':
        return this.state.nftService.sendNft(request as RequestNftTransfer, this.untilShown(id, port));

      case 'pri(nft.checkSend)':
        return this.state.nftService.checkSend(request as NftTx);

      case 'pri(nft.fetchNftsForContract)':
        return this.state.nftService.availableNftsForContract(request as AvailableNftPayload);

      case 'pri(nft.settings.get)':
        return this.state.nftService.getSettings(request as string);

      case 'pri(nft.settings)':
        return this.state.nftService.changeSettings(request as RequestSettingsChangePayload);

      // popup
      case 'pri(popup.getIds)':
        return this.state.requestService.popupHandler.popup;

      default:
        throw new Error(`Unable to handle message of type ${type}`);
    }
  }
}
