import type { CustomTokenType } from '@extension-base/api/evm/types';
import type { NETWORK_STATUS } from './api/types/networks';
import type { KeyringPair$Meta } from '@subwallet/keyring/types';
import type { AssetType, BuyProvider, XcmVersion, ExternalApi, WalletEcosystem } from '@/interfaces';
import type { TonImportDerivation } from '@/util/tonKeyring';
import type { UniversalWalletKeyringMeta } from '@/util/universalWalletKeyringMeta';
import type { SealedUniversalWalletPassphrase, UniversalWalletPasswordNetwork } from '@/util/universalWalletPassphrase';

export interface Message extends MessageEvent {
  data: {
    error?: string;
    id: string;
    origin: string;
    response?: string;
    subscription?: unknown;
  };
}

export interface RequestTransactionHistoryGet {
  address: string;
  networkKey: string;
  token?: string;
}

export interface DeleteCustomTokenParams {
  id: string;
  chain: string;
  type: CustomTokenType;
}

/// EVM transaction
export type NestedArray<T> = T | NestedArray<T>[];

/// EVM Contract Input

export interface EVMTransactionArg {
  name: string;
  type: string;
  value: string;
  children?: EVMTransactionArg[];
}

export interface ParseEVMTransactionData {
  method: string;
  methodName: string;
  args: EVMTransactionArg[];
}

export interface RequestParseEVMContractInput {
  data: string;
  contract: string;
  chainId: number;
}

export interface ResponseParseEVMContractInput {
  result: ParseEVMTransactionData | string;
}
type TypesForMobile = {
  url: string;
  name: string;
};

type Node = {
  url: string;
  name: string;
};

export type PriceProvider = {
  type: 'chainlink' | 'sorasubquery';
  id: string;
  precision?: 8;
};

export type Asset = {
  id: string;
  type: AssetType;
  name: string; // ex: voucher ksm
  symbol: string; // ex: vksm
  currencyId?: string; // ex: ksm
  precision: number;
  priceId: string;
  icon: string;
  color: string;
  staking: string;
  purchaseProviders?: BuyProvider[];
  isUtility?: true;
  isNative?: true;
  ethereumType?: string;
  existentialDeposit?: string;
  tonType: 'normal' | 'jetton';
  priceProvider?: PriceProvider;
};

type XcmAssets = {
  id: string;
  symbol: string;
};

export type NetworkEcosystem = 'substrate' | 'ton' | 'ethereumBased' | 'ethereum' | 'solana' | 'bitcoin' | 'iroha';

export interface NetworkJson {
  // General Information
  key: string; // Key of network in NetworkMap
  chain: string; // Name of the network
  icon: string; // Icon name, available with known network
  active: boolean; // Network is active or not
  // Provider Information
  isManual?: boolean;
  providers: Record<string, string>; // Predefined provider map
  currentProvider: string; // Current provider key
  // currentProviderMode: 'http' | 'ws'; // Current provider mode, compute depend on provider protocol. the feature need to know this to decide use subscribe or cronjob to use this features.
  customProviders?: Record<string, string>; // Custom provider map, provider name same with provider map
  // Metadata get after connect to provider
  genesisHash: string; // identifier for network
  ss58Format: number;
  disabled: boolean;
  // Ethereum related information for predefined network only
  isEthereum?: boolean; // Only show network with isEthereum=true when select one EVM account // user input
  // Other information
  networkStatus?: NETWORK_STATUS;
  requestId?: string;
  // from json
  chainId: string;
  parentId?: string;
  paraId?: string;
  name: string;
  externalApi?: ExternalApi;
  assets: Asset[];
  customNodes: Node[];
  nodes: Node[];
  addressPrefix: number;
  ecosystem: NetworkEcosystem;
  types: TypesForMobile;
  options?: ('testnet' | 'polkaswap' | 'ethereum' | 'crowdloans' | 'poolStaking')[];
  rank?: number;
  favorite: string[];
  xcm?: {
    xcmVersion: XcmVersion;
    availableAssets: XcmAssets[];
    availableDestinations: {
      chainId: string;
      assets: XcmAssets[];
      bridgeParachainId: string;
    }[];
  };
}

export interface FWKeyringMeta extends KeyringPair$Meta {
  walletSecurityGeneration?: number;
  isMobile?: boolean;
  isMasterAccount?: boolean;
  /** Imported encrypted entropy is retained but cannot yet prove this primary key. */
  isMnemonicUnverified?: boolean;
  isMasterPassword?: boolean;
  wcTopic?: string;
  ethereumAddress?: string;
  bitcoinAddress?: string;
  bitcoinTestnetAddress?: string;
  solanaAddress?: string;
  tonAddress?: string;
  tonPublicKeyHex?: string;
  /** How a TON keyring account's key was derived from its phrase when it was added. Informational:
   * signing and export always follow the stored public key. */
  tonDerivation?: TonImportDerivation;
  irohaAddress?: string;
  irohaPublicKeyHex?: string;
  universalWallet?: UniversalWalletKeyringMeta;
  /** The `///password` of this account's SURI, sealed with its own secret: the Universal Wallet passphrase. */
  universalWalletPassphrase?: SealedUniversalWalletPassphrase;
  /** Universal Wallet networks this password wallet still shows at the address its words alone open. */
  universalWalletLegacyNetworks?: UniversalWalletPasswordNetwork[];
  /** Networks that left the address the words alone open; that address stays watched for late deposits. */
  universalWalletWatchedNetworks?: UniversalWalletPasswordNetwork[];
  /** Watched networks whose old address received funds while the protected account holds or may hold some. */
  universalWalletArrivedNetworks?: UniversalWalletPasswordNetwork[];
  /** The person entered this restored wallet's derivation path, so whether it has a password is known. */
  universalWalletPasswordKnown?: boolean;
  name?: string;
  walletEcosystem?: WalletEcosystem;
}
