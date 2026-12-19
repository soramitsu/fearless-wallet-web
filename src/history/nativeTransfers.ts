import axios from 'axios';
import BigNumber from 'bignumber.js';
import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { dataApiRequestConfig } from './dataApiPolicy';
import type { NetworkJson } from '@extension-base/types';
import type { HistoryElement, SubqueryHistory } from '@/interfaces';

// These services index native transfers only. Older clients cannot interpret their schemas,
// so keep them out of the shared registry and defer to any configured history provider.
const sources = [
  {
    genesis: 'fc41b9bd8ef8fe53d58c7ea67c794c7ec9a73daf05e6d54b14ff6342c99ba64c',
    prefix: 10,
    token: 'ACA',
    precision: 12,
    url: 'https://api.polkawallet.io/acala-history-subql',
  },
  {
    genesis: 'baf5aabe40646d11f0ee8abbdc64f4a4b7674925cba08e4a05ff9ebed6e2126b',
    prefix: 8,
    token: 'KAR',
    precision: 12,
    url: 'https://api.polkawallet.io/karura-history-subql',
  },
  {
    genesis: '2fc8bb6ed7c0051bdcf4866c322ed32b6276572713607e3297ccf411b8f14aa9',
    prefix: 31,
    token: 'HEI',
    precision: 18,
    url: 'https://litentry-api.statescan.io/accounts/',
  },
  {
    genesis: 'e7e0962324a3b86c83404dbea483f25fb5dab4c224791c81b756cfc948006174',
    prefix: 101,
    token: 'NEURO',
    precision: 12,
    url: 'https://neuroweb.ai/api/explorer/',
  },
] as const;
type Source = (typeof sources)[number];
type Network = Pick<NetworkJson, 'chainId' | 'addressPrefix' | 'ecosystem' | 'externalApi'>;
type Row = Record<string, unknown>;

export function nativeTransferSource(network: Network) {
  if (network.ecosystem !== 'substrate' || network.externalApi?.history) return;
  return sources.find(({ genesis, prefix }) => network.chainId === genesis && network.addressPrefix === prefix);
}

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('invalid_native_transfer_history');
}

function record(value: unknown): asserts value is Row {
  requireValid(value && typeof value === 'object' && !Array.isArray(value));
}

function account(value: unknown, prefix: number): asserts value is string {
  requireValid(typeof value === 'string' && value.length <= 50);
  const key = decodeAddress(value);
  requireValid(key.length === 32 && encodeAddress(key, prefix) === value);
}

export function accountExplorer(network: Network, address: string): string {
  if (network.ecosystem !== 'substrate' || network.externalApi?.history) return '';
  const heima = nativeTransferSource(network)?.token === 'HEI';
  const polkadex =
    network.chainId === '3920bcb4960a1eef5580cd5367ff3f430eef052774f78468852f7b9cb39f8a3c' &&
    network.addressPrefix === 88;
  if (!heima && !polkadex) return '';
  try {
    account(address, network.addressPrefix);
    return (heima ? 'https://heima.statescan.io/#/accounts/' : 'https://explorer.polkadex.ee/account/') + address;
  } catch {
    return '';
  }
}

function units(value: unknown): string {
  // Statescan can return scientific notation even for integral base units. Never use a JS float.
  requireValid(typeof value === 'string' && /^\d{1,39}(?:\.\d{1,38})?(?:[eE]\+?\d{1,2})?$/.test(value));
  const amount = new BigNumber(value);
  requireValid(amount.isInteger() && amount.isLessThanOrEqualTo('340282366920938463463374607431768211455'));
  return amount.toFixed();
}

function hash(value: unknown): string {
  requireValid(typeof value === 'string' && /^0x[\da-f]{64}$/i.test(value));
  return value;
}

function integer(value: unknown): number {
  requireValid(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  return value;
}

function transfer(
  source: Source,
  address: string,
  from: unknown,
  to: unknown,
  amount: unknown,
  millis: unknown,
  height: unknown,
  index: unknown
): HistoryElement {
  account(from, source.prefix);
  account(to, source.prefix);
  requireValid(from === address || to === address);
  const blockHeight = integer(height);
  const time = integer(millis);
  requireValid(time >= 1_500_000_000_000 && time <= Date.now() + 300_000);
  return {
    address,
    id: source.token + '-' + blockHeight + '-' + integer(index),
    blockHeight,
    timestamp: String(Math.floor(time / 1000)),
    transfer: { from, to, amount: units(amount), fee: null },
  };
}

const query = `query Transfers($address: String!, $token: String!) {
  _metadata { genesisHash }
  transfers(first: 100, orderBy: [BLOCK_NUMBER_DESC, EVENT_INDEX_DESC], filter: {
    tokenId: {equalTo: $token}, or: [{fromId: {equalTo: $address}}, {toId: {equalTo: $address}}]
  }) { nodes { fromId toId tokenId amount blockNumber extrinsic timestamp eventIndex } }
}`;

async function polkawallet(source: Source, address: string) {
  const { data } = await axios.post<unknown>(
    source.url,
    {
      query,
      variables: { address, token: source.token },
    },
    dataApiRequestConfig(source.url)
  );
  record(data);
  requireValid(!data.errors);
  record(data.data);
  const { _metadata, transfers } = data.data;
  record(_metadata);
  record(transfers);
  requireValid(
    _metadata.genesisHash === '0x' + source.genesis && Array.isArray(transfers.nodes) && transfers.nodes.length <= 100
  );
  return transfers.nodes.map((item: unknown) => {
    record(item);
    requireValid(
      item.tokenId === source.token && typeof item.blockNumber === 'string' && /^\d+$/.test(item.blockNumber)
    );
    requireValid(
      typeof item.timestamp === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z?$/.test(item.timestamp)
    );
    const millis = Date.parse(item.timestamp.replace(/Z?$/, 'Z'));
    const row = transfer(
      source,
      address,
      item.fromId,
      item.toId,
      item.amount,
      millis,
      Number(item.blockNumber),
      item.eventIndex
    );
    if (item.extrinsic != null) row.extrinsicHash = hash(item.extrinsic);
    return row;
  });
}

function heima(data: Row, source: Source, address: string) {
  requireValid(data.page === 0 && Array.isArray(data.items) && data.items.length <= 100);
  const nodes: HistoryElement[] = [];
  for (const item of data.items) {
    record(item);
    requireValid(typeof item.isNativeAsset === 'boolean');
    if (!item.isNativeAsset || item.isFinalized === false) continue;
    const { indexer } = item;
    record(indexer);
    const row = transfer(
      source,
      address,
      item.from,
      item.to,
      item.balance,
      indexer.blockTime,
      indexer.blockHeight,
      indexer.eventIndex
    );
    row.blockHash = hash(indexer.blockHash);
    nodes.push(row);
  }
  requireValid(nodes.length || integer(data.total) === 0);
  return nodes;
}

function neuroWeb(data: Row, source: Source, address: string) {
  requireValid(data.cached === true && data.address === address && Array.isArray(data.transactions));
  const nodes: HistoryElement[] = [];
  for (const tx of data.transactions.slice(0, 100)) {
    record(tx);
    requireValid(Array.isArray(tx.transfers));
    if (tx.status !== 'success') continue;
    for (const [index, item] of tx.transfers.entries()) {
      record(item);
      if (item.kind !== 'native' || (item.from !== address && item.to !== address)) continue;
      requireValid(item.asset === source.token && item.decimals === source.precision);
      const row = transfer(
        source,
        address,
        item.from,
        item.to,
        item.amount,
        tx.timestampMs,
        tx.blockNumber,
        tx.extrinsicIndex
      );
      row.id += '-' + index;
      row.extrinsicHash = hash(tx.extrinsicHash);
      row.success = true;
      nodes.push(row);
    }
  }
  requireValid(nodes.length > 0);
  return nodes.slice(0, 100);
}

export async function fetchNativeTransfers(source: Source, address: string): Promise<SubqueryHistory> {
  account(address, source.prefix);
  let nodes: HistoryElement[];
  if (source.token === 'HEI' || source.token === 'NEURO') {
    const url = source.url + address + (source.token === 'HEI' ? '/transfers?page=0&page_size=100' : '');
    const { data } = await axios.get<unknown>(url, dataApiRequestConfig(url));
    record(data);
    nodes = source.token === 'HEI' ? heima(data, source, address) : neuroWeb(data, source, address);
  } else {
    nodes = await polkawallet(source, address);
  }
  requireValid(new Set(nodes.map((row) => row.id)).size === nodes.length);
  return { nodes, timestamp: Date.now(), pageInfo: { startCursor: '', endCursor: '' } };
}
