import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createPinia, setActivePinia } from 'pinia';

import { irohaNodeCapabilities, PUBLIC_ROUTE } from '../helpers/irohaRouting';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import type { HistoryElement } from '@/interfaces';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { fetchHistory } from '@/history/fetchingHistory';
import { getFormattedHistory, getHistoryValue } from '@/helpers/history';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';

vi.mock('@/extension/messaging', () => ({
  getHistory: vi.fn(),
  toggleFavoriteNetwork: vi.fn(),
}));

vi.mock('@/extension/messaging/price', () => ({
  getFiats: vi.fn(),
}));

const fixture = JSON.parse(readFileSync(resolve(__dirname, '../../docs/universal-wallet-v2-vectors.json'), 'utf8')) as {
  vectors: Array<{
    expected: {
      iroha: {
        nexus: { i105: string };
        taira: { i105: string };
      };
    };
  }>;
};

const WALLET = fixture.vectors[0].expected.iroha.taira.i105;
const NEXUS_WALLET = fixture.vectors[0].expected.iroha.nexus.i105;
const COUNTERPARTY = fixture.vectors[1].expected.iroha.taira.i105;
const NEXUS_COUNTERPARTY = fixture.vectors[1].expected.iroha.nexus.i105;
const TAIRA_CHAIN_ID = 'fc56984b-2be7-431d-840e-21514d1883f0';
const NEXUS_CHAIN_ID = 'sora:nexus:global';
const TAIRA_XOR_ASSET_ID = '6TEAJqbb8oEPmLncoNiMRbLEK6tw';
const OTHER_ASSET_ID = '5HFTUK41MFWnFdeHo5XySHC7PQun';
const HASH_1 = 'ab'.repeat(32);
// Iroha marks canonical hashes by forcing the low bit, so the final nibble is odd.
const HASH_2 = `${'22'.repeat(31)}23`;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(body && typeof body === 'object' && 'items' in body ? PUBLIC_ROUTE : {}),
    },
    status,
  });
}

function tairaDefinitionResponse(scale: number | null = 9): Response {
  return jsonResponse({ id: TAIRA_XOR_ASSET_ID, name: 'XOR', spec: { scale } });
}

function movement(overrides: Record<string, unknown> = {}) {
  return {
    account_id: WALLET,
    amount: '1.25',
    asset_definition_id: TAIRA_XOR_ASSET_ID,
    asset_id: `${TAIRA_XOR_ASSET_ID}#${WALLET}`,
    block_height: 12,
    block_index: 0,
    counterparty_account_id: COUNTERPARTY,
    direction: 'outgoing',
    id: `${HASH_1}:${WALLET}:0`,
    movement_index: 0,
    result_ok: true,
    source: 'transaction',
    status: 'SUCCESS',
    timestamp_ms: 1782259200000,
    tx_hash: HASH_1,
    type: 'TRANSFER',
    ...overrides,
  };
}

function settlement(account = WALLET, asset = TAIRA_XOR_ASSET_ID) {
  return {
    block_height: 12,
    debit_source: { kind: 'account', value: account },
    fee_amount: '0.01',
    fee_asset_id: asset,
    settlement: { kind: 'burn' },
    source_id: HASH_1.toUpperCase(),
    version: 2,
  };
}

function historyRouter(pages: Array<{ items: unknown[]; next_cursor?: string | null }>) {
  const historyRequests: URL[] = [];
  const queue = [...pages];
  const fetchFn = vi.fn(async (input: string | URL) => {
    const url = new URL(input.toString());

    if (url.pathname.startsWith('/v1/assets/definitions/')) return tairaDefinitionResponse();

    if (url.pathname === '/v1/accounts/capabilities') {
      return jsonResponse({ network_id: UNIVERSAL_WALLET_IROHA_NETWORKS.taira.networkId, network_prefix: 369 });
    }
    if (url.pathname === '/v1/node/capabilities') return jsonResponse(irohaNodeCapabilities());
    historyRequests.push(url);

    const page = queue.shift() ?? { items: [] };

    return jsonResponse({ next_cursor: null, ...page });
  });

  return { fetchFn, historyRequests };
}

function fetchTairaHistory() {
  return fetchHistory(
    'https://taira.sora.org',
    WALLET,
    'iroha',
    'Taira Testnet',
    TAIRA_XOR_ASSET_ID,
    true,
    undefined,
    TAIRA_CHAIN_ID
  );
}

describe('Iroha history fetching', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => [...values.keys()][index] ?? null,
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
      get length() {
        return values.size;
      },
    });
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('normalizes Taira account movements read directly from Torii', async () => {
    const { fetchFn, historyRequests } = historyRouter([
      {
        items: [
          movement(),
          movement({
            amount: '4.56',
            direction: 'incoming',
            id: `${HASH_2}:${WALLET}:1`,
            movement_index: 1,
            timestamp_ms: 1719187200999,
            tx_hash: HASH_2,
          }),
        ],
      },
    ]);
    vi.stubGlobal('fetch', fetchFn);

    const result = await fetchTairaHistory();

    expect(fetchFn).toHaveBeenCalledWith(
      `https://taira.sora.org/v1/assets/definitions/${TAIRA_XOR_ASSET_ID}`,
      expect.objectContaining({ method: 'GET' })
    );
    expect(historyRequests).toHaveLength(1);
    expect(decodeURIComponent(historyRequests[0].pathname)).toBe(`/v1/accounts/${WALLET}/history`);
    expect(historyRequests[0].searchParams.get('filter')).toBe(
      `asset_definition_id = "${TAIRA_XOR_ASSET_ID}" and type = "TRANSFER"`
    );
    expect(historyRequests[0].searchParams.get('limit')).toBe('100');
    expect(fetchFn.mock.calls.every(([input]) => !input.toString().includes('/v1/mcp'))).toBe(true);
    expect(result).toEqual([
      {
        address: WALLET,
        blockHeight: 12,
        extrinsicHash: HASH_1,
        id: `${HASH_1}:outgoing:0`,
        success: true,
        timestamp: '1782259200',
        transfer: { amount: '1250000000', fee: null, from: WALLET, to: COUNTERPARTY },
      },
      {
        address: WALLET,
        blockHeight: 12,
        extrinsicHash: HASH_2,
        id: `${HASH_2}:incoming:1`,
        success: true,
        timestamp: '1719187200',
        transfer: { amount: '4560000000', fee: null, from: COUNTERPARTY, to: WALLET },
      },
    ]);

    useAccountsStore().balances = [
      {
        groupId: TAIRA_XOR_ASSET_ID,
        symbol: 'XOR',
        balances: [{ id: TAIRA_XOR_ASSET_ID, name: 'Taira Testnet', precision: 9, symbol: 'XOR' }],
      } as unknown as TokenGroup,
    ];
    useNetworksStore().allNetworks = [
      {
        name: 'Taira Testnet',
        chainId: TAIRA_CHAIN_ID,
        externalApi: { history: { type: 'iroha', url: 'https://taira.sora.org' } },
        assets: [],
      } as unknown as NetworkJson,
    ];
    const [firstHistoryElement] = result as HistoryElement[];

    expect(getHistoryValue(firstHistoryElement, TAIRA_XOR_ASSET_ID, 'Taira Testnet', WALLET, true)).toEqual({
      signTransfer: '-',
      value: 1.25,
    });
  });

  it('shows only the debit in self-transfer totals and preserves the movement in details', async () => {
    const row = movement({ direction: 'self', counterparty_account_id: undefined, nexus_fee_receipt: settlement() });
    const { fetchFn } = historyRouter([{ items: [row] }]);
    vi.stubGlobal('fetch', fetchFn);
    const [item] = (await fetchTairaHistory()) as HistoryElement[];

    expect(item.transfer).toEqual({ amount: '1250000000', fee: '10000000', from: WALLET, to: WALLET });
    useAccountsStore().balances = [
      {
        groupId: TAIRA_XOR_ASSET_ID,
        symbol: 'XOR',
        balances: [{ id: TAIRA_XOR_ASSET_ID, name: 'Taira Testnet', precision: 9, isUtility: true, symbol: 'XOR' }],
      } as unknown as TokenGroup,
    ];
    useNetworksStore().allNetworks = [
      {
        name: 'Taira Testnet',
        chainId: TAIRA_CHAIN_ID,
        externalApi: { history: { type: 'iroha', url: 'https://taira.sora.org' } },
        assets: [],
      } as unknown as NetworkJson,
    ];
    expect(getHistoryValue(item, TAIRA_XOR_ASSET_ID, 'Taira Testnet', WALLET, true).value).toBe(0.01);
    expect(getHistoryValue(item, TAIRA_XOR_ASSET_ID, 'Taira Testnet', WALLET).value).toBe(1.25);
  });

  it('does not book a fee from a failed transfer even when its receipt looks complete', async () => {
    const failed = movement({ status: 'FAILED', result_ok: false, nexus_fee_receipt: settlement() });
    const { fetchFn } = historyRouter([{ items: [failed] }]);
    vi.stubGlobal('fetch', fetchFn);
    const [row] = (await fetchTairaHistory()) as HistoryElement[];

    expect(row.success).toBe(false);
    expect(row.transfer?.fee).toBeNull();
  });

  it('accepts a canonical account bucket at the unsigned 64-bit scope limit', async () => {
    const scoped = movement({ asset_id: `${TAIRA_XOR_ASSET_ID}#${WALLET}#dataspace:18446744073709551615` });
    const { fetchFn } = historyRouter([{ items: [scoped] }]);
    vi.stubGlobal('fetch', fetchFn);
    await expect(fetchTairaHistory()).resolves.toHaveLength(1);
  });

  it.each([
    { settlement: undefined },
    { settlement: { kind: 'transfer' } },
    { settlement: { kind: 'burn', value: 'another account' } },
    { program_revision: 1 },
    { lease_id: 'not-a-direct-debit' },
  ])('omits unproven fee debits for %o', async (fields) => {
    const row = movement({ nexus_fee_receipt: { ...settlement(), ...fields } });
    const { fetchFn } = historyRouter([{ items: [row] }]);
    vi.stubGlobal('fetch', fetchFn);
    const [item] = (await fetchTairaHistory()) as HistoryElement[];

    expect(item.transfer?.fee).toBeNull();
  });

  it('charges the native receipt once across paginated movements of the same transaction', async () => {
    const { fetchFn } = historyRouter([
      { items: [movement({ movement_index: 2, nexus_fee_receipt: settlement() })], next_cursor: 'page-2' },
      { items: [movement({ nexus_fee_receipt: settlement() })] },
    ]);
    vi.stubGlobal('fetch', fetchFn);
    const rows = (await fetchTairaHistory()) as HistoryElement[];

    expect(rows.map((row) => row.transfer?.fee)).toEqual(['10000000', null]);
  });

  it('keeps the transfer but omits unrelated, malformed, sponsored and unconfirmed fees', async () => {
    const invalid = [
      { version: 1 },
      { block_height: 11 },
      { debit_source: { kind: 'account', value: COUNTERPARTY } },
      { debit_source: { kind: 'sponsor_program', value: WALLET } },
      { fee_asset_id: UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.nativeAsset.id },
      { source_id: Array(31).fill(0x11) },
      { source_id: '12'.repeat(32) },
      { fee_amount: '0.0000000001' },
      { fee_amount: '0' },
      { fee_amount: 0.01 },
    ];
    const items = invalid.map((fields, index) =>
      movement({ movement_index: index, nexus_fee_receipt: { ...settlement(), ...fields } })
    );
    items.push(movement({ movement_index: 10, direction: 'incoming', nexus_fee_receipt: settlement() }));
    items.push(movement({ movement_index: 11, fee_payment: { max_amount: '1' } }));
    const { fetchFn } = historyRouter([{ items }]);
    vi.stubGlobal('fetch', fetchFn);
    const rows = (await fetchTairaHistory()) as HistoryElement[];

    expect(rows).toHaveLength(items.length);
    expect(rows.every((row) => row.transfer?.fee === null)).toBe(true);
  });

  it('follows Torii cursors and stops at the page bound with the newest movements', async () => {
    const pages = Array.from({ length: 12 }, (_, page) => ({
      items: [
        movement({
          id: `${HASH_1}:${WALLET}:${page}`,
          movement_index: page,
        }),
      ],
      next_cursor: `page-${page + 1}`,
    }));
    const { fetchFn, historyRequests } = historyRouter(pages);
    vi.stubGlobal('fetch', fetchFn);

    const result = (await fetchTairaHistory()) as HistoryElement[];

    expect(historyRequests).toHaveLength(10);
    expect(historyRequests[0].searchParams.get('cursor')).toBeNull();
    expect(historyRequests[1].searchParams.get('cursor')).toBe('page-1');
    expect(result.map(({ id }) => id)).toEqual(Array.from({ length: 10 }, (_, index) => `${HASH_1}:outgoing:${index}`));
  });

  it('marks failed movements unsuccessful and ignores non-transfer or foreign-asset rows', async () => {
    const { fetchFn } = historyRouter([
      {
        items: [
          movement({ result_ok: false, status: 'FAILED' }),
          movement({ id: 'mint', movement_index: 1, type: 'MINT' }),
          movement({ asset_definition_id: OTHER_ASSET_ID, movement_index: 2 }),
          {
            account_id: WALLET,
            block_height: 58,
            direction: 'affected',
            id: `${HASH_2}:${WALLET}:0`,
            movement_index: 0,
            result_ok: true,
            source: 'transaction',
            status: 'SUCCESS',
            timestamp_ms: 1792679154784,
            tx_hash: HASH_2,
            type: 'RAW_ON_CHAIN',
          },
        ],
      },
    ]);
    vi.stubGlobal('fetch', fetchFn);

    await expect(fetchTairaHistory()).resolves.toEqual([
      expect.objectContaining({ id: `${HASH_1}:outgoing:0`, success: false }),
    ]);
  });

  it('converts very large exact Torii decimals to base units without rounding', async () => {
    const { fetchFn } = historyRouter([{ items: [movement({ amount: '340282366920938463463.374607431' })] }]);
    vi.stubGlobal('fetch', fetchFn);

    const [element] = (await fetchTairaHistory()) as HistoryElement[];

    expect(element.transfer?.amount).toBe('340282366920938463463374607431');
  });

  it.each([
    ['a missing field', (item: Record<string, unknown>) => delete item.tx_hash],
    ['another account', (item: Record<string, unknown>) => (item.account_id = COUNTERPARTY)],
    ['a Nexus counterparty', (item: Record<string, unknown>) => (item.counterparty_account_id = NEXUS_COUNTERPARTY)],
    ['a contradictory self transfer', (item: Record<string, unknown>) => (item.direction = 'self')],
    ['an unknown direction', (item: Record<string, unknown>) => (item.direction = 'sideways')],
    ['an uppercase hash', (item: Record<string, unknown>) => (item.tx_hash = `${'AB'.repeat(31)}A1`)],
    ['an unmarked hash', (item: Record<string, unknown>) => (item.tx_hash = `${'ab'.repeat(31)}a0`)],
    ['more decimals than the asset scale', (item: Record<string, unknown>) => (item.amount = '1.0000000001')],
    ['a noncanonical quantity', (item: Record<string, unknown>) => (item.amount = '1.50')],
    ['a zero block height', (item: Record<string, unknown>) => (item.block_height = 0)],
    ['a string result flag', (item: Record<string, unknown>) => (item.result_ok = 'true')],
    ['zero time', (item: Record<string, unknown>) => (item.timestamp_ms = 0)],
    ['a contradictory status', (item: Record<string, unknown>) => (item.status = 'FAILED')],
    ['a non-transaction source', (item: Record<string, unknown>) => (item.source = 'other')],
    ['an outward transfer to self', (item: Record<string, unknown>) => (item.counterparty_account_id = WALLET)],
    ['another account bucket', (item: Record<string, unknown>) => (item.asset_id = `${TAIRA_XOR_ASSET_ID}#${COUNTERPARTY}`)],
    ['a padded scope', (item: Record<string, unknown>) => (item.asset_id += '#dataspace:01')],
    ['an overflowing scope', (item: Record<string, unknown>) => (item.asset_id += '#dataspace:18446744073709551616')],
    ['a negative timestamp', (item: Record<string, unknown>) => (item.timestamp_ms = -1)],
  ])('fails the whole history closed on %s', async (_label, mutate) => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const item = movement() as Record<string, unknown>;

    mutate(item);

    const { fetchFn } = historyRouter([{ items: [item] }]);
    vi.stubGlobal('fetch', fetchFn);

    await expect(fetchTairaHistory()).resolves.toBeUndefined();
    info.mockRestore();
  });

  it('rejects duplicated movements across pages', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { fetchFn } = historyRouter([
      { items: [movement()], next_cursor: 'page-2' },
      { items: [movement()] },
    ]);
    vi.stubGlobal('fetch', fetchFn);

    await expect(fetchTairaHistory()).resolves.toBeUndefined();
    info.mockRestore();
  });

  it('rejects a null canonical Taira XOR scale before querying movements', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const fetchFn = vi.fn(async (_input: RequestInfo | URL) => tairaDefinitionResponse(null));
    vi.stubGlobal('fetch', fetchFn);

    await expect(fetchTairaHistory()).resolves.toBeUndefined();

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0]?.[0].toString()).toBe(
      `https://taira.sora.org/v1/assets/definitions/${TAIRA_XOR_ASSET_ID}`
    );
    info.mockRestore();
  });

  it('reads Minamoto transfers using only the verified mainnet endpoint and native definition', async () => {
    const { nativeAsset, networkId } = UNIVERSAL_WALLET_IROHA_NETWORKS.nexus;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = new URL(input.toString());
      expect(url.origin).toBe('https://minamoto.sora.org');
      if (url.pathname === '/v1/node/capabilities') return jsonResponse(irohaNodeCapabilities('nexus'));
      if (url.pathname.endsWith('/capabilities')) return jsonResponse({ network_id: networkId, network_prefix: 753 });
      if (url.pathname.endsWith(nativeAsset.id)) return jsonResponse({ id: nativeAsset.id, spec: { scale: 9 } });
      expect(decodeURIComponent(url.pathname)).toBe(`/v1/accounts/${NEXUS_WALLET}/history`);
      return jsonResponse({ items: [movement({
        account_id: NEXUS_WALLET, counterparty_account_id: NEXUS_COUNTERPARTY, asset_definition_id: nativeAsset.id,
        asset_id: `${nativeAsset.id}#${NEXUS_WALLET}`,
        nexus_fee_receipt: settlement(NEXUS_WALLET, nativeAsset.id),
      })], next_cursor: null });
    }));
    const rows = await fetchHistory('https://stale.example', NEXUS_WALLET, 'iroha',
      'SORA Minamoto Mainnet', nativeAsset.id, true, undefined, NEXUS_CHAIN_ID);
    expect(rows).toHaveLength(1);
    expect((rows as HistoryElement[])[0].transfer?.fee).toBe('10000000');
  });

  it('uses Minamoto for an exact Nexus chain id and fails closed when definitions stay unavailable', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const fetchFn = vi.fn(async (_input: RequestInfo | URL) => {
      throw new Error('minamoto_unavailable');
    });
    vi.stubGlobal('fetch', fetchFn);

    const pending = fetchHistory('', NEXUS_WALLET, 'iroha', 'SORA Minamoto Mainnet', UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.nativeAsset.id, true, undefined, NEXUS_CHAIN_ID);
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toBeUndefined();
    // An unreachable gateway is retried twice before history gives up.
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(fetchFn.mock.calls[0]?.[0].toString()).toContain('https://minamoto.sora.org/v1/assets/definitions/');
  });

  it('retries a transient Torii gateway error before loading history', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const { fetchFn: torii } = historyRouter([{ items: [movement()] }]);
    let gatewayErrors = 1;
    const fetchFn = vi.fn(async (input: string | URL) => {
      if (gatewayErrors-- > 0) {
        return new Response('<html>502 Bad Gateway</html>', { headers: { 'content-type': 'text/html' }, status: 502 });
      }

      return torii(input);
    });
    vi.stubGlobal('fetch', fetchFn);

    const pending = fetchTairaHistory();
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toEqual([expect.objectContaining({ id: `${HASH_1}:outgoing:0` })]);
    expect(fetchFn).toHaveBeenCalledTimes(5);
  });

  it('does not retry a malformed Torii movement', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { fetchFn } = historyRouter([{ items: [movement({ block_height: 0 })] }]);
    vi.stubGlobal('fetch', fetchFn);

    await expect(fetchTairaHistory()).resolves.toBeUndefined();
    expect(fetchFn).toHaveBeenCalledTimes(4);
    info.mockRestore();
  });

  it('rejects ambiguous Iroha networks before issuing a request', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const fetchFn = vi.fn();
    vi.stubGlobal('fetch', fetchFn);

    await expect(
      fetchHistory('https://taira.sora.org', WALLET, 'iroha', 'Taira Testnet', TAIRA_XOR_ASSET_ID, true)
    ).resolves.toBeUndefined();
    expect(fetchFn).not.toHaveBeenCalled();
    info.mockRestore();
  });

  it('formats Iroha history arrays for store pagination shape', () => {
    const formatted = getFormattedHistory(
      [
        {
          address: WALLET,
          id: HASH_1,
          success: true,
          timestamp: '1719187200',
          transfer: {
            amount: '1',
            fee: '0',
            from: '',
            to: WALLET,
          },
        },
      ],
      'iroha'
    );

    expect(formatted).toMatchObject({
      nodes: [expect.objectContaining({ id: HASH_1 })],
      pageInfo: { endCursor: '', startCursor: '' },
    });
  });
});
