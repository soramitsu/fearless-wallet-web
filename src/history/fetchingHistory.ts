import axios from 'axios';
import { formatEther } from 'ethers';
import {
  SolanaIndexerClient,
  type SolanaWalletTransactionRecord,
} from '@extension-base/services/solana-indexer-service';
import { BitcoinEsploraClient, type BitcoinEsploraTransaction } from '@extension-base/services/bitcoin-indexer-service';
import { IrohaToriiWalletClient } from '@extension-base/services/iroha-torii-service';
import { isSoraPage } from './accountHistory';
import { fetchBlockscoutHistory, fetchVicscanHistory } from './evmExplorerHistory';
import { etherscanStatus, evmQuantity } from './evmHistory';
import { fetchSolanaRpcHistory } from './solanaRpcHistory';
import { dataApiRequestConfig, getEthereumExplorerApiKey, oklinkApiHeaders } from './dataApiPolicy';
import type {
  SubqueryHistory,
  GiantsquidHistoryItem,
  HistoryElement,
  HistoryServiceType,
  NetworkName,
  EthereumHistoryData,
  EthereumHistoryResponse,
  EthereumTokenHistoryData,
  SoraHistoryElement,
  X1HistoryElement,
  ZetaHistory,
} from '@/interfaces';
import { includesWrappedBitcoin } from '@/util/bitcoinRecovery';
import { bitcoinAddressKey, isBitcoinAddress, isBitcoinScanAddress, type BitcoinNetworkKind } from '@/util/bitcoin';
import BaseApi from '@/util/BaseApi';
import { SEC1 } from '@/consts/time';
import { UNIVERSAL_WALLET_BITCOIN_ESPLORA_ENDPOINTS, UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { isIrohaI105Address } from '@/util/iroha';
import {
  computedGiantSquidRequest,
  computedSoraRequest,
  computedSubqueryRequest,
  computedSubsquidRequest,
} from '@/history/requests';

type BitcoinParsedOutput = {
  address: string;
  value: number;
};

type IrohaNetworkKind = 'taira' | 'nexus';

// txlist says whether a transaction failed; tokentx lists only transfers that happened and has neither field.
type EthereumHistoryRow = EthereumTokenHistoryData & Partial<Pick<EthereumHistoryData, 'isError' | 'txreceipt_status'>>;

const BITCOIN_ESPLORA_HISTORY_PAGE_SIZE = 25;
/** mempool.space puts this many transactions on an address's first page, pending ones included. */
const BITCOIN_FIRST_PAGE_TOTAL = 50;
const BITCOIN_HISTORY_ADDRESS_CONCURRENCY = 8;
const BITCOIN_HISTORY_MAX_PAGES = 12;
const MAX_IROHA_PRECISION = 28;
const MAX_IROHA_QUANTITY_DIGITS = 154;
const MAX_IROHA_QUANTITY = (1n << 511n) - 1n;
const IROHA_HISTORY_PER_PAGE = 100;
const MAX_IROHA_HISTORY_PAGES = 10;
const IROHA_MOVEMENT_FIELDS = [
  'account_id',
  'amount',
  'asset_definition_id',
  'block_height',
  'direction',
  'movement_index',
  'result_ok',
  'status',
  'timestamp_ms',
  'tx_hash',
  'type',
] as const;
// Indexer gateways drop the odd request (502s, rate limits, timeouts); retry those before showing no history.
const TRANSIENT_HISTORY_RETRY_DELAYS_MS = [1_000, 3_000];
const TRANSIENT_HISTORY_ERROR_MESSAGES = new Set(['iroha_request_timeout', 'iroha_network_error']);

async function fetchSubqueryHistory(
  url: string,
  address: string,
  pageSize = 100,
  cursor: string | null = null
): Promise<SubqueryHistory> {
  const response = await axios.post(url, { query: computedSubqueryRequest(cursor, pageSize, address) }, dataApiRequestConfig(url));
  const page = response.data?.data?.historyElements;
  if (response.data?.errors?.length || !Array.isArray(page?.nodes) || !page.pageInfo) {
    throw new Error('invalid_subquery_history');
  }
  return page;
}

async function fetchSoraSubqueryHistory(
  url: string,
  address: string,
  networkChainId?: string
): Promise<SoraHistoryElement[] | undefined> {
  const response = await axios.post(url, {
    query: `query WalletHistory($address: String!) {
      _health { genesisHash workerReady latestIndexedAt }
      historyElements(first: 100, orderBy: TIMESTAMP_DESC, filter: { address: { equalTo: $address } }) {
        nodes { id timestamp address blockHash blockHeight networkFee module method dataFrom dataTo data execution }
      }
    }`,
    variables: { address },
  }, dataApiRequestConfig(url));
  const { _health: health, historyElements } = response.data?.data ?? {};
  if (response.data?.errors?.length || !networkChainId || health?.genesisHash !== `0x${networkChainId}` ||
      health.workerReady !== true || !Number.isFinite(health.latestIndexedAt) ||
      Math.abs(Date.now() - health.latestIndexedAt * 1000) > 3_600_000 ||
      !isSoraPage(historyElements?.nodes, address)) return undefined;
  return historyElements.nodes;
}

async function fetchGiantsquidHistory(url: string, address: string): Promise<GiantsquidHistoryItem[]> {
  const { data } = await axios.post(url, { query: computedGiantSquidRequest(address) }, dataApiRequestConfig(url));
  if (data.errors?.length || !Array.isArray(data.data?.transfers)) throw new Error('invalid_giantsquid_history');
  return data.data.transfers;
}

async function fetchSubsquidHistory(url: string, address: string): Promise<HistoryElement[]> {
  const { data } = await axios.post(url, { query: computedSubsquidRequest(address) }, dataApiRequestConfig(url));
  if (data.errors?.length || !Array.isArray(data.data?.historyElements)) throw new Error('invalid_subsquid_history');
  return data.data.historyElements;
}

async function fetchEthereumHistory(url: string, address: string, contractAddress?: string): Promise<HistoryElement[]> {
  const account = /^0x[0-9a-f]{40}$/i;
  if (!account.test(address) || (contractAddress !== undefined && !account.test(contractAddress))) {
    throw new Error('invalid_explorer_account');
  }
  const abort = new AbortController();
  const signal = abort.signal;
  const apikey = getEthereumExplorerApiKey(url);
  const params: Record<string, unknown> = {
    module: 'account',
    action: contractAddress ? 'tokentx' : 'txlist',
    contractAddress: contractAddress,
    address,
    page: 1,
    offset: 300,
    sort: 'desc',
  };

  if (!url.includes('optimistic')) {
    params.apikey = apikey;
  }

  const res = await axios.get<EthereumHistoryResponse<EthereumHistoryRow>>(url, {
    ...dataApiRequestConfig(url),
    params,
    signal,
  });

  if (res.status !== 200) {
    abort.abort();

    return [];
  }

  return res.data.result.map((row, index) => {
    const { timeStamp, value: amount, gasUsed: fee, gasPrice, from, to, hash, isError, txreceipt_status } = row;
    const timestamp = Number(timeStamp) * SEC1;
    if (
      typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash) ||
      typeof timeStamp !== 'string' || !/^\d+$/.test(timeStamp) ||
      !Number.isSafeInteger(timestamp) || timestamp <= 0 ||
      typeof from !== 'string' || typeof to !== 'string' ||
      !account.test(from) || (to !== '' && !account.test(to)) ||
      (from.toLowerCase() !== address.toLowerCase() && to.toLowerCase() !== address.toLowerCase()) ||
      (contractAddress !== undefined && row.contractAddress.toLowerCase() !== contractAddress.toLowerCase())
    ) {
      throw new Error('invalid_explorer_transaction');
    }
    const calcFee = evmQuantity(fee) * evmQuantity(gasPrice);
    if (calcFee >= 1n << 256n) throw new Error('invalid_explorer_fee');

    return {
      address,
      id: String(index),
      timestamp: String(timestamp),
      success: etherscanStatus(contractAddress !== undefined, isError, txreceipt_status),
      blockHash: hash,
      transfer: {
        amount: evmQuantity(amount).toString(),
        fee: formatEther(calcFee),
        from,
        to,
      },
    };
  });
}

export async function fetchX1History(url: string, address: string): Promise<HistoryElement[]> {
  const headers = oklinkApiHeaders(url);
  const prepUrl = new URL(url);
  prepUrl.searchParams.set('address', address);
  const res = await axios.get<X1HistoryElement>(prepUrl.href, { ...dataApiRequestConfig(url), headers });
  const result: HistoryElement[] = [];

  res.data.data[0].transactionLists.forEach((el, index) => {
    result.push({
      address,
      id: String(index),
      timestamp: (new Date(+el.transactionTime).getTime() / 1000).toString(),
      success: el.state === 'success',
      blockHash: el.txId,
      transfer: {
        amount: el.amount,
        from: el.from,
        to: el.to,
        fee: el.txFee,
      },
    });
  });

  return result;
}

async function fetchSoraHistory(url: string, address: string) {
  const { data } = await axios.post(url, { query: computedSoraRequest(address) }, dataApiRequestConfig(url));
  const rows = data?.data?.historyElements;
  if (data?.errors?.length || !isSoraPage(rows, address)) return undefined;
  return rows;
}

async function fetchZetaHistory(url: string, address: string) {
  const prepUrl = `${url}${encodeURIComponent(address)}/transactions`;
  const res = await axios.get<ZetaHistory>(prepUrl, dataApiRequestConfig(url));
  const result: HistoryElement[] = [];

  res.data.items.forEach((el, index) => {
    result.push({
      address,
      id: String(index),
      timestamp: (new Date(el.timestamp).getTime() / 1000).toString(), //to seconds
      success: el.status === 'ok',
      blockHash: el.hash,
      transfer: {
        amount: el.value,
        from: el.from.hash,
        to: el.to.hash,
        fee: el.fee.value,
      },
    });
  });

  return result;
}

async function fetchSolanaHistory(
  url: string,
  address: string,
  assetId: string,
  isUtility: boolean
): Promise<HistoryElement[]> {
  const signal = AbortSignal.timeout(8_000);
  const client = new SolanaIndexerClient(url, (input, init) => fetch(input, { ...init, signal }));

  await client.verifyServiceInfo();

  const { transactions, wallet } = await client.getTransactions(address, { limit: 100 });
  if (wallet !== address || !Array.isArray(transactions)) throw new Error('invalid_solana_indexer_history');

  return transactions.reduce<HistoryElement[]>((result, transaction) => {
    const historyElement = toSolanaHistoryElement(transaction, address, assetId, isUtility);

    if (historyElement) result.push(historyElement);

    return result;
  }, []);
}

function toSolanaHistoryElement(
  transaction: SolanaWalletTransactionRecord,
  address: string,
  assetId: string,
  isUtility: boolean
): HistoryElement | null {
  const amount = getSolanaTransactionAmount(transaction, assetId, isUtility);

  if (!amount) return null;

  const isOutgoing = amount.startsWith('-');
  const absoluteAmount = getAbsoluteIntegerString(amount);

  return {
    address,
    blockHash: transaction.signature,
    extrinsicHash: transaction.signature,
    id: transaction.signature,
    success: transaction.status === 'success',
    timestamp: transaction.timestamp.toString(),
    transfer: {
      amount: absoluteAmount,
      fee: transaction.feeLamports ?? '0',
      from: isOutgoing ? address : '',
      to: isOutgoing ? '' : address,
    },
  };
}

function getSolanaTransactionAmount(
  transaction: SolanaWalletTransactionRecord,
  assetId: string,
  isUtility: boolean
): string | null {
  if (isUtility) return normalizeSolanaAmountDelta(transaction.nativeBalanceChangeLamports);

  const tokenDelta = transaction.tokenBalanceChanges.reduce<bigint | null>((result, { mint, amountDelta }) => {
    if (mint !== assetId) return result;

    const delta = toBigIntOrNull(amountDelta);

    if (delta === null) return result;

    return (result ?? 0n) + delta;
  }, null);

  if (tokenDelta === null || tokenDelta === 0n) return null;

  return tokenDelta.toString();
}

function normalizeSolanaAmountDelta(value: string | null | undefined): string | null {
  const amount = toBigIntOrNull(value);

  if (amount === null || amount === 0n) return null;

  return amount.toString();
}

function getAbsoluteIntegerString(value: string): string {
  const amount = BigInt(value);

  return (amount < 0n ? -amount : amount).toString();
}

function toBigIntOrNull(value: string | null | undefined): bigint | null {
  if (value == null) return null;

  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

async function fetchBitcoinHistory(
  url: string,
  addresses: readonly string[],
  networkName: NetworkName,
  assetId: string,
  isUtility: boolean
): Promise<HistoryElement[]> {
  if (!isUtility || assetId !== 'BTC') return [];

  const network = getBitcoinNetworkKind(networkName);
  if (!addresses.length || !isBitcoinAddress(addresses[0], network)) return [];
  if (addresses.some((address) => !isBitcoinScanAddress(address, network))) return [];
  const unique = Array.from(new Set(addresses.map(bitcoinAddressKey)));
  const native = unique.filter((address) => isBitcoinAddress(address, network));
  if (native.length > 2_000 || unique.length - native.length > 2_000) {
    throw new Error('too_many_bitcoin_history_addresses');
  }
  // Cached discovery can outlive a change of preference.
  const includeWrapped = unique.length !== native.length && await includesWrappedBitcoin(addresses[0]);
  const normalizedAddresses = includeWrapped ? unique : native;

  // The built-in indexers back each other up. Any other one is asked alone, so nobody else learns the addresses.
  const builtIn: readonly string[] = UNIVERSAL_WALLET_BITCOIN_ESPLORA_ENDPOINTS[network];
  const client = new BitcoinEsploraClient({ baseUrls: builtIn.includes(url) ? builtIn : [url], network, failover: { rounds: 3 } });
  const transactionPages = await fetchBitcoinAddressTransactionPages(client, normalizedAddresses);
  if (includeWrapped && !await includesWrappedBitcoin(addresses[0])) throw new Error('bitcoin_scan_preference_changed');
  // Unconfirmed transactions have no block time yet but are the newest, so they lead the list.
  const sortTime = (transaction: BitcoinEsploraTransaction) => transaction.status.block_time ?? Number.MAX_SAFE_INTEGER;
  const transactions = Array.from(
    transactionPages
      .reduce<Map<string, BitcoinEsploraTransaction>>((result, page) => {
        page.forEach((transaction) => {
          const existing = result.get(transaction.txid);

          if (existing && JSON.stringify(existing) !== JSON.stringify(transaction)) {
            throw new Error('bitcoin_history_transaction_mismatch');
          }

          result.set(transaction.txid, transaction);
        });

        return result;
      }, new Map())
      .values()
  ).sort((left, right) => sortTime(right) - sortTime(left));

  return transactions.reduce<HistoryElement[]>((result, transaction) => {
    const historyElement = toBitcoinHistoryElement(transaction, unique);

    if (historyElement) result.push(historyElement);

    return result;
  }, []);
}

async function fetchBitcoinAddressTransactionPages(
  client: BitcoinEsploraClient,
  addresses: readonly string[]
): Promise<BitcoinEsploraTransaction[][]> {
  const transactionPages: BitcoinEsploraTransaction[][] = [];

  for (let offset = 0; offset < addresses.length; offset += BITCOIN_HISTORY_ADDRESS_CONCURRENCY) {
    const batch = addresses.slice(offset, offset + BITCOIN_HISTORY_ADDRESS_CONCURRENCY);

    transactionPages.push(
      ...(await Promise.all(batch.map((address) => fetchBitcoinTransactionPages(client, address, addresses[0]))))
    );
  }

  return transactionPages;
}

async function fetchBitcoinTransactionPages(
  client: BitcoinEsploraClient,
  address: string,
  primary: string
): Promise<BitcoinEsploraTransaction[]> {
  const transactions: BitcoinEsploraTransaction[] = [];
  const seenTxids = new Set<string>();
  const seenCursors = new Set<string>();
  let lastSeenTxid: string | null = null;
  let confirmedOnly = false;

  for (let pageIndex = 0; pageIndex < BITCOIN_HISTORY_MAX_PAGES; pageIndex++) {
    if (!isBitcoinAddress(address) && !(await includesWrappedBitcoin(primary))) throw new Error('bitcoin_scan_preference_changed');
    const page = await client.getTransactions(address, lastSeenTxid ? { lastSeenTxid } : confirmedOnly ? { confirmedOnly } : undefined);

    if (page.length === 0) break;

    let hasNewTransaction = false;

    page.forEach((transaction) => {
      if (seenTxids.has(transaction.txid)) return;

      seenTxids.add(transaction.txid);
      transactions.push(transaction);
      hasNewTransaction = true;
    });

    // Esplora includes mempool entries in addition to the first 25 confirmed
    // transactions. Only the confirmed entries count toward the chain cursor.
    const confirmed = page.filter(({ status }) => status.confirmed);
    if (confirmed.length < BITCOIN_ESPLORA_HISTORY_PAGE_SIZE) {
      // Many pending transactions can push confirmed ones off a full first page. Read those from their own route.
      if (pageIndex > 0 || page.length < BITCOIN_FIRST_PAGE_TOTAL) break;
      confirmedOnly = true;
      continue;
    }

    const nextCursor = confirmed.at(-1)?.txid ?? null;

    if (!nextCursor || seenCursors.has(nextCursor) || nextCursor === lastSeenTxid || !hasNewTransaction) break;

    seenCursors.add(nextCursor);
    lastSeenTxid = nextCursor;
  }

  return transactions;
}

function toBitcoinHistoryElement(
  transaction: BitcoinEsploraTransaction,
  addresses: readonly string[]
): HistoryElement | null {
  const address = addresses[0];
  const walletAddresses = new Set(addresses.map(bitcoinAddressKey));
  const inputs = getBitcoinInputPrevouts(transaction);
  const outputs = getBitcoinOutputs(transaction);
  const sent = sumBitcoinValues(inputs, ({ address }) => walletAddresses.has(bitcoinAddressKey(address)));
  const received = sumBitcoinValues(outputs, ({ address }) => walletAddresses.has(bitcoinAddressKey(address)));

  if (sent === null || received === null || (sent === 0 && received === 0)) return null;

  const isOutgoing = sent > 0;
  const fee = transaction.fee ?? 0;
  const amount = isOutgoing ? sent - received - fee : received;

  if (!Number.isSafeInteger(fee) || fee < 0 || !Number.isSafeInteger(amount) || amount <= 0) return null;

  const counterparty = isOutgoing
    ? outputs.find((output) => !walletAddresses.has(bitcoinAddressKey(output.address)) && output.value > 0)?.address
    : inputs.find((input) => !walletAddresses.has(bitcoinAddressKey(input.address)) && input.value > 0)?.address;

  // A mempool transaction has no block yet: date it when it was seen rather than at the Unix epoch.
  const timestamp = transaction.status.block_time ?? Math.floor(Date.now() / SEC1);

  return {
    address,
    blockHash: transaction.status.block_hash,
    blockHeight: transaction.status.block_height,
    extrinsicHash: transaction.txid,
    id: transaction.txid,
    success: transaction.status.confirmed ? true : null,
    timestamp: timestamp.toString(),
    transfer: {
      amount: amount.toString(),
      fee: isOutgoing ? fee.toString() : '0',
      from: isOutgoing ? address : (counterparty ?? ''),
      to: isOutgoing ? (counterparty ?? '') : address,
    },
  };
}

function getBitcoinNetworkKind(networkName: NetworkName): BitcoinNetworkKind {
  return networkName.toLowerCase().includes('testnet') ? 'testnet' : 'mainnet';
}

function getBitcoinInputPrevouts(transaction: BitcoinEsploraTransaction): BitcoinParsedOutput[] {
  return (transaction.vin ?? []).reduce<BitcoinParsedOutput[]>((result, input) => {
    if (!isRecord(input)) return result;

    const prevout = parseBitcoinOutput(input.prevout);

    if (prevout) result.push(prevout);

    return result;
  }, []);
}

function getBitcoinOutputs(transaction: BitcoinEsploraTransaction): BitcoinParsedOutput[] {
  return (transaction.vout ?? []).reduce<BitcoinParsedOutput[]>((result, output) => {
    const parsed = parseBitcoinOutput(output);

    if (parsed) result.push(parsed);

    return result;
  }, []);
}

function parseBitcoinOutput(value: unknown): BitcoinParsedOutput | null {
  if (!isRecord(value)) return null;

  const address = value.scriptpubkey_address;
  const amount = value.value;

  if (typeof address !== 'string' || !address) return null;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) return null;

  return { address, value: amount };
}

function sumBitcoinValues(
  outputs: BitcoinParsedOutput[],
  predicate: (output: BitcoinParsedOutput) => boolean
): number | null {
  return outputs.reduce<number | null>((result, output) => {
    if (result === null || !predicate(output)) return result;
    if (result > Number.MAX_SAFE_INTEGER - output.value) return null;

    return result + output.value;
  }, 0);
}

async function fetchIrohaHistory(
  address: string,
  chainId: string | undefined,
  assetId: string,
  isUtility: boolean
): Promise<HistoryElement[]> {
  if (!isUtility && !assetId) return [];

  const network = getIrohaNetworkKind(chainId);
  const client = new IrohaToriiWalletClient({ network });
  const precision = await validateIrohaHistoryAssetDefinition(client, network, assetId, isUtility);
  await client.verifyNetwork();
  const filter = `asset_definition_id = ${JSON.stringify(assetId)} and type = "TRANSFER"`;
  const history: HistoryElement[] = [];
  const chargedTransactions = new Set<string>();
  let cursor: string | undefined;

  // Movements arrive newest first; anything beyond the page bound is not shown.
  for (let page = 0; page < MAX_IROHA_HISTORY_PAGES; page += 1) {
    const { body } = await client.getAccountHistory<unknown>(address, {
      cursor,
      filter,
      limit: IROHA_HISTORY_PER_PAGE,
    });

    for (const item of body.items) {
      const element = toIrohaMovementHistoryElement(item, address, assetId, precision, network, chargedTransactions);

      if (element) history.push(element);
    }
    if (!body.next_cursor) break;
    cursor = body.next_cursor;
  }

  if (new Set(history.map(({ id }) => id)).size !== history.length) {
    throw new Error('duplicate_iroha_history_id');
  }

  return history;
}

async function validateIrohaHistoryAssetDefinition(
  client: IrohaToriiWalletClient,
  network: IrohaNetworkKind,
  assetId: string,
  isUtility: boolean
): Promise<number> {
  const nativeAsset = UNIVERSAL_WALLET_IROHA_NETWORKS[network].nativeAsset;

  if (isUtility && assetId !== nativeAsset.id) {
    throw new Error(`iroha_${network}_native_asset_id_mismatch`);
  }

  const { body } = await client.getAssetDefinition<unknown>(assetId);
  const definition = isRecord(body) ? body : undefined;
  const spec = definition && isRecord(definition.spec) ? definition.spec : undefined;
  const scale = spec?.scale;

  if (
    definition?.id !== assetId ||
    typeof scale !== 'number' ||
    !Number.isInteger(scale) ||
    scale < 0 ||
    scale > MAX_IROHA_PRECISION ||
    (nativeAsset.id === assetId && scale !== nativeAsset.decimals)
  ) {
    throw new Error('iroha_asset_definition_mismatch');
  }

  return scale;
}

// A transaction may produce several movement rows, including across pages.
// Only a matching, settled native debit belongs in the sender's XOR total.
function settledIrohaFee(
  receipt: unknown,
  account: string,
  nativeAsset: { id: string; decimals: number },
  hash: string,
  height: number
): string | null {
  if (!isRecord(receipt) || receipt.version !== 2 || receipt.block_height !== height) return null;
  const debit = receipt.debit_source;
  const source = receipt.source_id;

  if (!isRecord(debit) || debit.kind !== 'account' || debit.value !== account) return null;
  if (receipt.fee_asset_id !== nativeAsset.id || source !== hash.toUpperCase()) return null;
  if (receipt.program_revision != null || receipt.lease_id != null) return null;
  const settlement = receipt.settlement;
  if (!isRecord(settlement) || settlement.kind !== 'burn' || settlement.value != null) return null;

  return normalizeIrohaAmount(receipt.fee_amount, nativeAsset.decimals);
}

// Torii reports each account movement once, already resolved to this account's side.
function matchesIrohaBucket(value: unknown, assetId: string, account: string): boolean {
  const bucket = `${assetId}#${account}`;

  if (value === bucket) return true;
  const prefix = `${bucket}#dataspace:`;
  if (typeof value !== 'string' || !value.startsWith(prefix)) return false;
  const scope = value.slice(prefix.length);

  return /^(?:0|[1-9][0-9]{0,19})$/u.test(scope) && BigInt(scope) <= (1n << 64n) - 1n;
}

function toIrohaMovementHistoryElement(
  item: unknown,
  address: string,
  assetId: string,
  precision: number,
  network: IrohaNetworkKind,
  chargedTransactions: Set<string>
): HistoryElement | null {
  if (!isRecord(item)) throw new Error('invalid_iroha_history_item');
  // Other movement kinds (for example RAW_ON_CHAIN rows without an amount) are not transfers.
  if (item.type !== 'TRANSFER' || item.asset_definition_id !== assetId) return null;
  if (!IROHA_MOVEMENT_FIELDS.every((key) => Object.hasOwn(item, key))) throw new Error('invalid_iroha_history_item');
  if (item.account_id !== address) throw new Error('invalid_iroha_history_account');
  if (item.source !== 'transaction' || !matchesIrohaBucket(item.asset_id, assetId, address)) {
    throw new Error('invalid_iroha_history_origin');
  }

  // Torii omits the counterparty for a movement within the same account.
  const self = item.direction === 'self';
  const counterparty = self ? address : item.counterparty_account_id;

  if (self && item.counterparty_account_id != null && item.counterparty_account_id !== address) {
    throw new Error('invalid_iroha_history_counterparty');
  }

  if (typeof counterparty !== 'string' || !isIrohaI105Address(counterparty, network)) {
    throw new Error('invalid_iroha_history_counterparty');
  }
  if (!self && (counterparty === address || (item.direction !== 'incoming' && item.direction !== 'outgoing'))) {
    throw new Error('invalid_iroha_history_direction');
  }

  const hash = parseCanonicalIrohaHash(typeof item.tx_hash === 'string' ? item.tx_hash : null);
  const amount = normalizeIrohaAmount(item.amount, precision);
  const blockHeight = parseSafeInteger(item.block_height);
  const movementIndex = parseSafeInteger(item.movement_index);
  const timestampMs = parseSafeInteger(item.timestamp_ms);

  if (
    !hash ||
    !amount ||
    blockHeight === undefined ||
    blockHeight < 1 ||
    movementIndex === undefined ||
    timestampMs === undefined ||
    timestampMs < 1 ||
    typeof item.result_ok !== 'boolean' ||
    item.status !== (item.result_ok ? 'SUCCESS' : 'FAILED')
  ) {
    throw new Error('invalid_iroha_history_item');
  }

  const outgoing = self || item.direction === 'outgoing';
  const nativeAsset = UNIVERSAL_WALLET_IROHA_NETWORKS[network].nativeAsset;
  const fee =
    item.result_ok && outgoing && assetId === nativeAsset.id && !chargedTransactions.has(hash)
      ? settledIrohaFee(item.nexus_fee_receipt, address, nativeAsset, hash, blockHeight)
      : null;

  if (fee !== null) chargedTransactions.add(hash);

  return {
    address,
    blockHeight,
    extrinsicHash: hash,
    id: `${hash}:${item.direction}:${movementIndex}`,
    success: item.result_ok && item.status === 'SUCCESS',
    timestamp: Math.floor(timestampMs / SEC1).toString(),
    transfer: {
      amount,
      fee,
      from: outgoing ? address : counterparty,
      to: outgoing ? counterparty : address,
    },
  };
}

function normalizeIrohaAmount(value: unknown, precision: number): string | null {
  if (!Number.isInteger(precision) || precision < 0 || precision > MAX_IROHA_PRECISION) return null;

  return typeof value === 'string' ? decimalIrohaQuantityToBaseUnits(value, precision) : null;
}

function decimalIrohaQuantityToBaseUnits(value: string, precision: number): string | null {
  if (
    value.length > MAX_IROHA_QUANTITY_DIGITS + 1 ||
    value !== value.trim() ||
    !/^(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/u.test(value)
  ) {
    return null;
  }

  const [whole, fraction = ''] = value.split('.');
  const mantissa = `${whole}${fraction}`;

  if (fraction.length > MAX_IROHA_PRECISION || mantissa.length > MAX_IROHA_QUANTITY_DIGITS) return null;
  if (BigInt(mantissa) > MAX_IROHA_QUANTITY) return null;

  return scaledIrohaIntegerToBaseUnits(mantissa, fraction.length, precision);
}

function scaledIrohaIntegerToBaseUnits(mantissa: string, scale: number, precision: number): string | null {
  const value = BigInt(mantissa);

  if (value <= 0n) return null;
  if (scale < precision) return (value * 10n ** BigInt(precision - scale)).toString();
  if (scale === precision) return value.toString();

  const divisor = 10n ** BigInt(scale - precision);

  if (value % divisor !== 0n) return null;

  return (value / divisor).toString();
}

function parseCanonicalIrohaHash(value: string | null): string | null {
  return value && /^[0-9a-f]{63}[13579bdf]$/u.test(value) ? value : null;
}

function parseSafeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function getIrohaNetworkKind(chainId: string | undefined): IrohaNetworkKind {
  if (chainId === UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainId) return 'taira';
  if (chainId === UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.chainId) return 'nexus';

  throw new Error(`unsupported_iroha_chain_id:${chainId ?? 'missing'}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function retryTransientHistory<T>(load: () => Promise<T>, delays = TRANSIENT_HISTORY_RETRY_DELAYS_MS): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await load();
    } catch (error) {
      const delayMs = delays[attempt];

      if (delayMs === undefined || !isTransientHistoryError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

function isTransientHistoryError(error: unknown): boolean {
  // fetch rejects with a TypeError when the indexer cannot be reached at all.
  if (error instanceof TypeError) return true;
  if (!(error instanceof Error)) return false;

  if (axios.isAxiosError(error) && ['ETIMEDOUT', 'ECONNABORTED', 'ERR_NETWORK'].includes(error.code ?? '')) return true;

  const { status } = error as Error & { status?: unknown };

  if (typeof status === 'number') return status === 408 || status === 429 || status >= 500;

  return TRANSIENT_HISTORY_ERROR_MESSAGES.has(error.message);
}

export async function fetchHistory(
  url: string,
  address: string,
  type: HistoryServiceType,
  networkName: NetworkName,
  assetId: string,
  isUtility: boolean,
  bitcoinAddresses?: readonly string[],
  networkChainId?: string,
  solanaRpcUrls?: string[]
) {
  try {
    if (type === 'ton') {
      const { getHistory } = await import('@/extension/messaging');

      return await getHistory(address, networkName);
    }

    if (type === 'soraSubquery') return await fetchSoraSubqueryHistory(url, address, networkChainId);

    if (type === 'sora') return await fetchSoraHistory(url, address);

    if (type === 'oklink') return await fetchX1History(url, address);

    if (type === 'blockscout') return await fetchBlockscoutHistory(url, address, isUtility ? undefined : assetId);
    if (type === 'vicscan') return isUtility ? await fetchVicscanHistory(url, address) : undefined;

    if (type === 'zeta') return await fetchZetaHistory(url, address);

    if (type === 'solana') {
      const legacyNetworks: Record<string, string> = { solana: 'solana:mainnet', 'solana devnet': 'solana:devnet' };
      const kind = networkChainId || legacyNetworks[networkName.toLowerCase()];
      if (kind !== 'solana:mainnet' && kind !== 'solana:devnet') return undefined;
      // SI serves only mainnet. An unavailable or misrouted indexer must never populate a different cluster's history.
      if (kind === 'solana:mainnet' && url) {
        try {
          return await fetchSolanaHistory(url, address, assetId, isUtility);
        } catch {
          // Query the wallet's verified RPC nodes for the recent confirmed transactions.
        }
      }
      return await fetchSolanaRpcHistory(kind === 'solana:mainnet' ? 'mainnet' : 'devnet', address,
        isUtility ? undefined : assetId, solanaRpcUrls);
    }

    if (type === 'bitcoin') {
      // The Esplora client owns bounded retries, including Retry-After. Wrapping it
      // in the generic history retry loop would multiply requests on an outage.
      return await fetchBitcoinHistory(url, bitcoinAddresses?.length ? bitcoinAddresses : [address], networkName, assetId, isUtility);
    }

    if (type === 'iroha') {
      return await retryTransientHistory(() => fetchIrohaHistory(address, networkChainId, assetId, isUtility));
    }

    if (type === 'subquery') return await retryTransientHistory(() => fetchSubqueryHistory(url, address), [1_000]);

    if (type === 'subsquid') return await fetchSubsquidHistory(url, address);

    if (type === 'giantsquid') {
      const formattedAddress = BaseApi.isEthereumNetwork(networkName) ? address.toLowerCase() : address;

      return await fetchGiantsquidHistory(url, formattedAddress);
    }

    if (type === 'etherscan') {
      const contractAddress = isUtility ? undefined : assetId;

      return await fetchEthereumHistory(url, address, contractAddress);
    }

    return undefined;
  } catch {
    // Provider errors can include the account, request credentials and the response body.
    return undefined;
  }
}
