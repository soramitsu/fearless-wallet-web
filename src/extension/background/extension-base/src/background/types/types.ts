import { type TonProviderRouter } from '@extension-base/services/ton-provider';
import { type WordCount } from '../../services';
import type { TonConnectNetwork } from '@/util/tonConnect/device';
import type { HashiTransferRecords } from '@/hashi/types';
import type { NftSendTx, NftSettings } from '@extension-base/services/nft-service/types';
import type { SubjectInfo } from '@subwallet/ui-keyring/observable/types';
import type { ScamInfo } from '@extension-base/services/scam-service/types';
import type { JsonRpcProvider, WebSocketProvider } from 'ethers';
import type { CurrentAccountState } from '@extension-base/stores/CurrentAccountStore';
import type { UserType } from '@extension-base/services/onboarding-service/types';
import type { NETWORK_STATUS } from '@extension-base/api/types/networks';
import type MetadataStore from '@extension-base/stores/Metadata';
import type { ProviderInterface } from '@polkadot/rpc-provider/types';
import type { WsProvider } from '@polkadot/rpc-provider';
import type { ApiPromise } from '@polkadot/api';
import type { HexString } from '@polkadot/util/types';
import type { KeyringPair$Json, KeyringPair, KeypairType as SubwalletKeypairType } from '@subwallet/keyring/types';
import type { FWKeyringMeta, NetworkJson, PriceProvider } from '@extension-base/types';
import type { SubstratePasswordRule } from '@extension-base/services/keyring-service/SubstratePassword';
import type { RequestSignatures } from '@extension-base/background/types/messages';
import type { TypeRegistry } from '@polkadot/types';
import type { SignerPayloadJSON, SignerPayloadRaw } from '@polkadot/types/types';
import type { BalanceItem, NetworkScanState } from '@extension-base/api/evm/types';
import type { MetadataDef, ProviderList, ProviderMeta } from '@polkadot/extension-inject/types';
import type {
  NetworkName,
  WalletAddress,
  AssetName,
  ChangeWalletBalance,
  RelayChainName,
  BuyProvider,
  MarketType,
  SwapOptions,
  WalletEcosystem,
} from '@/interfaces';
import type { WarningValueName } from '@/consts/messages';
import type { AssetDiscoveryProgress, AssetDiscoverySweepState } from '@extension-base/services/asset-discovery-service';
import type { EvmTokenDiscoveryState } from '@extension-base/services/evm-token-discovery';
import type { CrossChainRouteProviderId } from '@/cross-chain/reviewedRoutes';
import type { CrossChainSendRecords } from '@/cross-chain/sendLedger';
import type { ActionCapabilityConfig } from '@extension-base/services/action-capability-service';
import type { SendKillSwitchState } from '@/util/sendKillSwitch';
import type { DappSigningKillSwitchState } from '@/util/dappSigningKillSwitch';
import type { TonImportChoice } from '@/util/tonKeyring';
import type { UniversalWalletFunds, UniversalWalletPasswordNetwork } from '@/util/universalWalletPassphrase';
import type { BitcoinPendingSend } from '@extension-base/api/bitcoin/pendingSends';
import type { SolanaPendingSend } from '@extension-base/api/solana/pendingSends';
import type { EvmInDoubtSend } from '@extension-base/api/evm/inDoubtSends';
import type { TonPendingSends } from '@extension-base/api/ton/pendingSends';
import type { IrohaPendingSends } from '@extension-base/api/iroha/pendingSends';
import type { SigningRequestKind } from '@extension-base/services/request-service/signingRequestId';
import type {
  SubstrateNetworkSnapshot,
  SubstrateSigningContext,
} from '@extension-base/services/request-service/handlers/substrateSigningContext';
import type { BitcoinRecipientType } from '@/util/bitcoin';
import type { LegacyExposureRecord } from '@extension-base/services/legacy-exposure-service';
import type { SoraDisclaimerAcceptance } from '@/defi/soraDisclaimer';
import type { SoraSubmissionProgress } from '@/sora/submission';
import { type FinalEncryptedStructure as SoraFinalEncryptedStructure } from '@/sora/cosigner';

type KeysWithDefinedValues<T> = {
  [K in keyof T]: T[K] extends undefined ? never : K;
}[keyof T];

type NoUndefinedValues<T> = {
  [K in KeysWithDefinedValues<T>]: T[K];
};

type IsNull<T, K extends keyof T> = { [K1 in Exclude<keyof T, K>]: T[K1] } & T[K] extends null ? K : never;

type NullKeys<T> = { [K in keyof T]: IsNull<T, K> }[keyof T];

export type Port = chrome.runtime.Port;

export interface AccountJson extends FWKeyringMeta {
  address: string;
  ethereumAddress: string;
  bitcoinAddress?: string;
  bitcoinTestnetAddress?: string;
  irohaAddress?: string;
  irohaPublicKeyHex?: string;
  genesisHash?: string | null;
  network?: string;
  active?: boolean;
  name: string;
  suri?: string;
  type?: SubwalletKeypairType;
  haveEntropy?: boolean;
  whenCreated?: number;

  //mobile properties
  isMobile?: boolean;
  wcTopic?: string;
  chains?: string[];
}

export interface ApproveAuthRequest {
  id: string;
  accounts: string[];
}

export interface AuthorizeRequest {
  id: string;
  request: RequestAuthorizeTab;
  url: string;
  accountAuthType: AccountAuthType;
}

export interface ServiceInfo {
  networkMap: Record<string, NetworkJson>;
  apiMap: ApiMap;
  isLock?: boolean;
  currentAccountInfo: CurrentAccountState;
}

export interface MetadataRequest {
  id: string;
  request: MetadataDef;
  url: string;
}

export type AccountAuthType = 'substrate' | 'evm' | 'solana' | 'iroha' | 'both' | 'all';

export interface SigningRequest {
  account: AccountJson;
  network?: SubstrateNetworkSnapshot;
  /** The call as the wallet's own runtime decodes it, with every cross-chain transfer in it. */
  callReview?: import('@extension-base/services/request-service/handlers/substrateCallReview').SubstrateCallReview;
  id: string;
  request: Pick<RequestSign, 'payload'>;
  url: string;
}

export interface MobileSigningRequest {
  id: string;
  request: SignerPayloadRaw;
}

export interface MobileSignRequest extends Resolver<ResponseSigning> {
  id: string;
  request: SignerPayloadRaw;
}

export type RequestSigningSubscribe = null;

export interface RequestAddressCreate {
  address: string;
  meta: FWKeyringMeta;
}

export interface FetchBalanceRequest {
  bitcoinRecoveryScan?: boolean;
  address: string;
  ethereumAddress?: string;
  bitcoinAddress?: string;
  bitcoinTestnetAddress?: string;
  solanaAddress?: string;
  irohaAddress?: string;
  irohaPublicKeyHex?: string;
  networks: NetworkName[];
  walletEcosystem: WalletEcosystem;
}

export interface ResponseBalanceRequest {
  bitcoinRecoveryIncluded?: boolean;
  network: NetworkName;
  balance: string;
  assetId: string;
}

export interface SubscribeBalanceRequest {
  id: string;
  port: Port;
}

export type ConnectedTabsUrlResponse = string[];

export type NetWorkGroup =
  | 'RELAY_CHAIN'
  | 'POLKADOT_PARACHAIN'
  | 'KUSAMA_PARACHAIN'
  | 'MAIN_NET'
  | 'TEST_NET'
  | 'UNKNOWN';

export interface DisableNetworkResponse {
  success: boolean;
  activeNetworkCount?: number;
}

export interface RequestCurrentAccountAddress {
  address: string;
}

export type MessageTypes = keyof RequestSignatures;

// Requests
export interface DecryptForCosignerData {
  address: string;
  encryptorPublicKey: Uint8Array;
  data: FinalEncryptedStructure;
}

export interface Cosigners {
  [name: string]: string;
}

export interface EncryptByCosignerData {
  address: string;
  data: string;
  cosigners: Cosigners;
}

export type FinalEncryptedStructure = SoraFinalEncryptedStructure;

export type RequestTypes = {
  [MessageType in MessageTypes]: RequestSignatures[MessageType][0];
};

export type MessageTypesWithNullRequest = NullKeys<RequestTypes>;

export interface TransportRequestMessage<TMessageType extends MessageTypes> {
  id: string;
  message: TMessageType;
  origin: string;
  request: RequestTypes[TMessageType];
}

export interface RequestAuthorizeTab {
  origin: string;
  accountAuthType?: AccountAuthType;
  allowedAccounts?: string[];
  reConfirm?: boolean;
}

export interface RequestAuthorizeApprove {
  id: string;
  authorizedAccounts: string[];
}

export type AuthType = 'substrate' | 'evm' | 'solana' | 'iroha';
export interface RequestUpdateAuthorizedAccounts {
  url: string;
  authorizedAccounts: string[];
  authType: AuthType;
}

export interface RequestMetadataApprove {
  id: string;
}

export interface RequestMetadataReject {
  id: string;
}

export interface RequestAccountCreateSuri {
  requireFreshGeneration?: boolean;
  suri: string;
  type?: SubwalletKeypairType;
  meta: FWKeyringMeta;
  walletEcosystem: WalletEcosystem;
  /** TON imports: the address picked on the import screen and the derivation that opens it. */
  tonImport?: TonImportChoice;
  /** Mnemonic imports: how the Substrate path password is read (SubstratePassword.ts). New words ignore it. */
  substratePasswordRule?: SubstratePasswordRule;
}

export interface RequestTonImportCandidates {
  mnemonic: string;
}

export interface RequestSubstratePasswordAccounts {
  suri: string;
  type?: SubwalletKeypairType;
}

/** One Substrate account a typed phrase and path open; `inWallet` marks one already in the wallet list. */
export interface SubstratePasswordAccountInfo {
  rule: SubstratePasswordRule;
  address: string;
  inWallet?: boolean;
}

/** What the network says about a TON address; `unknown` when it could not be checked. */
export type TonAddressActivity = 'active' | 'empty' | 'unknown';

/** One TON address a typed phrase can open. `balance` is in TON and present only after a successful lookup;
 * `inWallet` marks an address that is already one of the wallet's TON accounts. */
export interface TonImportCandidateInfo extends TonImportChoice {
  activity: TonAddressActivity;
  balance?: string;
  inWallet?: boolean;
}

export interface BalanceJson {
  /** Primary wallet address for background snapshots. Local updates can omit it. */
  accountAddress?: string;
  reset?: boolean;
  details: TokenGroup[];
  scanStates?: Record<NetworkName, NetworkScanState>;
  /** How far the search of every network for the wallets' tokens is (AssetDiscoverySweepService). */
  discovery?: AssetDiscoveryProgress;
}

export interface RequestMobileSign {
  id: string;
}

export type TokenPrice = Record<string, number>;

export interface BasePriceJson {
  tokenPriceMap: TokenPrice;
  tokenPriceChange: TokenPrice;
}

export interface PriceJson extends BasePriceJson {
  ready?: boolean;
  fiat: string;
}

export enum TransferErrorCode {
  TRANSFER_ERROR = 'transferError',
  CROSSCHAIN_ERROR = 'crossChainError',
  SWAP_ERROR = 'swapError',
  BOND_ERROR = 'bondError',
  BONDEXTRA_ERROR = 'bondExtraError',
  ADD_LIQUIDITY_ERROR = 'addLiquidityError',
  REMOVE_LIQUIDITY_ERROR = 'removeLiquidityError',
  UNBOND_ERROR = 'unbondError',
  REBOND_ERROR = 'rebondError',
  REDEEM_ERROR = 'redeemError',
  SET_CONTROLLER_ERROR = 'setControllerError',
  NOMINATE_ERROR = 'nominateError',
  SET_PAYEE_ERROR = 'setPayeeError',
  PAYOUT_REWARDS_ERROR = 'payoutRewardsError',
  UNSUPPORTED = 'unsupported',
}

export enum BasicTxErrorCode {
  INVALID_PARAM = 'invalidParam',
  KEYRING_ERROR = 'keyringError',
  BALANCE_TO_LOW = 'balanceTooLow',
  INVALID_PASSWORD = 'invalidPassword',
}

export interface BasicTxResponse {
  passwordError?: string | null;
  status?: boolean;
  errors?: BasicTxError[];
  outcome?: 'unknown';
  transactionHash?: string;
}

export interface PrepareExternalRequest {
  id: string;
}

export type TxErrorCode = TransferErrorCode | BasicTxErrorCode;

export type BasicTxError = {
  code?: TxErrorCode;
  data?: object;
  message: string;
};

export interface ApiProps {
  api?: ApiPromise;
  provider?: WsProvider;
  apiStatus: NETWORK_STATUS;
  apiRetry: number;
  nodeIndex: number;
  isEthereum: boolean;
}

export interface EvmApiProps {
  api?: EvmProvider;
  apiRetry?: number;
  nodeIndex?: number;
  timeout: Record<string, number>;
}

export interface TonApiProps {
  api: TonProviderRouter;
  nodeIndex?: number;
  apiStatus: NETWORK_STATUS;
}

export type FetchBalancePayload = {
  networks?: NetworkName[];
  address?: string;
  ethereumAddress?: string;
  assetId?: string;
  force?: boolean;
};

export type BaseRequestSign = object;

/** A JSON-safe snapshot of the reviewed TON payment. All fields are compared again before signing. */
export interface TonTransferPlan {
  tonSender?: string;
  networkKey: string;
  from: string;
  account: string;
  to: string;
  assetId: string;
  nativeId: string;
  kind: 'native' | 'jetton';
  wallet: string | null;
  precision: number;
  amount: string;
  units: string;
  fee: string;
  /** The text comment sent with the payment, or an empty string for none. */
  tonMemo: string;
}

export interface RequestCheckTransfer extends BaseRequestSign {
  approvedEvmAsset?: import('@extension-base/api/evm/assetReview').EvmAssetReview;
  tonTransferPlan?: TonTransferPlan;
  /** The TON address reviewed for a universal wallet whose primary address is on a different chain. */
  tonSender?: string;
  /** The text comment to send with a TON payment. */
  tonMemo?: string;
  approvedMaxFee?: string;
  sendMax?: boolean;
  networkKey: NetworkName;
  from: string;
  to: string;
  assetId: string;
  relayChain?: RelayChainName;
  amount?: string;
  bitcoinFeeRateSatPerVbyte?: number;
  bitcoinFeeTargetBlocks?: number;
  bitcoinIncludeUnconfirmed?: boolean;
  bitcoinIncludeWrapped?: boolean;
  bitcoinMaxInputs?: number;
  bitcoinSelectedOutpoints?: Array<{
    txid: string;
    vout: number;
  }>;
  /** Priority fee quoted on the Send screen; the send never pays more. */
  solanaComputeUnitPriceMicroLamports?: number;
  solanaTokenPlan?: SolanaTokenPlan;
}

export interface RequestCheckCrossChain extends BaseRequestSign {
  originNet: NetworkName;
  destinationNet: NetworkName;
  from: string;
  to: string;
  assetId: string;
  assetKey: string;
  routeId: string;
  routeProviderId: CrossChainRouteProviderId;
  relayChain?: RelayChainName;
  amount?: string;
  expectedOriginFee?: string;
  expectedDestinationFee?: string;
  expectedExecutionFingerprint?: string;
  /** Single-use token from the quote being confirmed; required to send. */
  quoteToken?: string;
}

export interface ResponseBitcoinTransferQuote {
  includesWrapped?: boolean;
  /** Unconfirmed incoming BTC that becomes spendable once confirmed. */
  awaitingConfirmation: string;
  fee: string;
  feeRateSatPerVbyte: number;
  maxSendable: string;
  /** An earlier send's broadcast outcome is still unknown; its coins are reused. */
  pendingPreviousSend: boolean;
  /**
   * The latest earlier send whose outcome is not settled: waiting in the
   * mempool (no new send until it confirms) or unknown (its coins are reused).
   */
  previousSend?: {
    amount?: string;
    inMempool: boolean;
    recipient?: string;
    txid: string;
  };
  recipientType?: BitcoinRecipientType;
  spendable: string;
  unavailableReason?: string;
  vsize?: number;
}

export interface SolanaTokenPlan {
  owner: string;
  decimals: number;
  destinationOwner: string;
  mint: string;
  program: string;
  recipient: string;
  destination: string;
  /** Decimal display amounts. Recomputed from live accounts before signing. */
  debits: { address: string; amount: string }[];
}

export interface ResponseSolanaTransferQuote {
  tokenPlan?: SolanaTokenPlan;
  tokenSourceLimitReached?: boolean;
  /** One-time deposit that creates the recipient's token account, in SOL. */
  accountCreationDeposit: string;
  baseFee: string;
  computeUnitLimit: number;
  computeUnitPriceMicroLamports: number;
  /** Largest amount of the selected asset this account can send. */
  maxSendable: string;
  priorityFee: string;
  /** Sends straight into an existing token account the user pasted. */
  recipientIsTokenAccount: boolean;
  unavailableReason?: string;
}

export interface ResponseCheckTransfer {
  tonTransferPlan?: TonTransferPlan;
  /** The recipient credits payments only by their memo, and this one has none. */
  tonMemoRequired?: boolean;
  estimateFee?: string;
  maxAmount?: string;
  destEstimateFee: '0';
  errors?: BasicTxError[];
  bitcoin?: ResponseBitcoinTransferQuote;
  solana?: ResponseSolanaTransferQuote;
}

/**
 * Cancels the account's EVM send on the network whose outcome is unknown (`api/evm/inDoubtSends.ts`). Only the account
 * and the network: the background signs the cancel of its own record, never a hash or a call from the page.
 */
export interface RequestEvmCancelPreviousSend {
  /** The EVM account. */
  address: string;
  networkKey: NetworkName;
  /** The fee the user approved for the cancel, in the native coin. Required to cancel; not read by the quote. */
  approvedMaxFee?: string;
}

/** The most the cancel would pay in network fees, in the native coin, or why there is none to sign. */
export interface ResponseCheckEvmCancel {
  fee?: string;
  errors: BasicTxError[];
  /** The earlier send whose outcome the network cannot say, for the user to look up. */
  outcome?: 'unknown';
  transactionHash?: string;
}

export interface ResponseCheckCrossChain {
  estimateFee?: string;
  destEstimateFee?: string;
  minimum?: string;
  executionFingerprint?: string;
  quoteToken?: string;
  errors?: BasicTxError[];
}

export interface RequestCheckScam {
  address: string;
  network: NetworkName;
}

export interface ResponseCheckScam {
  value: boolean;
  info?: ScamInfo;
}

export interface RequestCheckSwap extends BaseRequestSign {
  network: string;
  amountA: string;
  amountB: string;
  assetAId: string;
  assetBId: string;
  slippage: number;
  symbolA: string;
  symbolB: string;
  isExchangeB: boolean;
  marketType: MarketType;
}

export interface ResponseCheckSwap {
  errors?: Array<BasicTxError>;
  swapOptions?: SwapOptions;
  amountA: string;
  amountB: string;
  AToB: string;
  BToA: string;
  networkFee?: string;
  minMaxValue: string;
  route: string;
}

export type ActivityRequestSign<T extends BaseRequestSign> = T & {
  isMobile: boolean;
};

export type SwapProgress = 'quote' | 'fee' | 'balances' | 'signing' | SoraSubmissionProgress;

export interface ResponseMakeSwap extends BasicTxResponse {
  swapReceiptGenesis?: string;
  previousSwap?: 'pending' | 'review';
  status: boolean;
}

export type ExternalRequestSign<T extends BaseRequestSign> = Omit<T, 'password'>;

export interface RequestSwap extends ActivityRequestSign<RequestCheckSwap>, Pick<SwapOptions, 'assetA' | 'assetB'> {
  walletAddress: string;
  approvedMaxFee: string;
  disclaimerAccepted: boolean;
  feeSymbol?: string;
}

export type RequestTransfer = ActivityRequestSign<RequestCheckTransfer>;

export type RequestCrossChain = ActivityRequestSign<RequestCheckCrossChain>;
export type RequestNftTransfer = ActivityRequestSign<NftSendTx>;
export type ResponseNftTransfer = {
  outcome?: 'unknown';
  transactionHash?: string;
  errors: Array<BasicTxError>;
  hash?: string;
  status: boolean;
};

export enum ExternalRequestPromiseStatus {
  PENDING,
  REJECTED,
  FAILED,
  COMPLETED,
}

export interface ResponseExportPrivateKey {
  privateKey: string;
  publicKey: string;
}

export interface RequestAccountForget {
  address: string;
  type: 'native' | 'mobile';
}

export interface RequestUpdateMeta {
  address: string;
  meta: FWKeyringMeta;
}

export interface RequestAccountName {
  address: string;
  name: string;
  walletEcosystem: WalletEcosystem;
}

export interface RequestAccountValidate {
  password: string;
}

export interface RequestGetHistory {
  includeStatus?: boolean;
  address?: string;
  network: NetworkName;
}

export interface RequestUpdateCurrentAccount {
  address: string;
  walletEcosystem?: WalletEcosystem;
}

export interface RequestAccountExport {
  address: string;
  password: string;
  network?: string;
}

export interface ResponseAccountExport {
  json: KeyringPair$Json;
}

export interface RequestChangePassword {
  newPassword: string;
  oldPassword?: string;
}

export interface RequestUnlockExtension {
  password: string;
}

export interface RequestMigratePassword {
  address: string;
  password: string;
}

/** One account still encrypted with its own pre-2.7.1 password. Plain data, safe to message. */
export interface LegacyPasswordAccountSummary {
  address: string;
  name: string;
  type: SubwalletKeypairType;
  walletEcosystem: WalletEcosystem;
  isEthereum: boolean;
  /** The Substrate account this EVM account belongs to. */
  linkedParentAddress?: string;
  linkedParentName?: string;
  ethereumAddress?: string;
  whenCreated?: number;
}

export type AccountAccessIssueKind = 'legacy_account_password' | 'previous_master_password';

/** An account whose stored key does not open with the master password. It stays in the wallet:
 * balances and receive work, signing and export wait until it is unlocked. */
export interface AccountAccessIssue {
  address: string;
  walletEcosystem: WalletEcosystem;
  kind: AccountAccessIssueKind;
  name: string;
  linkedParentAddress?: string;
  /** Legacy accounts only: their original encrypted JSON, still under its old password. */
  canDownloadEncryptedBackup: boolean;
}

export interface StorageRecoveryAccount {
  address: string;
  name: string;
  walletEcosystem: WalletEcosystem;
}

export interface AccountAccessStatus {
  /** Web password migration could not commit; only read/export operations are available. */
  storageRecoveryOnly?: boolean;
  storageRecoveryAccounts?: StorageRecoveryAccount[];
  hasMasterPassword: boolean;
  mustCreateMasterPassword: boolean;
  /** Show the per-account password prompt now. Same value as `pri(keyring.isNeedMigration)`. */
  promptPending: boolean;
  deferred: boolean;
  issues: AccountAccessIssue[];
  /** The background check of TON phrases after the last unlock has finished. */
  scanComplete: boolean;
}

export interface RequestRecoverAccountWithPassword {
  address: string;
  walletEcosystem: WalletEcosystem;
  password: string;
}

export interface ResponseRecoverAccountWithPassword {
  ok: boolean;
  code?: 'wrong_password' | 'locked' | 'not_found' | 'storage_failed' | 'previous_password_required';
}

export interface RequestRecoverAccountWithPhrase {
  address: string;
  walletEcosystem: WalletEcosystem;
  phrase: string;
  derivationPath?: string;
}

export interface ResponseRecoverAccountWithPhrase {
  ok: boolean;
  code?: 'phrase_mismatch' | 'locked' | 'not_found' | 'storage_failed';
}

/** A phrase about to be imported: its no-password Universal Wallet addresses are checked for funds. */
export interface RequestUniversalWalletPasswordDiscovery {
  skipLegacyIroha?: boolean;
  mnemonic: string;
}

export interface UniversalWalletPasswordDiscoveryItem {
  network: UniversalWalletPasswordNetwork;
  address: string;
  funds: UniversalWalletFunds;
}

export interface RequestUniversalWalletPasswordAccount {
  address: string;
}

/** One account a password wallet still shows at the address its recovery words alone open. */
export interface UniversalWalletPasswordRow {
  network: UniversalWalletPasswordNetwork;
  legacyAddress: string;
  protectedAddress?: string;
}

/** Funds that reached an old address after the wallet moved to its protected account, which keeps its own. */
export interface UniversalWalletArrivedRow {
  network: UniversalWalletPasswordNetwork;
  legacyAddress: string;
}

/**
 * `legacy`: some accounts still open with the words alone; `password-unknown`: a wallet saved before passwords
 * were kept whose key was made with a derivation path, which may include a password; `path-required`: a wallet
 * restored from a JSON or Google Drive backup whose words open its key only with a derivation path, so it shows
 * no Bitcoin, Solana, TON or Taira accounts until the path is entered.
 */
export type UniversalWalletPasswordStatus =
  | { state: 'none' }
  | { state: 'protected' }
  | { state: 'legacy'; rows: UniversalWalletPasswordRow[]; arrived?: UniversalWalletArrivedRow[] }
  | { state: 'password-unknown' }
  | { state: 'path-required' };

export interface RequestUniversalWalletPasswordPath {
  address: string;
  derivationPath: string;
}

export type ResponseUniversalWalletPasswordPath =
  | { ok: true; status: UniversalWalletPasswordStatus }
  | { ok: false; code: 'locked' | 'not_found' | 'path_mismatch' | 'no_password' | 'storage_failed' };

/** `changed`: a watched old address went back into the wallet or newly reported funds. */
export interface ResponseUniversalWalletWatchedCheck {
  changed: boolean;
  status: UniversalWalletPasswordStatus;
}

export interface UniversalWalletPasswordSwitchResult {
  network: UniversalWalletPasswordNetwork;
  outcome: 'switched' | 'funded' | 'unknown';
}

/** A wallet the user deleted whose keys are kept on the device (DeletedWallets.ts); not in the wallet list. */
export interface DeletedWalletSummary {
  id: string;
  address: string;
  name: string;
  walletEcosystem: WalletEcosystem;
  deletedAt: number;
}

export interface RequestRestoreDeletedWallet {
  id: string;
}

export interface ResponseRestoreDeletedWallet {
  ok: boolean;
  code?: 'not_found' | 'already_in_wallet' | 'storage_failed';
  address?: string;
  name?: string;
  walletEcosystem?: WalletEcosystem;
}

export interface RequestExportSeed {
  address: string;
  password?: string;
  isEVM?: boolean;
  walletEcosystem?: WalletEcosystem;
}

export interface RequestGenerateMnemonic {
  wordCount: WordCount;
  walletEcosystem: WalletEcosystem;
}

export interface RequestValidateMnemonic {
  seed: string;
  walletEcosystem: WalletEcosystem;
}

export interface ResponseExportSeed {
  seed: string;
  /** The phrase alone opens another account: the wallet was made with a derivation path or password. */
  restoresOtherAccount?: boolean;
}

/** Asks whether Raw seed export would open this wallet; the answer never carries the seed. */
export interface RequestRawSeedAvailable {
  address: string;
  password: string;
}

export type EvmProvider = JsonRpcProvider | WebSocketProvider;

export type EvmApiMap = Record<string, EvmApiProps>;

export interface ApiMap {
  substrate: Record<string, ApiProps>;
  evm: EvmApiMap;
  ton: Record<string, TonApiProps>;
}

export interface RequestActiveTabsUrlUpdate {
  tabs: chrome.tabs.Tab[];
}

export interface RequestAccountUnsubscribe {
  id: string;
}

export interface RequestRpcSend {
  method: string;
  params: unknown[];
}

export interface RequestRpcSubscribe extends RequestRpcSend {
  type: string;
}

export interface RequestRpcUnsubscribe {
  method: string;
  subscriptionId: number | string;
  type: string;
}

// `kind` is the queue of the request the popup shows. Keys are unique across queues, and an approval or cancellation
// that names its queue can only ever reach that request.
export interface RequestSigningApprove {
  id: string;
  kind?: SigningRequestKind;
}

export interface RequestSigningApproveSignature {
  id: string;
  signature: HexString;
  kind?: SigningRequestKind;
}

export interface RequestSigningCancel {
  id: string;
  kind?: SigningRequestKind;
}

export interface RequestTonConnectApprove {
  network?: TonConnectNetwork;
  id: string;
  address: string;
}

export interface RequestTonConnectReject {
  id: string;
}

export interface RequestTonConnectDisconnect {
  origin: string;
}

/** What the page bridge sends to connect: the protocol version and the dApp's ConnectRequest, both unchecked. */
export interface RequestTonConnectConnect {
  protocolVersion: unknown;
  request: unknown;
}

export interface RequestTonConnectEvents {
  /** The page holds a connection, so a session that ended while it could not hear is reported at once. */
  connected: boolean;
}

// Responses
export type ResponseTypes = {
  [MessageType in MessageTypes]: RequestSignatures[MessageType][1];
};

export type ResponseType<TMessageType extends MessageTypes> = RequestSignatures[TMessageType][1];

/** A failed request. A site also gets the code and the data of its error (`siteError`). */
interface TransportError {
  error?: string;
  code?: number;
  data?: unknown;
}

interface TransportResponseMessageSub<TMessageType extends MessageTypesWithSubscriptions> extends TransportError {
  id: string;
  response?: ResponseTypes[TMessageType];
  subscription?: SubscriptionMessageTypes[TMessageType];
}

interface TransportResponseMessageNoSub<TMessageType extends MessageTypesWithNoSubscriptions> extends TransportError {
  id: string;
  response?: ResponseTypes[TMessageType];
}

export type TransportResponseMessage<TMessageType extends MessageTypes> =
  TMessageType extends MessageTypesWithNoSubscriptions
    ? TransportResponseMessageNoSub<TMessageType>
    : TMessageType extends MessageTypesWithSubscriptions
    ? TransportResponseMessageSub<TMessageType>
    : never;

export type ResponseRpcListProviders = ProviderList;

// Subscriptions

export type SubscriptionMessageTypes = NoUndefinedValues<{
  [MessageType in MessageTypes]: RequestSignatures[MessageType][2];
}>;

export type MessageTypesWithSubscriptions = keyof SubscriptionMessageTypes;
export type MessageTypesWithNoSubscriptions = Exclude<MessageTypes, keyof SubscriptionMessageTypes>;

export interface RequestSign {
  readonly payload: SignerPayloadJSON | SignerPayloadRaw;
  snapshot(): RequestSign;
  sign(registry: TypeRegistry, pair: KeyringPair): Promise<{ signature: HexString }>;
}

export interface RequestJsonRestore {
  linkedEthereumAddress?: string;
  file: KeyringPair$Json;
  password: string;
}

export interface RequestJsonValidate {
  file: KeyringPair$Json;
  password: string;
  isSubstrate?: boolean;
}

export interface ResponseAuthorizeList {
  list: AuthUrls;
}

export interface Resolver<T> {
  reject: (error: Error) => void;
  resolve: (result: T) => void;
}

export interface AuthRequest extends Resolver<AuthResponse> {
  resolve: (result: AuthResponse) => Promise<void>;
  id: string;
  idStr: string;
  request: RequestAuthorizeTab;
  url: string;
  accountAuthType?: AccountAuthType;
  currentEvmNetworkKey?: string;
}

export interface ResponseSigning {
  id: string;
  payload: HexString;
}

export interface AuthUrlInfo {
  count: number;
  id: string;
  isAllowed: boolean;
  origin: string;
  url: string;
  accountAuthType?: AccountAuthType;
  authorizedAccounts: string[];
  evmAuthorizedAccount: string;
  solanaAuthorizedAccount?: string;
  irohaAuthorizedAccount?: string;
  allowedAccountsMap: Record<string, boolean>;
  currentEvmNetworkKey?: string;
}

export type AuthUrls = Record<string, AuthUrlInfo>;

export type AuthorizedAccountsDiff = [
  url: string,
  authorizedAccounts: AuthUrlInfo['authorizedAccounts'],
  authType: AuthType
][];

export interface MetaRequest extends Resolver<boolean> {
  id: string;
  request: MetadataDef;
  url: string;
}

export interface AuthResponse {
  authorizedAccounts: string[];
}

export type ActiveTabAuthorizeStatus = {
  isAuthorize: boolean;
  authorizeAccountsCount: number;
  dAppName: string;
};

// List of providers passed into constructor. This is the list of providers
// exposed by the extension.
export type Providers = Record<
  string,
  {
    meta: ProviderMeta;
    // The provider is not running at init, calling this will instantiate the
    // provider.
    start: () => ProviderInterface;
  }
>;

export interface SignRequest extends Resolver<ResponseSigning> {
  walletConnectContext?: import('@extension-base/services/wallet-connect-service/polkadotSigningContext').PolkadotSigningContext;
  authorizationRevision?: number;
  signingContext?: SubstrateSigningContext;
  signingAccount?: import('@extension-base/services/request-service/handlers/substrateSigningAccount').SubstrateSigningAccount;
  account: AccountJson;
  id: string;
  request: RequestSign;
  url: string;
}

export interface AccountSub {
  subscription: { unsubscribe(): void };
  url: string;
}

export type Subscriptions = Record<string, Port | string>;

export type Address = {
  name: string;
  address: string;
}[];

export type AddressBook = Record<NetworkName, Address>;

export type IState = {
  [key: `bitcoinBip49:${string}`]: unknown;
  registry: TypeRegistry;
  metaStore: MetadataStore;
  authUrls: AuthUrls;
  addresses: Record<string, string>;
  selectedNetworks: Record<string, string>;
  defaultAuthAccountSelection: string[];
  injectedProviders: Map<Port, ProviderInterface>;
  notification: string;
  subscriptions: Subscriptions;
  providers: Providers;
  accountSubs: Record<string, AccountSub>;
  windows: number[];
  fiatSymbol: string;
  balances: Record<WalletAddress, Record<AssetName, Record<NetworkName, BalanceItem>>>;
  assetBalances: Record<WalletAddress, Record<string, BalanceItem & { chain: NetworkName }>>;
  networkScanStates: Record<WalletAddress, Record<NetworkName, NetworkScanState>>;
  assetDiscoverySweep: AssetDiscoverySweepState;
  /** When each wallet's ERC-20 token list was last read on each network (EvmTokenDiscoveryService). */
  evmTokenDiscovery: EvmTokenDiscoveryState;
  actionCapabilities: ActionCapabilityConfig;
  sendKillSwitch: SendKillSwitchState;
  dappSigningKillSwitch: DappSigningKillSwitchState;
  bitcoinPendingSends: BitcoinPendingSend[];
  solanaPendingSends: SolanaPendingSend[];
  /** EVM sends whose outcome is not known yet (`api/evm/inDoubtSends.ts`). */
  evmInDoubtSends: EvmInDoubtSend[];
  pendingSoraSwaps?: Record<string, import('@extension-base/stores/SoraSwapJournal').SoraSwapRecord>;
  crossChainSendsInDoubt: CrossChainSendRecords;
  /** TON wallet messages whose broadcast may have reached the network, by network and wallet. */
  tonSendsInDoubt: TonPendingSends;
  /** Iroha transfers whose outcome no page has shown yet, by network and account. */
  irohaSendsInDoubt: IrohaPendingSends;
  /** HASHI (SORA ↔ Ethereum) transfers, followed until both chains settle them. */
  hashiTransfers: HashiTransferRecords;
  soraDisclaimerAcceptance: SoraDisclaimerAcceptance;
  legacyExposure: LegacyExposureRecord;
  /** Written by 3.0.3-3.0.5 only. Read once for the security notice and never written. */
  myAddresses: string[];
  connectedTabsUrl: string[];
  transaction: Record<string, TransactionHistoryItem[]>;
  addressBook: AddressBook;
  userType: UserType;
  nftSettings: Record<string, NftSettings>;
  onboarding: {
    user: UserType;
    isRequired: boolean;
  };
  'wc@2:client:0.3//session': Array<unknown>;
  'wc@2:client:0.3//proposal': Array<unknown>;
  'wc@2:core:0.3//pairing': Array<unknown>;
  'wc@2:core:0.3//subscription': Array<unknown>;
  'wc@2:client:0.3//request': Array<unknown>;
  'wc@2:core:0.3//history': Array<unknown>;
};

export interface GoogleFileId {
  id: string;
  token: string;
}

export interface TransactionHistoryItem {
  time: number | string;
  networkKey: string;
  change: string;
  changeSymbol?: string; // if undefined => main token
  fee?: string;
  feeSymbol?: string;
  // if undefined => main token, sometime "fee" uses different token than "change"
  // ex: sub token (DOT, AUSD, KSM, ...) of Acala, Karaura uses main token to pay fee
  isSuccess: boolean;
  action: 'send' | 'received';
  origin?: 'app' | 'network';
  eventIdx?: number | null;
}

export interface RequestAuthorizeCancel {
  id: string;
}

interface ValidateJsonResultPositive {
  value: true;
}

interface ValidateJsonResultNegative {
  value: false;
  errorType: WarningValueName;
}

export type ValidateJsonResult = ValidateJsonResultPositive | ValidateJsonResultNegative;

export type RequestTotalBalances = {
  /** Each wallet's hidden asset keys, so the wallet list can say how much of its total is hidden. */
  hiddenKeysByAddress?: Record<string, string[]>;
};

export type ResponseTotalBalances = {
  address: string;
  /** Every priced, non-testnet holding, hidden assets included (wallet-management screens show the full balance). */
  total: string;
  change: ChangeWalletBalance;
  /** The header total: `total` without the hidden assets named in the request. */
  visibleTotal?: string;
  hiddenValue?: string;
  hiddenCount?: number;
  /** Assets, hidden ones included, whose balance no provider could load; neither total includes them. */
  unavailableCount?: number;
};

/** The portfolio dashboard's all-wallets read: every wallet's counted holdings in one message. */
export type RequestPortfolioHoldings = {
  /** Each wallet's hidden asset keys; hidden holdings are not counted, as in the portfolio header. */
  hiddenKeysByAddress?: Record<string, string[]>;
};

/** A holding that adds to a wallet's header total: verified, funded, visible, trusted-priced and not on a testnet. */
export type PortfolioHolding = {
  /** The portfolio asset key (`ecosystem:chainId:assetId`), the identity the By token lens groups by. */
  key: string;
  symbol: string;
  name: string;
  networkName: string;
  /** Free plus reserved, as a decimal string. */
  amount: string;
  /** The part of `amount` that can be sent now; the rest is reserved, locked or staked. */
  transferable: string;
  /** `amount` times the asset's trusted price, as a decimal string. */
  fiat: string;
  /** The 24 h change of the trusted price in percent, when there is one. */
  changePercent: string | null;
};

export type ResponsePortfolioHoldings = {
  address: string;
  /** The wallet's header total, the sum of `holdings[].fiat`; `ResponseTotalBalances.visibleTotal` for the same hidden keys. */
  total: string;
  changeAmount: string;
  changePercent: string;
  hiddenCount: number;
  unpricedCount: number;
  /** Visible assets whose balance no provider could load; `total` cannot include them. */
  unavailableCount: number;
  poolStakesExcluded: boolean;
  holdings: PortfolioHolding[];
  /** The newest balance time among the counted holdings, in milliseconds. */
  latestTimestamp?: number;
  /** Networks that hold counted value and whose last update failed or is out of date. */
  staleNetworks: string[];
};

export interface TokenGroup {
  mainNetwork: string;
  groupId: string;
  priceId?: string;
  tokenName: string;
  symbol: string;
  relayChain: RelayChainName;
  icon: string;
  providers: BuyProvider[];
  balances: BalanceItem[];
  color?: string;
  priceProvider?: PriceProvider;
}

export type BalanceMap = Record<WalletAddress, TokenGroup[]>;

export type NetworkMap = Record<string, NetworkJson>;
export type NotificationResponse = { message: string; title: string; status: boolean };

export type EvmAppState = {
  networkKey?: string;
  chainId: string;
  isConnected?: boolean;
  web3?: EvmProvider;
};

export type TransformAccountPayload = {
  accounts: SubjectInfo;
  authInfo?: AuthUrlInfo;
  accountAuthType?: AccountAuthType;
};

export interface AddNetworkRequestExternal {
  // currently only support adding pure Evm network
  chainId: string;
  rpcUrls: string[];
  chainName: string;
  blockExplorerUrls?: string[];
  requestId?: string;
  nativeCurrency: {
    name: string;
    symbol: string;
    decimals: number;
  };
}
