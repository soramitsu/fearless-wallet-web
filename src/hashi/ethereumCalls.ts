import { Interface, getAddress } from 'ethers';
import {
  HASHI_BRIDGE_CONTRACT,
  HASHI_GAS_LIMITS,
  HASHI_GAS_MARGIN_PERCENT,
  HASHI_VAL_ASSET_ID,
  HASHI_VAL_MASTER_CONTRACT,
} from './constants';
import { isNativeEth, type HashiApprovedTransfer } from './protocol';
import type { HashiRegisteredAsset } from './types';

/** The parts of the HASHI contracts' ABIs the wallet calls (Polkaswap's BRIDGE.json and MASTER.json). */
export const hashiBridgeInterface = new Interface([
  'function receiveByEthereumAssetAddress(address thisAssetAddress, uint256 amount, address to, address from, bytes32 txHash, uint8[] v, bytes32[] r, bytes32[] s)',
  'function receiveBySidechainAssetId(bytes32 sidechainAssetId, uint256 amount, address to, address from, bytes32 txHash, uint8[] v, bytes32[] r, bytes32[] s)',
  'function sendERC20ToSidechain(bytes32 to, uint256 amount, address tokenAddress)',
  'function sendEthToSidechain(bytes32 to) payable',
  'function used(bytes32 txHash) view returns (bool)',
  'function _sidechainTokens(bytes32 assetId) view returns (address)',
]);

export const hashiMasterInterface = new Interface([
  'function mintTokensByPeers(address tokenAddress, uint256 amount, address beneficiary, bytes32 txHash, uint8[] v, bytes32[] r, bytes32[] s, address from)',
  'function used(bytes32 txHash) view returns (bool)',
]);

export const erc20Interface = new Interface([
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
]);

/**
 * Multicall3 (MIT, github.com/mds1/multicall), deployed at the same address on Ethereum mainnet since 2022. The wallet
 * only reads through it (balances, allowances and token addresses of many assets in one `eth_call`); nothing is sent.
 */
export const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';

export const multicall3Interface = new Interface([
  'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)',
  'function getEthBalance(address addr) view returns (uint256 balance)',
]);

export type HashiEthereumCall = {
  /** Contract the transaction calls. */
  to: string;
  data: string;
  /** Wei the transaction sends along (only a native ETH deposit). */
  value: bigint;
  method: string;
  /** The gas limit used when the node cannot estimate the call. */
  fallbackGasLimit: bigint;
};

/** The contract a claim of this asset goes to: VAL has its own master contract, everything else the bridge. */
export const claimContract = (assetId: string): string =>
  assetId.toLowerCase() === HASHI_VAL_ASSET_ID ? HASHI_VAL_MASTER_CONTRACT : HASHI_BRIDGE_CONTRACT;

/**
 * Builds the claim of a signed outgoing transfer. Every argument comes from what the peers signed, so the contract
 * accepts the signatures; the registered asset only decides which method and contract take them, and has to agree
 * with the request.
 */
export function buildClaimCall(asset: HashiRegisteredAsset, approved: HashiApprovedTransfer): HashiEthereumCall {
  const { currency, amount, to, from, txHash, v, r, s } = approved;

  if (asset.assetId === HASHI_VAL_ASSET_ID) {
    if (currency.kind !== 'TokenAddress' || currency.tokenAddress !== asset.tokenAddress) throw new Error('hashi_request_mismatch');

    return {
      to: HASHI_VAL_MASTER_CONTRACT,
      data: hashiMasterInterface.encodeFunctionData('mintTokensByPeers', [currency.tokenAddress, amount, to, txHash, v, r, s, from]),
      value: 0n,
      method: 'mintTokensByPeers',
      fallbackGasLimit: HASHI_GAS_LIMITS.mintTokensByPeers,
    };
  }

  if (asset.kind === 'Thischain') {
    if (currency.kind !== 'AssetId' || currency.assetId !== asset.assetId) throw new Error('hashi_request_mismatch');

    return {
      to: HASHI_BRIDGE_CONTRACT,
      data: hashiBridgeInterface.encodeFunctionData('receiveBySidechainAssetId', [currency.assetId, amount, to, from, txHash, v, r, s]),
      value: 0n,
      method: 'receiveBySidechainAssetId',
      fallbackGasLimit: HASHI_GAS_LIMITS.receiveBySidechainAssetId,
    };
  }

  if (asset.kind !== 'Sidechain' || currency.kind !== 'TokenAddress' || currency.tokenAddress !== asset.tokenAddress) {
    throw new Error('hashi_request_mismatch');
  }

  return {
    to: HASHI_BRIDGE_CONTRACT,
    data: hashiBridgeInterface.encodeFunctionData('receiveByEthereumAssetAddress', [currency.tokenAddress, amount, to, from, txHash, v, r, s]),
    value: 0n,
    method: 'receiveByEthereumAssetAddress',
    fallbackGasLimit: isNativeEth(currency.tokenAddress)
      ? HASHI_GAS_LIMITS.receiveByEthereumAssetAddressEth
      : HASHI_GAS_LIMITS.receiveByEthereumAssetAddressToken,
  };
}

/** Gas a claim of this asset can take, for quotes made before the request exists. */
export function claimGasLimit(asset: HashiRegisteredAsset): bigint {
  if (asset.assetId === HASHI_VAL_ASSET_ID) return HASHI_GAS_LIMITS.mintTokensByPeers;
  if (asset.kind === 'Thischain') return HASHI_GAS_LIMITS.receiveBySidechainAssetId;

  return isNativeEth(asset.tokenAddress)
    ? HASHI_GAS_LIMITS.receiveByEthereumAssetAddressEth
    : HASHI_GAS_LIMITS.receiveByEthereumAssetAddressToken;
}

/**
 * Builds the deposit that moves `amount` (Ethereum units) of `tokenAddress` to the SORA account `soraAccountId`
 * (its 32-byte public key). The peers import the deposit on SORA by themselves; no SORA transaction follows.
 */
export function buildDepositCall(tokenAddress: string, soraAccountId: string, amount: bigint): HashiEthereumCall {
  if (!/^0x[0-9a-f]{64}$/i.test(soraAccountId)) throw new Error('hashi_invalid_recipient');
  if (amount <= 0n) throw new Error('hashi_amount_invalid');

  if (isNativeEth(tokenAddress)) {
    return {
      to: HASHI_BRIDGE_CONTRACT,
      data: hashiBridgeInterface.encodeFunctionData('sendEthToSidechain', [soraAccountId]),
      value: amount,
      method: 'sendEthToSidechain',
      fallbackGasLimit: HASHI_GAS_LIMITS.sendEthToSidechain,
    };
  }

  return {
    to: HASHI_BRIDGE_CONTRACT,
    data: hashiBridgeInterface.encodeFunctionData('sendERC20ToSidechain', [soraAccountId, amount, getAddress(tokenAddress)]),
    value: 0n,
    method: 'sendERC20ToSidechain',
    fallbackGasLimit: HASHI_GAS_LIMITS.sendERC20ToSidechain,
  };
}

/** Allows the bridge contract to take exactly `amount` of the token (never an unlimited allowance). */
export function buildApproveCall(tokenAddress: string, amount: bigint): HashiEthereumCall {
  return {
    to: getAddress(tokenAddress),
    data: erc20Interface.encodeFunctionData('approve', [HASHI_BRIDGE_CONTRACT, amount]),
    value: 0n,
    method: 'approve',
    fallbackGasLimit: HASHI_GAS_LIMITS.approve,
  };
}

/**
 * Approvals a deposit needs: none when the allowance covers it, one otherwise, and a reset to zero first when a
 * smaller allowance is left (tokens such as USDT refuse to change a non-zero allowance to another non-zero one).
 */
export function approvalsNeeded(tokenAddress: string, allowance: bigint, amount: bigint): bigint[] {
  if (isNativeEth(tokenAddress) || allowance >= amount) return [];

  return allowance > 0n ? [0n, amount] : [amount];
}

/** The gas limit signed for a call: the node's estimate plus a margin, never below the call's known need. */
export function gasLimitFor(estimate: bigint | null, fallback: bigint): bigint {
  if (estimate === null || estimate <= 0n) return fallback;

  const withMargin = estimate + (estimate * HASHI_GAS_MARGIN_PERCENT) / 100n;

  return withMargin > fallback ? withMargin : fallback;
}

/** The most a transaction can cost: its gas limit at the highest price it allows. */
export const maximumFee = (gasLimit: bigint, maxFeePerGas: bigint): bigint => gasLimit * maxFeePerGas;
