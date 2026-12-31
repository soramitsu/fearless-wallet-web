import { UNIVERSAL_WALLET_BITCOIN_ESPLORA_ENDPOINTS } from '@/consts/universalWallet';
import { bitcoinAddressKey, isBitcoinScanAddress, type BitcoinNetworkKind } from '@/util/bitcoin';
import {
  EndpointFailover,
  isRequestRefusal,
  isRetryableHttpStatus,
  parseRetryAfterMs,
  withRequestTimeout,
  type EndpointFailoverOptions,
} from '@/util/endpointFailover';

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

type BitcoinEsploraStats = {
  funded_txo_count: number;
  funded_txo_sum: number;
  spent_txo_count: number;
  spent_txo_sum: number;
  tx_count: number;
};

type BitcoinEsploraAddress = {
  address: string;
  chain_stats: BitcoinEsploraStats;
  mempool_stats: BitcoinEsploraStats;
};

type BitcoinAddressBalance = {
  confirmedSats: number;
  mempoolSats: number;
  totalSats: number;
};

type BitcoinEsploraTxStatus = {
  block_hash?: string;
  block_height?: number;
  block_time?: number;
  confirmed: boolean;
};

type BitcoinEsploraUtxo = {
  status: BitcoinEsploraTxStatus;
  txid: string;
  value: number;
  vout: number;
};

type BitcoinEsploraTransaction = {
  fee?: number;
  locktime?: number;
  size?: number;
  status: BitcoinEsploraTxStatus;
  txid: string;
  version?: number;
  vin?: unknown[];
  vout?: unknown[];
  weight?: number;
};

type BitcoinFeeEstimates = Record<string, number>;

type BitcoinTransactionQuery = {
  /** Only confirmed transactions, from the newest one. */
  confirmedOnly?: boolean;
  lastSeenTxid?: string | null;
  mempool?: boolean;
};

type BitcoinOutspend = {
  spent: boolean;
  status?: BitcoinEsploraTxStatus;
  txid?: string;
};

type BitcoinEsploraClientOptions = {
  baseUrl?: string;
  baseUrls?: readonly string[];
  failover?: EndpointFailoverOptions;
  fetchFn?: FetchLike;
  network?: BitcoinNetworkKind;
  requestTimeoutMs?: number;
};

const MAX_BITCOIN_SATOSHIS = 2_100_000_000_000_000;
const MAX_BITCOIN_INDEXER_JSON_BYTES = 32 * 1024 * 1024;
const MAX_BITCOIN_BROADCAST_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
// bitcoind answers a rebroadcast of a transaction it already has with one of
// these rejections; for the sender they mean the transaction is out there.
const ALREADY_KNOWN_BROADCAST =
  /txn-already-in-mempool|txn-already-known|already in block chain|outputs already in utxo set/iu;
// bitcoind's verdict on the transaction, as Esplora passes it on. A 400 without one is the indexer's own failure, which
// can come after its node took the transaction.
const NODE_VERDICT = /RPC error/iu;
// Verdicts that depend on the coins and the mempool of the node that answers. A second copy of the request (see
// isRequestRefusal) can get one after another node, or this one before a block, took the first.
const VERDICT_ON_NODE_STATE = /already|missing|spent|mempool|replacement/iu;

class BitcoinIndexerError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: unknown,
    readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = 'BitcoinIndexerError';
  }
}

/**
 * `ambiguous` means at least one endpoint may have accepted the transaction
 * (timeout, network error, throttling or a server error) and none confirmed
 * it, so the sender must not sign a different spend of the same payment.
 */
class BitcoinBroadcastError extends Error {
  constructor(
    message: 'bitcoin_broadcast_ambiguous' | 'bitcoin_broadcast_rejected',
    readonly ambiguous: boolean,
    readonly reason?: string
  ) {
    super(message);
    this.name = 'BitcoinBroadcastError';
  }
}

class BitcoinEsploraClient {
  private readonly endpoints: EndpointFailover;
  private readonly fetchFn: FetchLike;
  private readonly network: BitcoinNetworkKind;
  private readonly requestTimeoutMs: number;

  constructor({
    baseUrl,
    baseUrls,
    failover,
    fetchFn = globalThis.fetch.bind(globalThis),
    network = 'mainnet',
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  }: BitcoinEsploraClientOptions = {}) {
    this.network = network;
    this.endpoints = new EndpointFailover(
      (baseUrl ? [baseUrl] : baseUrls ?? UNIVERSAL_WALLET_BITCOIN_ESPLORA_ENDPOINTS[network]).map(normalizeBaseUrl),
      failover
    );
    this.fetchFn = fetchFn;
    this.requestTimeoutMs = requestTimeoutMs;
  }

  get baseUrls(): readonly string[] {
    return this.endpoints.endpoints;
  }

  async getAddress(address: string): Promise<BitcoinEsploraAddress> {
    return normalizeAddressResponse(await this.requestJson(`/address/${normalizeAddress(address, this.network)}`), address);
  }

  async getBalance(address: string): Promise<BitcoinAddressBalance> {
    const { chain_stats: chainStats, mempool_stats: mempoolStats } = await this.getAddress(address);
    const confirmedSats = chainStats.funded_txo_sum - chainStats.spent_txo_sum;
    const mempoolSats = mempoolStats.funded_txo_sum - mempoolStats.spent_txo_sum;

    return normalizeBalance({
      confirmedSats,
      mempoolSats,
      totalSats: confirmedSats + mempoolSats,
    });
  }

  async getUtxos(address: string): Promise<BitcoinEsploraUtxo[]> {
    const response = await this.requestJson(`/address/${normalizeAddress(address, this.network)}/utxo`);

    if (!Array.isArray(response)) throw new BitcoinIndexerError('invalid_utxo_response');

    return response.map(normalizeUtxo);
  }

  async getTransactions(
    address: string,
    { confirmedOnly = false, lastSeenTxid, mempool = false }: BitcoinTransactionQuery = {}
  ): Promise<BitcoinEsploraTransaction[]> {
    const normalizedAddress = normalizeAddress(address, this.network);
    const path = mempool
      ? `/address/${normalizedAddress}/txs/mempool`
      : lastSeenTxid
        ? `/address/${normalizedAddress}/txs/chain/${normalizeTxid(lastSeenTxid)}`
        : `/address/${normalizedAddress}/txs${confirmedOnly ? '/chain' : ''}`;
    const response = await this.requestJson(path);

    if (!Array.isArray(response)) throw new BitcoinIndexerError('invalid_transactions_response');

    return response.map(normalizeTransaction);
  }

  async getFeeEstimates(): Promise<BitcoinFeeEstimates> {
    const response = await this.requestJson('/fee-estimates');

    if (!isRecord(response)) throw new BitcoinIndexerError('invalid_fee_estimates_response');

    return Object.entries(response).reduce<BitcoinFeeEstimates>((result, [target, value]) => {
      if (!/^\d+$/.test(target) || typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new BitcoinIndexerError('invalid_fee_estimates_response');
      }
      result[target] = value;

      return result;
    }, {});
  }

  /**
   * `null` when the service does not have the transaction (404). Its shorter
   * route /tx/:txid/status cannot tell: it answers `{"confirmed":false}` for a
   * transaction that does not exist.
   */
  async getTransactionStatus(txid: string): Promise<BitcoinEsploraTxStatus | null> {
    const requested = normalizeTxid(txid);
    const response = await this.requestJson(`/tx/${requested}`, { notFoundAsNull: true });

    if (response === null) return null;

    const transaction = normalizeTransaction(response);
    if (transaction.txid !== requested) throw new BitcoinIndexerError('transaction_mismatch');

    return transaction.status;
  }

  async getOutspend(txid: string, vout: number): Promise<BitcoinOutspend> {
    const response = await this.requestJson(`/tx/${normalizeTxid(txid)}/outspend/${requireVout(vout, 'invalid_vout')}`);

    if (!isRecord(response) || typeof response.spent !== 'boolean') {
      throw new BitcoinIndexerError('invalid_outspend_response');
    }

    return {
      spent: response.spent,
      status: response.status == null ? undefined : normalizeStatus(response.status),
      txid: response.txid == null ? undefined : normalizeTxid(requireString(response.txid, 'invalid_outspend_response')),
    };
  }

  /**
   * Posts the signed transaction to each endpoint in turn until one accepts it.
   * Rebroadcasting the same signed bytes is idempotent, so a timeout on one
   * endpoint is retried on the next. `expectedTxid` lets an "already known"
   * rejection count as success.
   */
  async broadcastTransaction(txHex: string, expectedTxid?: string, assertCurrent?: () => void): Promise<string> {
    const body = normalizeTxHex(txHex);
    const expected = expectedTxid === undefined ? undefined : normalizeTxid(expectedTxid);
    let ambiguous = false;
    let reason: string | undefined;

    for (const baseUrl of this.endpoints.endpoints) {
      assertCurrent?.();
      let reply: { response: Response; text: string };

      try {
        reply = await this.withDeadline(async (signal) => {
          const response = await this.fetchFn(`${baseUrl}/tx`, {
            body,
            headers: { 'content-type': 'text/plain' },
            method: 'POST',
            signal,
          });
          const text = await readBoundedText(response, MAX_BITCOIN_BROADCAST_RESPONSE_BYTES, 'bitcoin_broadcast_response_too_large');
          return { response, text };
        });
      } catch {
        ambiguous = true;
        continue;
      }

      const { response, text } = reply;
      if (response.ok) {
        try {
          return normalizeTxid(text.trim());
        } catch {
          ambiguous = true;
          continue;
        }
      }
      if (expected && ALREADY_KNOWN_BROADCAST.test(text)) return expected;
      if (
        isRetryableHttpStatus(response.status) ||
        (!isRequestRefusal(response.status) && (!NODE_VERDICT.test(text) || VERDICT_ON_NODE_STATE.test(text)))
      ) {
        ambiguous = true;
        continue;
      }

      reason = text.trim().slice(0, 300) || `http_${response.status}`;
    }

    throw new BitcoinBroadcastError(
      ambiguous ? 'bitcoin_broadcast_ambiguous' : 'bitcoin_broadcast_rejected',
      ambiguous,
      reason
    );
  }

  private async requestJson(path: string, { notFoundAsNull = false } = {}): Promise<unknown> {
    return this.endpoints.run(
      (baseUrl) => this.withDeadline(async (signal) => {
        const response = await this.fetchFn(`${baseUrl}${path}`, { signal });

        if (notFoundAsNull && response.status === 404) {
          await response.body?.cancel().catch(() => undefined);

          return null;
        }

        if (!response.ok) {
          // Error pages are often plain text; the status, not the body, decides.
          throw new BitcoinIndexerError(
            `bitcoin_indexer_http_${response.status}`,
            response.status,
            await readJson(response).catch(() => undefined),
            parseRetryAfterMs(response.headers.get('retry-after'))
          );
        }

        return readJson(response);
      }),
      {
        isRetryable: isRetryableIndexerError,
        retryAfterMs: (error) => (error instanceof BitcoinIndexerError ? error.retryAfterMs : undefined),
      }
    ).catch((error: unknown) => {
      throw unwrapFailover(error);
    });
  }

  private withDeadline<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return withRequestTimeout(request, this.requestTimeoutMs, () => new BitcoinIndexerError('bitcoin_indexer_timeout'));
  }
}

// A service that turns this client away says nothing about the address or transaction asked for.
const READ_REFUSALS: ReadonlySet<number | undefined> = new Set([401, 402, 403, 451]);

/** Reads only: the next indexer may answer. A broadcast decides by its own rules. */
function isRetryableIndexerError(error: unknown): boolean {
  if (error instanceof BitcoinIndexerError) {
    // A proxy error page instead of JSON is an outage of that endpoint.
    return isRetryableHttpStatus(error.status) || READ_REFUSALS.has(error.status) || error.message === 'invalid_json' || error.message === 'bitcoin_indexer_timeout';
  }

  // fetch rejects with TypeError on network failure.
  return true;
}

function unwrapFailover(error: unknown): unknown {
  if (error instanceof Error && error.name === 'EndpointFailoverError') {
    const lastError = (error as Error & { lastError?: unknown }).lastError;

    return lastError instanceof BitcoinIndexerError ? lastError : new BitcoinIndexerError('bitcoin_indexer_unavailable');
  }

  return error;
}

function normalizeBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const isLoopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';

  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) || url.username || url.password) {
    throw new BitcoinIndexerError('invalid_base_url');
  }

  url.search = '';
  url.hash = '';

  return url.toString().replace(/\/+$/, '');
}

function normalizeAddress(address: string, network: BitcoinNetworkKind): string {
  if (!isBitcoinScanAddress(address, network)) throw new BitcoinIndexerError('invalid_address');

  return encodeURIComponent(bitcoinAddressKey(address));
}

function normalizeTxid(txid: string): string {
  if (!/^[0-9a-f]{64}$/iu.test(txid)) throw new BitcoinIndexerError('invalid_txid');

  return txid.toLowerCase();
}

function normalizeTxHex(txHex: string): string {
  if (!/^(?:[0-9a-f]{2})+$/iu.test(txHex) || txHex.length > 800_000) throw new BitcoinIndexerError('invalid_tx_hex');

  return txHex.toLowerCase();
}

function normalizeAddressResponse(response: unknown, requestedAddress: string): BitcoinEsploraAddress {
  if (!isRecord(response)) throw new BitcoinIndexerError('invalid_address_response');

  const address = requireString(response.address, 'invalid_address_response');
  if (bitcoinAddressKey(address) !== bitcoinAddressKey(requestedAddress)) throw new BitcoinIndexerError('address_mismatch');

  return {
    address,
    chain_stats: normalizeStats(response.chain_stats),
    mempool_stats: normalizeStats(response.mempool_stats),
  };
}

function normalizeUtxo(response: unknown): BitcoinEsploraUtxo {
  if (!isRecord(response)) throw new BitcoinIndexerError('invalid_utxo_response');

  return {
    status: normalizeStatus(response.status),
    txid: normalizeTxid(requireString(response.txid, 'invalid_utxo_response')),
    value: requireSafeInteger(response.value, 'invalid_utxo_response'),
    vout: requireVout(response.vout, 'invalid_utxo_response'),
  };
}

function normalizeTransaction(response: unknown): BitcoinEsploraTransaction {
  if (!isRecord(response)) throw new BitcoinIndexerError('invalid_transactions_response');

  return {
    fee: optionalSafeInteger(response.fee, 'invalid_transactions_response'),
    locktime: optionalSafeInteger(response.locktime, 'invalid_transactions_response'),
    size: optionalSafeInteger(response.size, 'invalid_transactions_response'),
    status: normalizeStatus(response.status),
    txid: normalizeTxid(requireString(response.txid, 'invalid_transactions_response')),
    version: optionalSafeInteger(response.version, 'invalid_transactions_response'),
    vin: Array.isArray(response.vin) ? response.vin : undefined,
    vout: Array.isArray(response.vout) ? response.vout : undefined,
    weight: optionalSafeInteger(response.weight, 'invalid_transactions_response'),
  };
}

function normalizeStats(value: unknown): BitcoinEsploraStats {
  if (!isRecord(value)) throw new BitcoinIndexerError('invalid_stats_response');

  return {
    funded_txo_count: requireSafeInteger(value.funded_txo_count, 'invalid_stats_response'),
    funded_txo_sum: requireSafeInteger(value.funded_txo_sum, 'invalid_stats_response'),
    spent_txo_count: requireSafeInteger(value.spent_txo_count, 'invalid_stats_response'),
    spent_txo_sum: requireSafeInteger(value.spent_txo_sum, 'invalid_stats_response'),
    tx_count: requireSafeInteger(value.tx_count, 'invalid_stats_response'),
  };
}

function normalizeStatus(value: unknown): BitcoinEsploraTxStatus {
  if (!isRecord(value)) throw new BitcoinIndexerError('invalid_status_response');

  const confirmed = value.confirmed;
  if (typeof confirmed !== 'boolean') throw new BitcoinIndexerError('invalid_status_response');

  return {
    block_hash: optionalString(value.block_hash, 'invalid_status_response'),
    block_height: optionalSafeInteger(value.block_height, 'invalid_status_response'),
    block_time: optionalSafeInteger(value.block_time, 'invalid_status_response'),
    confirmed,
  };
}

async function readJson(response: Response): Promise<unknown> {
  const text = await readBoundedText(response, MAX_BITCOIN_INDEXER_JSON_BYTES, 'bitcoin_indexer_response_too_large');
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch {
    throw new BitcoinIndexerError('invalid_json', response.status, text);
  }
}

async function readBoundedText(response: Response, maxBytes: number, errorCode: string): Promise<string> {
  const contentLength = response.headers.get('content-length');

  if (contentLength !== null) {
    if (!/^(?:0|[1-9]\d*)$/u.test(contentLength) || Number(contentLength) > maxBytes) {
      throw new BitcoinIndexerError(errorCode, response.status);
    }
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new BitcoinIndexerError(errorCode, response.status);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;

  chunks.forEach((chunk) => {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  });

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new BitcoinIndexerError('invalid_json', response.status);
  }
}

function normalizeBalance(balance: BitcoinAddressBalance): BitcoinAddressBalance {
  if (
    !Number.isSafeInteger(balance.confirmedSats) ||
    balance.confirmedSats < 0 ||
    balance.confirmedSats > MAX_BITCOIN_SATOSHIS ||
    !Number.isSafeInteger(balance.mempoolSats) ||
    Math.abs(balance.mempoolSats) > MAX_BITCOIN_SATOSHIS ||
    !Number.isSafeInteger(balance.totalSats) ||
    balance.totalSats < 0 ||
    balance.totalSats > MAX_BITCOIN_SATOSHIS
  ) {
    throw new BitcoinIndexerError('invalid_balance_response');
  }

  return balance;
}

function requireString(value: unknown, errorCode: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new BitcoinIndexerError(errorCode);

  return value;
}

function optionalString(value: unknown, errorCode: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new BitcoinIndexerError(errorCode);

  return value;
}

function requireSafeInteger(value: unknown, errorCode: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new BitcoinIndexerError(errorCode);

  return value as number;
}

function optionalSafeInteger(value: unknown, errorCode: string): number | undefined {
  if (value === undefined || value === null) return undefined;

  return requireSafeInteger(value, errorCode);
}

function requireVout(value: unknown, errorCode: string): number {
  const vout = requireSafeInteger(value, errorCode);
  if (vout > 0xffffffff) throw new BitcoinIndexerError(errorCode);

  return vout;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export {
  BitcoinBroadcastError,
  BitcoinEsploraClient,
  BitcoinIndexerError,
  type BitcoinAddressBalance,
  type BitcoinEsploraAddress,
  type BitcoinEsploraStats,
  type BitcoinEsploraTransaction,
  type BitcoinEsploraTxStatus,
  type BitcoinEsploraUtxo,
  type BitcoinFeeEstimates,
  type BitcoinOutspend,
  type BitcoinTransactionQuery,
};
