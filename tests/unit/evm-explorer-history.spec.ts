import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { fetchHistory } from '@/history/fetchingHistory';
import { getFormattedHistory } from '@/helpers/history';

vi.mock('@/extension/messaging', () => ({}));
vi.mock('@/extension/messaging/price', () => ({}));
afterEach(() => vi.restoreAllMocks());

const api = 'https://explorer.example/api/v2/';
const owner = '0x' + '1'.repeat(40);
const other = '0x' + '2'.repeat(40);
const token = '0x' + '3'.repeat(40);
const hash = '0x' + 'a'.repeat(64);
const timestamp = '2026-11-19T06:00:00Z';

it('reads confirmed Blockscout transactions and preserves failed status and exact fees', async () => {
  const row = {
    hash,
    status: 'error',
    timestamp,
    from: { hash: owner },
    to: null,
    created_contract: { hash: other },
    value: '0',
    fee: { type: 'actual', value: '9007199254740993' },
  };
  const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: { items: [row, { status: null }] } });
  const rows = await fetchHistory(api, owner, 'blockscout', 'Rootstock', '', true);
  expect(get.mock.calls[0][0]).toBe(api + 'addresses/' + owner + '/transactions');
  if (!Array.isArray(rows)) throw new Error('Expected Blockscout account transactions');
  expect(getFormattedHistory(rows, 'blockscout').nodes).toEqual([
    expect.objectContaining({
      id: hash,
      success: false,
      timestamp: String(Date.parse(timestamp) / 1000),
      transfer: { from: owner, to: other, amount: '0', fee: '9007199254740993' },
    }),
  ]);
});

it('keeps distinct ERC-20 logs and rejects results from another token or account', async () => {
  const row = {
    transaction_hash: hash,
    timestamp,
    log_index: 1,
    from: { hash: other },
    to: { hash: owner },
    token: { address_hash: token, type: 'ERC-20' },
    total: { value: '9007199254740993' },
  };
  const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: { items: [row, { ...row, log_index: 2 }] } });
  const read = () => fetchHistory(api, owner, 'blockscout', 'Rootstock', token, false);
  expect(await read()).toMatchObject([
    { id: hash + ':1', transfer: { amount: '9007199254740993', fee: null } },
    { id: hash + ':2' },
  ]);
  expect(get.mock.calls[0][1]?.params).toEqual({ token, type: 'ERC-20' });
  row.to.hash = other;
  expect(await read()).toBeUndefined();
  row.to.hash = owner;
  row.token.address_hash = other;
  expect(await read()).toBeUndefined();
});

it('reads Vicscan account history in seconds and preserves unknown fees for unsafe JSON numbers', async () => {
  const get = vi.spyOn(axios, 'get').mockResolvedValue({
    data: {
      data: [
        {
          hash,
          from: owner,
          to: other,
          value: '1234',
          status: 'fail',
          timestamp: 1795068000,
          fee: 1e20,
        },
      ],
    },
  });
  expect(await fetchHistory(api, owner, 'vicscan', 'Viction', '', true)).toMatchObject([
    {
      success: false,
      timestamp: '1795068000',
      transfer: { amount: '1234', fee: null },
    },
  ]);
  expect(get.mock.calls[0][0]).toBe(api + 'transaction/list');
  expect(get.mock.calls[0][1]?.params).toEqual({ account: owner, offset: 0, limit: 50 });
  expect(await fetchHistory(api, owner, 'vicscan', 'Viction', token, false)).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(1);
});

it.each([
  [
    'Blockscout transaction',
    'blockscout',
    '',
    true,
    { hash, status: 'ok', timestamp, from: { hash: owner }, to: { hash: other }, value: '5', fee: null },
    (row: Record<string, unknown>) => ({ ...row, value: '6' }),
    [hash],
  ],
  [
    'Blockscout token transfer',
    'blockscout',
    token,
    false,
    {
      transaction_hash: hash,
      timestamp,
      log_index: 1,
      from: { hash: other },
      to: { hash: owner },
      token: { address_hash: token, type: 'ERC-20' },
      total: { value: '5' },
    },
    (row: Record<string, unknown>) => ({ ...row, total: { value: '6' } }),
    [hash + ':1'],
  ],
  [
    'Vicscan transaction',
    'vicscan',
    '',
    true,
    { hash, from: owner, to: other, value: '5', status: 'success', timestamp: 1795068000, fee: '1' },
    (row: Record<string, unknown>) => ({ ...row, value: '6' }),
    [hash],
  ],
] as const)(
  'lists a repeated %s row once and refuses two rows with one id',
  async (_label, type, asset, isUtility, row, changed, ids) => {
    const reply = (items: unknown[]) => ({ data: type === 'vicscan' ? { data: items } : { items } });
    const get = vi.spyOn(axios, 'get').mockResolvedValue(reply([row, row, { ...row }]));
    const read = () => fetchHistory(api, owner, type, 'Rootstock', asset, isUtility);
    const rows = await read();
    if (!Array.isArray(rows)) throw new Error('Expected explorer rows');
    expect(rows.map(({ id }) => id)).toEqual(ids);
    expect(getFormattedHistory(rows, type).nodes).toHaveLength(1);
    get.mockResolvedValue(reply([row, changed(row)]));
    expect(await read()).toBeUndefined();
  }
);
