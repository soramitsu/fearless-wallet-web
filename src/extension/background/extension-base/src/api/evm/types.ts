import { type APIItemState } from '@extension-base/api/types/networks';
import { type Address } from '@ton/core';
import type { AssetType } from '@/interfaces';

export interface BalanceChildItem {
  reserved: string;
  frozen: string;
  free: string;
  decimals: number;
}

export interface BalanceItem {
  state: APIItemState;
  symbol: string;
  name: string; // is Network Name, TODO name -> networkName
  id: string;
  relayChain?: string;
  existentialDeposit?: string;
  mainNetwork?: string;
  currencyId?: string;
  key?: string;
  precision: number;
  type: AssetType;
  free?: string;
  isUtility?: boolean;
  isNative?: boolean;
  icon: string; // is network icon
  reserved?: string;
  locked?: string;
  miscFrozen?: string;
  frozen?: string;
  total?: string;
  transferable?: string;
  timestamp?: number;
  chain?: string;
  chainHash?: string;
  address?: string;
  assetMetadataTrust?: 'verified' | 'unverified' | 'missing';
  /** `tokenList`: an ERC-20 token found outside the registry through the wallet's token lists (EvmBalanceService). */
  assetMetadataSource?: 'registry' | 'chain' | 'indexer' | 'tokenList';
  /** The token's name, kept so a balance restored from the cache shows it rather than its symbol. */
  tokenName?: string;
  priceId?: string;
  /** Explicit proof that priceId was resolved for this canonical AssetKey. */
  priceAssetKey?: string;
  scanCoverage?: 'complete' | 'catalogOnly' | 'limited';

  // sora
  muchTotal?: string;

  // ton
  walletAddress?: Address | { workChain: number; hash: { type: 'Buffer'; data: number[] } };
  assetIcon?: string;

  // solana
  solanaTokenAccountAddress?: string;
  solanaTokenAccountAddresses?: string[];
  solanaTokenSourceAmount?: string;
  solanaTokenExtensions?: string[];
  solanaTokenMint?: string;
  solanaTokenProgram?: string;
  solanaTokenProgramId?: string;
  solanaTokenState?: string | null;
  solanaTokenTransferFeeConfig?: unknown;
  solanaTokenTransferHook?: unknown;
}

export interface NetworkScanState {
  lastAttempt: number;
  lastSuccess?: number;
  stale: boolean;
  error?: string;
  /** Canonical assets still needing a successful scan, including across restarts. */
  failedAssetKeys?: string[];
  coverage: 'complete' | 'catalogOnly' | 'limited';
}

export enum CustomTokenType {
  erc20 = 'erc20',
}

export interface CustomToken {
  // general interface for all kinds of tokens
  chain: string;
  id: string;
  type: CustomTokenType;
  name?: string;
  symbol?: string;
  decimals?: number;
  isCustom?: boolean;
  isDeleted?: boolean;
  image?: string;
}

export interface CustomTokenJson {
  [CustomTokenType.erc20]: CustomToken[];
}

export type TokenInfo = {
  network: string;
  isMainToken: boolean;
  symbol: string;
  symbolAlt?: string; // Alternate display for symbol
  contractAddress?: string;
  type?: CustomTokenType; // to differentiate custom tokens from native tokens
  decimals: number;
  name: string;
  // TODO: unify specialOption, assetId, assetIndex
  specialOption?: object;
  assetId?: string; // for moon assets
  assetIndex?: number | string;
};

export interface EvmSendTransactionParams {
  from: string;
  to?: string;
  value?: string | number;
  gasLimit?: string | number;
  maxPriorityFeePerGas?: string | number;
  maxFeePerGas?: string | number;
  gasPrice?: string | number;
  data?: string;
}
