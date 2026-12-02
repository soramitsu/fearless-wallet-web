import { HASHI_NATIVE_ETH_TOKEN, HASHI_TBCD_ASSET_ID, HASHI_VAL_ASSET_ID } from './constants';
import type {
  HashiAssetKind,
  HashiDirection,
  HashiRegisteredAsset,
  HashiTransferRecord,
  HashiTransferRecords,
  HashiTransferStatus,
} from './types';

const ASSET_ID = /^0x[0-9a-f]{64}$/;
const H256 = /^0x[0-9a-f]{64}$/i;
const H160 = /^0x[0-9a-f]{40}$/i;
const UNSIGNED = /^(?:0|[1-9]\d*)$/;
const KINDS: readonly HashiAssetKind[] = ['Thischain', 'Sidechain', 'SidechainOwned'];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const precision = (value: unknown): number => {
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;

  if (!Number.isInteger(parsed) || (parsed as number) < 0 || (parsed as number) > 36) {
    throw new Error('hashi_invalid_precision');
  }

  return parsed as number;
};

/** An RPC answer of the form `{ Ok: value }` or `{ Err: value }` (any case), or a bare value. */
export function unwrapRpcResult(value: unknown): unknown {
  if (!isObject(value)) return value;
  if ('Err' in value || 'err' in value) throw new Error('hashi_rpc_rejected');
  if ('Ok' in value) return value.Ok;
  if ('ok' in value) return value.ok;

  return value;
}

/** Parses `ethBridge_getRegisteredAssets(0)`: rows of `[kind, [assetId, precision], [token, decimals] | null]`. */
export function parseRegisteredAssets(answer: unknown): HashiRegisteredAsset[] {
  const rows = unwrapRpcResult(answer);

  if (!Array.isArray(rows)) throw new Error('hashi_invalid_registered_assets');

  const seen = new Set<string>();

  return rows.map((row) => {
    if (!Array.isArray(row) || row.length !== 3) throw new Error('hashi_invalid_registered_assets');

    const [kindValue, thischain, sidechain] = row;
    const kind = KINDS.find((item) => item.toLowerCase() === String(kindValue).toLowerCase());

    if (!kind || !Array.isArray(thischain) || thischain.length !== 2) throw new Error('hashi_invalid_registered_assets');

    const assetId = String(thischain[0]).toLowerCase();
    const soraPrecision = precision(thischain[1]);

    if (!ASSET_ID.test(assetId) || seen.has(assetId)) throw new Error('hashi_invalid_registered_assets');
    seen.add(assetId);

    if (sidechain === null || sidechain === undefined) {
      if (kind !== 'Thischain') throw new Error('hashi_invalid_registered_assets');

      return { assetId, kind, soraPrecision, tokenAddress: null, ethereumPrecision: soraPrecision };
    }

    if (!Array.isArray(sidechain) || sidechain.length !== 2 || !H160.test(String(sidechain[0]))) {
      throw new Error('hashi_invalid_registered_assets');
    }

    const ethereumPrecision = precision(sidechain[1]);

    // The bridge converts amounts by dropping the extra SORA digits; it never adds digits.
    if (ethereumPrecision > soraPrecision) throw new Error('hashi_invalid_registered_assets');

    return {
      assetId,
      kind,
      soraPrecision,
      tokenAddress: String(sidechain[0]).toLowerCase(),
      ethereumPrecision,
    };
  });
}

/** Why the wallet does not bridge an asset SORA has registered, or null when it does. */
export function unsupportedAssetReason(asset: HashiRegisteredAsset): string | null {
  if (asset.assetId === HASHI_TBCD_ASSET_ID) return 'denominated';
  if (asset.kind === 'SidechainOwned' && asset.assetId !== HASHI_VAL_ASSET_ID) return 'owned';

  return null;
}

export const isNativeEth = (tokenAddress: string | null | undefined): boolean =>
  !!tokenAddress && tokenAddress.toLowerCase() === HASHI_NATIVE_ETH_TOKEN;

const pow10 = (exponent: number): bigint => 10n ** BigInt(exponent);

/**
 * Parses a decimal amount the user typed into an integer of `decimals` digits. Returns null for anything that is not
 * a positive amount with at most `decimals` fractional digits.
 */
export function parseDecimalAmount(value: string, decimals: number): bigint | null {
  const text = value.trim();

  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;

  const [whole, fraction = ''] = text.split('.');

  if (fraction.length > decimals) return null;

  const amount = BigInt(whole || '0') * pow10(decimals) + BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals) || '0');

  return amount > 0n ? amount : null;
}

/** Formats an integer amount of `decimals` digits as a decimal string without trailing zeros. */
export function formatUnits(value: string | bigint, decimals: number): string {
  const amount = BigInt(value);
  const negative = amount < 0n;
  const absolute = negative ? -amount : amount;
  const base = pow10(decimals);
  const whole = absolute / base;
  const fraction = (absolute % base).toString().padStart(decimals, '0').replace(/0+$/, '');

  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

export type HashiAmounts = { soraAmount: bigint; ethereumAmount: bigint };

/**
 * The amounts on both sides of a transfer, from the amount the user typed on the origin network.
 *
 * SORA → Ethereum: a Sidechain asset with fewer decimals on Ethereum must not carry digits Ethereum cannot hold
 * (`NonZeroDust`), and Ethereum receives the amount without them. Thischain and owned assets keep their digits.
 *
 * Ethereum → SORA: the deposit is in Ethereum units; SORA adds the missing digits as zeros.
 */
export function hashiAmounts(
  asset: HashiRegisteredAsset,
  direction: HashiDirection,
  value: string
): HashiAmounts | 'invalid' | 'dust' {
  const difference = asset.soraPrecision - asset.ethereumPrecision;
  const scale = pow10(difference);
  const scaled = asset.kind === 'Sidechain';

  if (direction === 'sora-to-ethereum') {
    const soraAmount = parseDecimalAmount(value, asset.soraPrecision);

    if (soraAmount === null) return 'invalid';
    if (!scaled) return { soraAmount, ethereumAmount: soraAmount };
    if (soraAmount % scale !== 0n) return 'dust';

    return { soraAmount, ethereumAmount: soraAmount / scale };
  }

  const ethereumAmount = parseDecimalAmount(value, asset.ethereumPrecision);

  if (ethereumAmount === null) return 'invalid';

  return { soraAmount: scaled ? ethereumAmount * scale : ethereumAmount, ethereumAmount };
}

/** Decimals the user may type for an asset sent in this direction. */
export function inputPrecision(asset: HashiRegisteredAsset, direction: HashiDirection): number {
  return direction === 'sora-to-ethereum' && asset.kind !== 'Sidechain' ? asset.soraPrecision : asset.ethereumPrecision;
}

/** SORA request status (`RequestStatus`), reduced to what the wallet acts on. */
export type HashiRequestStatus = 'pending' | 'ready' | 'done' | 'failed';

/** Reads a `RequestStatus` as `toJSON()` or an RPC returns it: `"Done"`, `{ approvalsReady: null }`, `{ failed: … }`. */
export function parseRequestStatus(value: unknown): HashiRequestStatus | null {
  if (value === null || value === undefined) return null;

  let name: string;

  if (typeof value === 'string') name = value;
  else if (isObject(value) && Object.keys(value).length === 1) name = Object.keys(value)[0];
  else throw new Error('hashi_invalid_request_status');

  switch (name.toLowerCase()) {
    case 'pending':
      return 'pending';
    case 'approvalsready':
      return 'ready';
    case 'done':
      return 'done';
    // A frozen request waits for the bridge's maintainers; a broken one for a repair. Neither moves on by itself,
    // and the funds are not lost: the wallet keeps following it as pending.
    case 'frozen':
    case 'broken':
      return 'pending';
    case 'failed':
    case 'refunded':
      return 'failed';
    default:
      throw new Error('hashi_invalid_request_status');
  }
}

export type HashiCurrency = { kind: 'AssetId'; assetId: string } | { kind: 'TokenAddress'; tokenAddress: string };

/** An outgoing transfer the bridge peers signed (`ethBridge_getApprovedRequests`). */
export interface HashiApprovedTransfer {
  currency: HashiCurrency;
  /** Integer amount in Ethereum units, as signed. */
  amount: bigint;
  to: string;
  from: string;
  /** The request hash, as signed. */
  txHash: string;
  v: number[];
  r: string[];
  s: string[];
}

const toHex32 = (value: unknown): string => {
  if (typeof value === 'string' && H256.test(value)) return value.toLowerCase();
  if (Array.isArray(value) && value.length === 32 && value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte < 256)) {
    return `0x${value.map((byte: number) => byte.toString(16).padStart(2, '0')).join('')}`;
  }

  throw new Error('hashi_invalid_signature');
};

const unsignedInteger = (value: unknown): bigint => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && (UNSIGNED.test(value) || /^0x[0-9a-f]+$/i.test(value))) return BigInt(value);

  throw new Error('hashi_invalid_amount');
};

const field = (value: Record<string, unknown>, camel: string): unknown =>
  value[camel] ?? value[camel.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)];

/**
 * Parses the peers' approval of one outgoing request. The signatures are kept as signed; Ethereum's `ecrecover` wants
 * `v` as 27 or 28, so a recovery id of 0 or 1 is raised by 27.
 */
export function parseApprovedTransfer(answer: unknown, requestHash: string): HashiApprovedTransfer | null {
  const rows = unwrapRpcResult(answer);

  if (!Array.isArray(rows)) throw new Error('hashi_invalid_approved_request');
  if (!rows.length) return null;
  if (rows.length !== 1 || !Array.isArray(rows[0]) || rows[0].length !== 2) throw new Error('hashi_invalid_approved_request');

  const [encoded, approvals] = rows[0] as [unknown, unknown];

  if (!isObject(encoded) || !isObject(encoded.Transfer ?? encoded.transfer)) throw new Error('hashi_request_not_transfer');

  const transfer = (encoded.Transfer ?? encoded.transfer) as Record<string, unknown>;
  const currencyValue = field(transfer, 'currencyId');

  if (!isObject(currencyValue) || Object.keys(currencyValue).length !== 1) throw new Error('hashi_invalid_approved_request');

  const [[currencyName, currencyBody]] = Object.entries(currencyValue);
  let currency: HashiCurrency;

  if (currencyName.toLowerCase() === 'assetid' && typeof currencyBody === 'string' && ASSET_ID.test(currencyBody.toLowerCase())) {
    currency = { kind: 'AssetId', assetId: currencyBody.toLowerCase() };
  } else if (currencyName.toLowerCase() === 'tokenaddress' && typeof currencyBody === 'string' && H160.test(currencyBody)) {
    currency = { kind: 'TokenAddress', tokenAddress: currencyBody.toLowerCase() };
  } else {
    throw new Error('hashi_invalid_approved_request');
  }

  const to = String(transfer.to ?? '');
  const from = String(transfer.from ?? '');
  const txHash = String(field(transfer, 'txHash') ?? '').toLowerCase();

  if (!H160.test(to) || !H160.test(from) || !H256.test(txHash)) throw new Error('hashi_invalid_approved_request');
  if (txHash !== requestHash.toLowerCase()) throw new Error('hashi_request_mismatch');
  if (!Array.isArray(approvals) || !approvals.length || approvals.length > 64) throw new Error('hashi_invalid_signature');

  const v: number[] = [];
  const r: string[] = [];
  const s: string[] = [];

  for (const approval of approvals) {
    if (!isObject(approval)) throw new Error('hashi_invalid_signature');

    const recovery = Number(approval.v);

    if (![0, 1, 27, 28].includes(recovery)) throw new Error('hashi_invalid_signature');

    v.push(recovery < 27 ? recovery + 27 : recovery);
    r.push(toHex32(approval.r));
    s.push(toHex32(approval.s));
  }

  return { currency, amount: unsignedInteger(transfer.amount), to: to.toLowerCase(), from: from.toLowerCase(), txHash, v, r, s };
}

/**
 * Status of an incoming request from `ethBridge_getRequests([ethTxHash], 0, true)`: null while the peers have not
 * imported the deposit, else the status and the SORA account it pays.
 */
export function parseIncomingRequest(
  answer: unknown,
  ethTxHash: string
): { status: HashiRequestStatus; to: string; assetId: string; amount: bigint } | null {
  const rows = unwrapRpcResult(answer);

  if (!Array.isArray(rows)) throw new Error('hashi_invalid_request');
  if (!rows.length) return null;
  if (!Array.isArray(rows[0]) || rows[0].length !== 2) throw new Error('hashi_invalid_request');

  const [request, statusValue] = rows[0] as [unknown, unknown];
  const status = parseRequestStatus(statusValue);
  const incoming = isObject(request) ? (request.Incoming ?? request.incoming) : undefined;

  if (!status || !Array.isArray(incoming) || !isObject(incoming[0])) throw new Error('hashi_invalid_request');

  const transfer = (incoming[0].Transfer ?? incoming[0].transfer) as Record<string, unknown> | undefined;

  if (!isObject(transfer)) throw new Error('hashi_request_not_transfer');
  if (String(field(transfer, 'txHash') ?? '').toLowerCase() !== ethTxHash.toLowerCase()) throw new Error('hashi_request_mismatch');

  const assetId = String(field(transfer, 'assetId') ?? '').toLowerCase();

  if (!ASSET_ID.test(assetId)) throw new Error('hashi_invalid_request');

  return { status, to: String(transfer.to ?? ''), assetId, amount: unsignedInteger(transfer.amount) };
}

type EventLike = {
  phase: { isApplyExtrinsic: boolean; asApplyExtrinsic: { toNumber: () => number } };
  event: { section: string; method: string; data: readonly { toHex?: () => string; toString: () => string }[] };
};

/** The outcome of one extrinsic, from the events of its block. */
export function readSoraExtrinsicOutcome(
  events: readonly EventLike[],
  extrinsicIndex: number
): { success: boolean; requestHash: string | null; dispatchFailed?: true } {
  const own = events.filter(({ phase }) => phase.isApplyExtrinsic && phase.asApplyExtrinsic.toNumber() === extrinsicIndex);

  return readSoraEventsOutcome(own.map(({ event }) => event));
}

/** The outcome of an extrinsic from its own events (polkadot-js passes these to `send` callbacks). */
export function readSoraEventsOutcome(
  events: readonly { section: string; method: string; data: readonly { toHex?: () => string; toString: () => string }[] }[]
): { success: boolean; requestHash: string | null; dispatchFailed?: true } {
  const success = events.some(({ section, method }) => section === 'system' && method === 'ExtrinsicSuccess');
  const failed = events.some(({ section, method }) => section === 'system' && method === 'ExtrinsicFailed');
  const registered = events.filter(({ section, method }) => section === 'ethBridge' && method === 'RequestRegistered');

  if (failed && !success) return { success: false, requestHash: null, dispatchFailed: true };
  if (!success || failed || registered.length !== 1) return { success: false, requestHash: null };

  const value = registered[0].data[0];
  const hash = (value?.toHex?.() ?? value?.toString() ?? '').toLowerCase();

  return H256.test(hash) ? { success: true, requestHash: hash } : { success: false, requestHash: null };
}

const STATUSES: readonly HashiTransferStatus[] = [
  'sora-pending',
  'awaiting-approvals',
  'ready-to-claim',
  'claim-pending',
  'approve-pending',
  'ready-to-deposit',
  'deposit-pending',
  'awaiting-sora',
  'complete',
  'failed',
];
const OUTGOING_STATUSES = new Set<HashiTransferStatus>([
  'sora-pending',
  'awaiting-approvals',
  'ready-to-claim',
  'claim-pending',
  'complete',
  'failed',
]);
const INCOMING_STATUSES = new Set<HashiTransferStatus>([
  'approve-pending',
  'ready-to-deposit',
  'deposit-pending',
  'awaiting-sora',
  'complete',
  'failed',
]);

/** A transfer that still needs the chain or the user; one in doubt blocks the next send from the same wallet. */
export const isOpenTransfer = (record: Pick<HashiTransferRecord, 'status'>): boolean =>
  record.status !== 'complete' && record.status !== 'failed';

/** Records whose outcome is not known: nothing is signed for this wallet and direction until they resolve. */
export const isUnresolvedSend = (record: Pick<HashiTransferRecord, 'status'>): boolean =>
  record.status === 'sora-pending' || record.status === 'claim-pending' || record.status === 'approve-pending' ||
  record.status === 'deposit-pending';

const optionalHash = (value: unknown, pattern: RegExp): boolean =>
  value === undefined || (typeof value === 'string' && pattern.test(value));

/** Reads the stored records, dropping anything malformed instead of trusting it. */
export function parseTransferRecords(value: unknown): HashiTransferRecords {
  if (!isObject(value)) return {};

  const records: HashiTransferRecords = {};

  for (const [id, item] of Object.entries(value)) {
    if (!isObject(item) || item.id !== id || !/^[\w-]{8,64}$/.test(id)) continue;

    const direction = item.direction;
    const status = item.status as HashiTransferStatus;

    if (direction !== 'sora-to-ethereum' && direction !== 'ethereum-to-sora') continue;
    if (!STATUSES.includes(status)) continue;
    if (!(direction === 'sora-to-ethereum' ? OUTGOING_STATUSES : INCOMING_STATUSES).has(status)) continue;
    if (typeof item.assetId !== 'string' || !ASSET_ID.test(item.assetId)) continue;
    if (typeof item.soraAmount !== 'string' || !UNSIGNED.test(item.soraAmount)) continue;
    if (typeof item.ethereumAmount !== 'string' || !UNSIGNED.test(item.ethereumAmount)) continue;
    if (typeof item.ethereumAddress !== 'string' || !H160.test(item.ethereumAddress)) continue;
    if (typeof item.soraAddress !== 'string' || !item.soraAddress) continue;
    if (typeof item.symbol !== 'string') continue;
    if (!Number.isInteger(item.soraPrecision) || !Number.isInteger(item.ethereumPrecision)) continue;
    if (!Number.isFinite(item.createdAt) || !Number.isFinite(item.updatedAt)) continue;
    if (!optionalHash(item.soraTxHash, H256) || !optionalHash(item.soraBlockHash, H256)) continue;
    if (!optionalHash(item.requestHash, H256) || !optionalHash(item.ethTxHash, H256)) continue;
    if (item.approveTxHashes !== undefined && (!Array.isArray(item.approveTxHashes) || !item.approveTxHashes.every((hash) => typeof hash === 'string' && H256.test(hash)))) continue;
    if (item.approvedEthereumFee !== undefined && (typeof item.approvedEthereumFee !== 'string' || !UNSIGNED.test(item.approvedEthereumFee))) continue;
    if (item.tokenAddress !== undefined && (typeof item.tokenAddress !== 'string' || !H160.test(item.tokenAddress))) continue;
    if (item.ethNonce !== undefined && !(Number.isSafeInteger(item.ethNonce) && (item.ethNonce as number) >= 0)) continue;
    // A record whose next step depends on a hash it does not have cannot be followed.
    if (status === 'sora-pending' && !item.soraTxHash) continue;
    if ((status === 'awaiting-approvals' || status === 'ready-to-claim') && !item.requestHash) continue;
    const missingDeposit = direction === 'ethereum-to-sora' && item.error === 'hashi_broadcast_dropped' &&
      (status === 'ready-to-deposit' || status === 'deposit-pending');
    if ((status === 'claim-pending' || status === 'deposit-pending' || status === 'awaiting-sora') && !item.ethTxHash && !missingDeposit) continue;
    if (status === 'approve-pending' && !(item.approveTxHashes as string[] | undefined)?.length) continue;

    const record = { ...item } as unknown as HashiTransferRecord;
    if (missingDeposit) record.status = 'deposit-pending';
    for (const field of ['soraSignedAtBlock', 'soraNonce', 'soraScannedThrough', 'soraExpiresByBlock'] as const) {
      const n = record[field];
      if (n !== undefined && (!Number.isSafeInteger(n) || n < 0)) delete record[field];
    }
    if (record.soraScannedThrough !== undefined && record.soraScannedThrough < (record.soraSignedAtBlock ?? 0)) delete record.soraScannedThrough;
    if (record.soraExpiresByBlock !== undefined && record.soraExpiresByBlock <= (record.soraSignedAtBlock ?? 0)) delete record.soraExpiresByBlock;
    records[id] = record;
  }

  return records;
}
