/** How SORA registers an asset on HASHI (`ethBridge` `AssetKind`). */
export type HashiAssetKind = 'Thischain' | 'Sidechain' | 'SidechainOwned';

export type HashiDirection = 'sora-to-ethereum' | 'ethereum-to-sora';

/** An asset SORA has registered on the Ethereum bridge, as the `ethBridge_getRegisteredAssets` RPC reports it. */
export interface HashiRegisteredAsset {
  /** SORA asset id, 0x and 64 lowercase hex characters. */
  assetId: string;
  kind: HashiAssetKind;
  soraPrecision: number;
  /**
   * The ERC-20 contract on Ethereum, the zero address for ETH, or null for an asset made on SORA (Thischain), whose
   * ERC-20 is the bridge contract's `_sidechainTokens(assetId)`.
   */
  tokenAddress: string | null;
  /** Decimals on Ethereum. Equal to `soraPrecision` for a Thischain asset. */
  ethereumPrecision: number;
}

/** A registered asset the wallet can show, with its SORA symbol and name. */
export interface HashiAssetView extends HashiRegisteredAsset {
  symbol: string;
  name: string;
}

/** Statuses of a HASHI transfer. Each says what happens next and who has to act. */
export type HashiTransferStatus =
  /** SORA → Ethereum: the SORA extrinsic left the wallet; its outcome is not known yet. */
  | 'sora-pending'
  /** SORA → Ethereum: SORA registered the request; the bridge peers are signing it. */
  | 'awaiting-approvals'
  /** SORA → Ethereum: the peers signed. The user claims on Ethereum, paying ETH gas. */
  | 'ready-to-claim'
  /** SORA → Ethereum: the claim left the wallet; waiting for Ethereum to mine it. */
  | 'claim-pending'
  /** Ethereum → SORA: an ERC-20 approval left the wallet; waiting for Ethereum to mine it. */
  | 'approve-pending'
  /** Ethereum → SORA: a confirmed reset may still require an exact approval before the deposit. */
  | 'ready-to-deposit'
  /** Ethereum → SORA: the deposit left the wallet; waiting for Ethereum to mine it. */
  | 'deposit-pending'
  /** Ethereum → SORA: the deposit is mined; the bridge peers import it on SORA. */
  | 'awaiting-sora'
  | 'complete'
  | 'failed';

export interface HashiTransferRecord {
  id: string;
  direction: HashiDirection;
  status: HashiTransferStatus;
  assetId: string;
  symbol: string;
  /** Integer amount in SORA units (soraPrecision decimals). */
  soraAmount: string;
  /** Integer amount in Ethereum units (ethereumPrecision decimals). */
  ethereumAmount: string;
  soraPrecision: number;
  ethereumPrecision: number;
  /** The wallet's SORA address (SS58 prefix 69). */
  soraAddress: string;
  /** The wallet's Ethereum address, checksummed. */
  ethereumAddress: string;
  /** The ERC-20 the deposit spends, the zero address for ETH. Ethereum → SORA only. */
  tokenAddress?: string;
  createdAt: number;
  updatedAt: number;
  /** SORA extrinsic hash, 0x-prefixed. */
  soraTxHash?: string;
  soraBlockHash?: string;
  /** Finalized block captured before signing. Older wallets stored the best block. */
  soraSignedAtBlock?: number;
  soraScannedThrough?: number;
  soraExpiresByBlock?: number;
  soraNonce?: number;
  /** HASHI request hash on SORA (for an incoming transfer, the deposit's Ethereum transaction hash). */
  requestHash?: string;
  /** Approval transactions (an allowance reset, then the approval), 0x-prefixed. */
  approveTxHashes?: string[];
  /** The claim (outgoing) or the deposit (incoming), 0x-prefixed. */
  ethTxHash?: string;
  /** Nonce of the last signed Ethereum transaction. */
  ethNonce?: number;
  /** The largest network fee in wei the user approved for the next Ethereum transaction. */
  approvedEthereumFee?: string;
  /** Error code of the last failure. */
  error?: string;
}

export type HashiTransferRecords = Record<string, HashiTransferRecord>;

export type HashiErrorCode =
  | 'hashi_disabled'
  | 'hashi_mainnet_only'
  | 'hashi_sora_unavailable'
  | 'hashi_ethereum_unavailable'
  | 'hashi_contract_mismatch'
  | 'hashi_asset_not_registered'
  | 'hashi_asset_not_supported'
  | 'hashi_account_not_signable'
  | 'hashi_no_ethereum_account'
  | 'hashi_no_sora_account'
  | 'hashi_amount_invalid'
  | 'hashi_amount_dust'
  | 'hashi_insufficient_balance'
  | 'hashi_insufficient_xor_fee'
  | 'hashi_insufficient_eth_fee'
  | 'hashi_insufficient_bridge_liquidity'
  | 'hashi_storage_unavailable'
  | 'hashi_wallet_changed'
  | 'hashi_fee_changed'
  | 'hashi_approval_changed'
  | 'hashi_fee_unavailable'
  | 'hashi_previous_transfer_unresolved'
  | 'hashi_transfer_not_found'
  | 'hashi_transfer_not_actionable'
  | 'hashi_claim_would_fail'
  | 'hashi_deposit_would_fail'
  | 'hashi_request_mismatch'
  | 'hashi_broadcast_refused'
  | 'hashi_broadcast_dropped'
  | 'hashi_claim_reverted'
  | 'hashi_deposit_reverted'
  | 'hashi_approval_reverted'
  | 'hashi_sora_not_included'
  | 'hashi_sora_rejected';

export interface RequestHashiAssets {
  direction: HashiDirection;
}

export interface HashiAssetOption extends HashiAssetView {
  /** Integer balance on the origin network, in origin units. */
  balance: string;
  /** Decimals of `balance`. */
  balancePrecision: number;
}

export interface ResponseHashiAssets {
  assets: HashiAssetOption[];
  soraAddress: string;
  ethereumAddress: string;
  errors?: HashiErrorCode[];
}

export interface RequestHashiQuote {
  direction: HashiDirection;
  assetId: string;
  /** Decimal amount in display units, as the user typed it. */
  amount: string;
}

export interface ResponseHashiQuote {
  ok: boolean;
  errors: HashiErrorCode[];
  direction: HashiDirection;
  asset?: HashiAssetView;
  soraAddress: string;
  ethereumAddress: string;
  /** Integer amount the origin network sends. */
  soraAmount?: string;
  ethereumAmount?: string;
  /** Integer XOR fee of the SORA extrinsic (SORA → Ethereum). */
  soraFee?: string;
  /**
   * Largest Ethereum network fee in wei: the claim for SORA → Ethereum, or the approvals and the deposit for
   * Ethereum → SORA. It is the ceiling the confirmation approves.
   */
  ethereumFee?: string;
  /** Ethereum → SORA: approvals the deposit needs first (0, 1 or 2 with an allowance reset). */
  approvals?: number;
  /** Integer balances: the asset on the origin network, XOR on SORA and ETH on Ethereum. */
  originBalance?: string;
  xorBalance?: string;
  ethBalance?: string;
}

export interface RequestHashiTransfer {
  /** Both accounts of the reviewed quote. Never substitute the wallet selected after review. */
  soraAddress: string;
  ethereumAddress: string;
  direction: HashiDirection;
  assetId: string;
  amount: string;
  /** The SORA fee the confirmation showed (SORA → Ethereum); a higher fee at signing is refused. */
  approvedSoraFee?: string;
  /** The Ethereum fee the confirmation showed, in wei; a higher fee at signing is refused. */
  approvedEthereumFee: string;
}

export interface RequestHashiContinue {
  id: string;
  /** Set only when the user explicitly reviewed an ERC-20 approval, in token base units. */
  approvalAmount?: string;
  /** The Ethereum fee the user approved for this step, in wei. */
  approvedEthereumFee: string;
}

export interface RequestHashiContinueQuote {
  id: string;
}

export interface ResponseHashiContinueQuote {
  /** Present only when the next transaction is an approval instead of a deposit. */
  approvalAmount?: string;
  ok: boolean;
  errors: HashiErrorCode[];
  ethereumFee?: string;
  ethBalance?: string;
}

export interface ResponseHashiTransfer {
  ok: boolean;
  errors: HashiErrorCode[];
  record?: HashiTransferRecord;
  /** The key waits for a password (an Account access error code): the screen offers to unlock the account. */
  accountAccess?: string;
}

export interface RequestHashiTransfers {
  /** false reads storage, true polls enabled routes, manual is a user-requested status check. */
  refresh?: boolean | 'manual';
}

export interface ResponseHashiTransfers {
  /** At least one open record could not be checked. The saved records remain visible. */
  refreshIncomplete?: boolean;
  records: HashiTransferRecord[];
}
