import axios from 'axios';
import { dataApiRequestConfig } from './dataApiPolicy';
import type { HistoryElement } from '@/interfaces';

interface BlockscoutTransaction {
  hash: string;
  timestamp: string | null;
  status: string | null;
  from: { hash: string };
  to: { hash: string } | null;
  created_contract?: { hash: string } | null;
  value: string;
  fee: { type: string; value: string } | null;
}

interface BlockscoutTokenTransfer {
  transaction_hash: string;
  log_index: number;
  timestamp: string;
  from: { hash: string };
  to: { hash: string };
  token: { address_hash?: string; address?: string; type: string };
  total: { value: string };
}

interface VicscanTransaction {
  hash: string;
  status: string;
  timestamp: number;
  from: string;
  to: string | null;
  contractAddress: string | null;
  value: string;
  fee?: number | string;
}

function unsigned(value: unknown): string {
  if (typeof value === 'string' && /^\d+$/.test(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  throw new Error('invalid_explorer_amount');
}

function movement(
  address: string,
  hash: string,
  seconds: number,
  from: string,
  to: string,
  amount: string,
  fee: string | null,
  success: boolean
): HistoryElement {
  if (
    !/^0x[0-9a-f]{64}$/i.test(hash) ||
    !Number.isSafeInteger(seconds) ||
    seconds <= 0 ||
    ![from, to].some((party) => party.toLowerCase() === address.toLowerCase())
  ) {
    throw new Error('invalid_explorer_transaction');
  }
  return {
    id: hash,
    blockHash: hash,
    address,
    timestamp: String(seconds),
    success,
    transfer: { from, to, amount: unsigned(amount), fee },
  };
}

// An explorer page can list one row twice. An id names one transaction, or one log of it for a token, so a
// repeat is listed once; two different rows under one id are not a page the wallet can show.
function uniqueRows(rows: HistoryElement[]): HistoryElement[] {
  const seen = new Map<string, string>();
  return rows.filter((row) => {
    const text = JSON.stringify(row);
    const previous = seen.get(row.id);
    if (previous === undefined) {
      seen.set(row.id, text);
      return true;
    }
    if (previous !== text) throw new Error('invalid_explorer_transaction');
    return false;
  });
}

export async function fetchBlockscoutHistory(
  url: string,
  address: string,
  contract?: string
): Promise<HistoryElement[]> {
  const base = new URL('addresses/' + encodeURIComponent(address) + '/', url.endsWith('/') ? url : url + '/');
  const config = dataApiRequestConfig(base.href);
  if (contract) {
    const { data } = await axios.get<{ items: BlockscoutTokenTransfer[] }>(new URL('token-transfers', base).href, {
      ...config,
      params: { type: 'ERC-20', token: contract },
    });
    const rows = data.items.map((row) => {
      if (
        row.token.type !== 'ERC-20' ||
        (row.token.address_hash ?? row.token.address)?.toLowerCase() !== contract.toLowerCase() ||
        !Number.isSafeInteger(row.log_index) ||
        row.log_index < 0
      )
        throw new Error('invalid_explorer_token_transfer');
      const record = movement(
        address,
        row.transaction_hash,
        Math.floor(Date.parse(row.timestamp) / 1000),
        row.from.hash,
        row.to.hash,
        row.total.value,
        null,
        true
      );
      return { ...record, id: record.id + ':' + row.log_index };
    });
    return uniqueRows(rows);
  }
  const { data } = await axios.get<{ items: BlockscoutTransaction[] }>(new URL('transactions', base).href, config);
  const rows = data.items
    .filter((row) => row.status !== null)
    .map((row) => {
      if (row.status !== 'ok' && row.status !== 'error') throw new Error('invalid_explorer_status');
      return movement(
        address,
        row.hash,
        Math.floor(Date.parse(row.timestamp ?? '') / 1000),
        row.from.hash,
        row.to?.hash ?? row.created_contract?.hash ?? '',
        row.value,
        row.fee?.type === 'actual' ? unsigned(row.fee.value) : null,
        row.status === 'ok'
      );
    });
  return uniqueRows(rows);
}

export async function fetchVicscanHistory(url: string, address: string): Promise<HistoryElement[]> {
  const endpoint = new URL('transaction/list', url.endsWith('/') ? url : url + '/');
  const { data } = await axios.get<{ data: VicscanTransaction[] }>(endpoint.href, {
    ...dataApiRequestConfig(url),
    params: { account: address, offset: 0, limit: 50 },
  });
  const rows = data.data.map((row) => {
    if (!['success', 'fail', 'error'].includes(row.status)) throw new Error('invalid_explorer_status');
    // Some records encode the fee as an unsafe JSON number.
    const fee = typeof row.fee === 'string' || Number.isSafeInteger(row.fee) ? unsigned(row.fee) : null;
    return movement(
      address,
      row.hash,
      row.timestamp,
      row.from,
      row.to ?? row.contractAddress ?? '',
      row.value,
      fee,
      row.status === 'success'
    );
  });
  return uniqueRows(rows);
}
