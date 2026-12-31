import type { HistoryElement } from '@/interfaces';
import * as recovery from '@/util/bitcoinRecovery';
import { fetchHistory } from '@/history/fetchingHistory';
import { getFormattedHistory } from '@/helpers/history';

vi.mock('@/extension/messaging', () => ({
  getHistory: vi.fn(),
  toggleFavoriteNetwork: vi.fn(),
}));

vi.mock('@/extension/messaging/price', () => ({
  getFiats: vi.fn(),
}));

const WALLET = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const CHANGE_ADDRESS = 'bc1qslk39wvggqa0vl8nd6jckaz54dw3vk45c5w60m';
const TESTNET_WALLET = 'tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl';
const COUNTERPARTY = 'bc1q6rz28mcfaxtmd6v789l9rrlrusdprr9pkv76kj';
const TXID_1 = '11'.repeat(32);
const TXID_2 = '22'.repeat(32);
const TXID_3 = '33'.repeat(32);
const BLOCK_HASH = 'aa'.repeat(32);
const ESPLORA_PAGE_SIZE = 25;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status,
  });
}

function bitcoinTx(overrides: Record<string, unknown> = {}) {
  return {
    fee: 141,
    locktime: 0,
    size: 140,
    status: {
      block_hash: BLOCK_HASH,
      block_height: 100,
      block_time: 1_710_000_000,
      confirmed: true,
    },
    txid: TXID_1,
    version: 2,
    vin: [],
    vout: [],
    weight: 561,
    ...overrides,
  };
}

function txidAt(index: number): string {
  return index.toString(16).padStart(64, '0');
}

function outgoingBitcoinTx(index: number) {
  return bitcoinTx({
    txid: txidAt(index),
    vin: [{ prevout: { scriptpubkey_address: WALLET, value: 100_000 } }],
    vout: [
      { scriptpubkey_address: COUNTERPARTY, value: 60_000 },
      { scriptpubkey_address: WALLET, value: 39_859 },
    ],
  });
}

function asBitcoinHistory(history: Awaited<ReturnType<typeof fetchHistory>>): HistoryElement[] {
  return history as HistoryElement[];
}

describe('Bitcoin history fetching', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('respects a revoked preference before reusing stored wrapped addresses and keeps Base58 case', async () => {
    const wrapped = '2Mww8dCYPUpKHofjgcXcBCEGmniw9CoaiD2';
    const enabled = vi.spyOn(recovery, 'includesWrappedBitcoin').mockResolvedValue(true);
    const load = () => fetchHistory('https://blockstream.info/testnet/api', TESTNET_WALLET, 'bitcoin',
      'Bitcoin Testnet', 'BTC', true, [TESTNET_WALLET, wrapped]);
    const fetchFn = vi.fn(async (url: string) =>
      jsonResponse(url.includes(wrapped) ? [bitcoinTx({
        vin: [{ prevout: { scriptpubkey_address: COUNTERPARTY, value: 10_000 } }],
        vout: [{ scriptpubkey_address: wrapped, value: 9_859 }],
      })] : [])
    );
    vi.stubGlobal('fetch', fetchFn);
    await expect(load()).resolves.toMatchObject([{ address: TESTNET_WALLET, transfer: { amount: '9859' } }]);
    expect(fetchFn.mock.calls.some(([url]) => url.includes(wrapped))).toBe(true);
    enabled.mockResolvedValue(false);
    fetchFn.mockClear();
    await expect(load()).resolves.toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0][0]).toContain(TESTNET_WALLET);
    fetchFn.mockImplementation(async () => jsonResponse([bitcoinTx({
      fee: 150,
      vin: [{ prevout: { scriptpubkey_address: wrapped, value: 20_000 } }],
      vout: [{ scriptpubkey_address: TESTNET_WALLET, value: 9_850 }, { scriptpubkey_address: COUNTERPARTY, value: 10_000 }],
    })]));
    await expect(load()).resolves.toMatchObject([{ transfer: { amount: '10000', from: TESTNET_WALLET } }]);
    expect(fetchFn.mock.calls.every(([url]) => url.includes(TESTNET_WALLET))).toBe(true);
  });

  it('normalizes outgoing and incoming BTC transactions from Esplora', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse([
        bitcoinTx({
          vin: [{ prevout: { scriptpubkey_address: WALLET, value: 100_000 } }],
          vout: [
            { scriptpubkey_address: COUNTERPARTY, value: 60_000 },
            { scriptpubkey_address: WALLET, value: 39_859 },
          ],
        }),
        bitcoinTx({
          fee: 200,
          status: { confirmed: false },
          txid: TXID_2,
          vin: [{ prevout: { scriptpubkey_address: COUNTERPARTY, value: 75_200 } }],
          vout: [{ scriptpubkey_address: WALLET, value: 75_000 }],
        }),
        bitcoinTx({
          txid: TXID_3,
          vin: [{ prevout: { scriptpubkey_address: COUNTERPARTY, value: 10_000 } }],
          vout: [{ scriptpubkey_address: COUNTERPARTY, value: 9_900 }],
        }),
      ])
    );
    vi.stubGlobal('fetch', fetchFn);
    // The pending transaction is dated when it was fetched, not at the Unix epoch.
    vi.spyOn(Date, 'now').mockReturnValue(1_761_166_800_500);

    await expect(fetchHistory('https://blockstream.info/api', WALLET, 'bitcoin', 'Bitcoin', 'BTC', true)).resolves.toEqual([
      // The unconfirmed receipt is the newest, so it comes first.
      {
        address: WALLET,
        blockHash: undefined,
        blockHeight: undefined,
        extrinsicHash: TXID_2,
        id: TXID_2,
        success: null,
        timestamp: '1761166800',
        transfer: {
          amount: '75000',
          fee: '0',
          from: COUNTERPARTY,
          to: WALLET,
        },
      },
      {
        address: WALLET,
        blockHash: BLOCK_HASH,
        blockHeight: 100,
        extrinsicHash: TXID_1,
        id: TXID_1,
        success: true,
        timestamp: '1710000000',
        transfer: {
          amount: '60000',
          fee: '141',
          from: WALLET,
          to: COUNTERPARTY,
        },
      },
    ]);
    expect(fetchFn).toHaveBeenCalledWith(`https://blockstream.info/api/address/${WALLET}/txs`, { signal: expect.any(AbortSignal) });
  });

  it('nets wallet-owned change across discovered addresses and deduplicates the shared transaction', async () => {
    const transaction = bitcoinTx({
      vin: [{ prevout: { scriptpubkey_address: WALLET, value: 100_000 } }],
      vout: [
        { scriptpubkey_address: COUNTERPARTY, value: 60_000 },
        { scriptpubkey_address: CHANGE_ADDRESS, value: 39_859 },
      ],
    });
    const fetchFn = vi.fn(async () => jsonResponse([transaction]));
    vi.stubGlobal('fetch', fetchFn);

    await expect(
      fetchHistory(
        'https://blockstream.info/api',
        WALLET,
        'bitcoin',
        'Bitcoin',
        'BTC',
        true,
        [WALLET, CHANGE_ADDRESS]
      )
    ).resolves.toEqual([
      expect.objectContaining({
        id: TXID_1,
        transfer: {
          amount: '60000',
          fee: '141',
          from: WALLET,
          to: COUNTERPARTY,
        },
      }),
    ]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn).toHaveBeenCalledWith(`https://blockstream.info/api/address/${WALLET}/txs`, { signal: expect.any(AbortSignal) });
    expect(fetchFn).toHaveBeenCalledWith(`https://blockstream.info/api/address/${CHANGE_ADDRESS}/txs`, { signal: expect.any(AbortSignal) });
  });

  it('fails a multi-address Bitcoin history refresh closed when any discovered address lookup fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const fetchFn = vi.fn(async (input: string | URL) =>
      input.toString().includes(CHANGE_ADDRESS) ? jsonResponse({ error: 'unavailable' }, 503) : jsonResponse([])
    );
    vi.stubGlobal('fetch', fetchFn);

    const pending = fetchHistory(
      'https://blockstream.info/api',
      WALLET,
      'bitcoin',
      'Bitcoin',
      'BTC',
      true,
      [WALLET, CHANGE_ADDRESS]
    );
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toBeUndefined();
    // Three rounds, each asking both built-in indexers.
    expect(fetchFn.mock.calls.filter(([input]) => String(input).includes(CHANGE_ADDRESS))).toHaveLength(6);

    info.mockRestore();
  });

  it('rejects conflicting transaction bodies for the same txid across discovered addresses', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const fetchFn = vi.fn(async (input: string | URL) =>
      jsonResponse([
        bitcoinTx({
          fee: input.toString().includes(CHANGE_ADDRESS) ? 142 : 141,
          vin: [{ prevout: { scriptpubkey_address: WALLET, value: 100_000 } }],
          vout: [{ scriptpubkey_address: COUNTERPARTY, value: 99_859 }],
        }),
      ])
    );
    vi.stubGlobal('fetch', fetchFn);

    await expect(
      fetchHistory(
        'https://blockstream.info/api',
        WALLET,
        'bitcoin',
        'Bitcoin',
        'BTC',
        true,
        [WALLET, CHANGE_ADDRESS]
      )
    ).resolves.toBeUndefined();

    info.mockRestore();
  });

  it('filters non-native assets and malformed no-movement transactions', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse([
        bitcoinTx({
          vin: [{ prevout: { scriptpubkey_address: WALLET, value: '1000' } }],
          vout: [{ scriptpubkey_address: WALLET, value: '900' }],
        }),
        bitcoinTx({
          txid: TXID_2,
          vin: [{ prevout: { scriptpubkey_address: WALLET, value: 1000 } }],
          vout: [{ scriptpubkey_address: WALLET, value: 859 }],
        }),
      ])
    );
    vi.stubGlobal('fetch', fetchFn);

    await expect(fetchHistory('https://blockstream.info/api', WALLET, 'bitcoin', 'Bitcoin', 'USDC', false)).resolves.toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();

    await expect(fetchHistory('https://blockstream.info/api', WALLET, 'bitcoin', 'Bitcoin', 'BTC', true)).resolves.toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('uses testnet validation and rejects wrong-network addresses before fetch', async () => {
    const fetchFn = vi.fn(async () => jsonResponse([]));
    vi.stubGlobal('fetch', fetchFn);

    await expect(
      fetchHistory('https://blockstream.info/testnet/api', TESTNET_WALLET, 'bitcoin', 'Bitcoin Testnet', 'BTC', true)
    ).resolves.toEqual([]);
    expect(fetchFn).toHaveBeenCalledWith(`https://blockstream.info/testnet/api/address/${TESTNET_WALLET}/txs`, { signal: expect.any(AbortSignal) });

    fetchFn.mockClear();

    await expect(
      fetchHistory('https://blockstream.info/testnet/api', WALLET, 'bitcoin', 'Bitcoin Testnet', 'BTC', true)
    ).resolves.toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('fetches Bitcoin history pages until Esplora returns a short page', async () => {
    const firstPage = Array.from({ length: ESPLORA_PAGE_SIZE }, (_, index) => outgoingBitcoinTx(index + 1));
    const secondPage = [outgoingBitcoinTx(26), outgoingBitcoinTx(27)];
    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = input.toString();

      if (url.endsWith(`/address/${WALLET}/txs`)) return jsonResponse(firstPage);
      if (url.endsWith(`/address/${WALLET}/txs/chain/${txidAt(25)}`)) return jsonResponse(secondPage);

      return jsonResponse([], 404);
    });
    vi.stubGlobal('fetch', fetchFn);

    const history = asBitcoinHistory(
      await fetchHistory('https://blockstream.info/api', WALLET, 'bitcoin', 'Bitcoin', 'BTC', true)
    );

    expect(history).toHaveLength(27);
    expect(history.map(({ id }) => id)).toEqual(Array.from({ length: 27 }, (_, index) => txidAt(index + 1)));
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn).toHaveBeenNthCalledWith(1, `https://blockstream.info/api/address/${WALLET}/txs`, { signal: expect.any(AbortSignal) });
    expect(fetchFn).toHaveBeenNthCalledWith(
      2,
      `https://blockstream.info/api/address/${WALLET}/txs/chain/${txidAt(25)}`, { signal: expect.any(AbortSignal) }
    );
  });

  it.each([0, 1])('does not paginate a full mempool page with only %i confirmed transactions', async (confirmed) => {
    const pending = Array.from({ length: ESPLORA_PAGE_SIZE }, (_, index) => ({
      ...outgoingBitcoinTx(index + 1),
      status: { confirmed: false },
    }));
    const firstPage = [...pending, ...(confirmed ? [outgoingBitcoinTx(26)] : [])];
    const fetchFn = vi.fn(async (url: string | URL) =>
      String(url).endsWith('/txs') ? jsonResponse(firstPage) : jsonResponse({}, 400)
    );
    vi.stubGlobal('fetch', fetchFn);

    const history = await fetchHistory('https://blockstream.info/api', WALLET, 'bitcoin', 'Bitcoin', 'BTC', true);

    expect(fetchFn).toHaveBeenCalledOnce();
    expect(history).toHaveLength(firstPage.length);
  });

  it.each([[26, 60], [30, 60], [50, 60], [70, 60], [30, 20], [50, 0]])(
    'lists every payment once when %i pending and %i confirmed share a first page of 50',
    async (pendingCount, confirmedCount) => {
      const pending = Array.from({ length: pendingCount }, (_, index) => ({ ...outgoingBitcoinTx(index + 1), status: { confirmed: false } }));
      const chain = Array.from({ length: confirmedCount }, (_, index) => outgoingBitcoinTx(1_000 + index));
      const base = `https://mempool.space/api/address/${WALLET}/txs`;
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (!url.startsWith('https://mempool.space/')) return jsonResponse({}, 403);
        if (url === base) return jsonResponse([...pending, ...chain].slice(0, 50));
        const from = url === `${base}/chain` ? 0 : chain.findIndex(({ txid }) => url === `${base}/chain/${txid}`) + 1;

        return from === 0 && url !== `${base}/chain` ? jsonResponse({}, 400) : jsonResponse(chain.slice(from, from + 25));
      }));

      const history = asBitcoinHistory(
        await fetchHistory('https://blockstream.info/api', WALLET, 'bitcoin', 'Bitcoin', 'BTC', true)
      );
      const listed = [...pending.slice(0, 50), ...chain].map(({ txid }) => txid);

      expect(history.map(({ id }) => id).sort()).toEqual(listed.sort());
    }
  );

  it('asks no other indexer when the network names its own', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const fetchFn = vi.fn(async () => jsonResponse({}, 403));
    vi.stubGlobal('fetch', fetchFn);

    const pending = fetchHistory('https://esplora.example/api', WALLET, 'bitcoin', 'Bitcoin', 'BTC', true);
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toBeUndefined();
    expect(new Set((fetchFn.mock.calls as unknown[][]).map(([url]) => new URL(String(url)).host))).toEqual(new Set(['esplora.example']));
  });

  it('deduplicates repeated Bitcoin history pages and stops on a duplicate cursor', async () => {
    const repeatedPage = Array.from({ length: ESPLORA_PAGE_SIZE }, (_, index) => outgoingBitcoinTx(index + 1));
    const fetchFn = vi.fn(async () => jsonResponse(repeatedPage));
    vi.stubGlobal('fetch', fetchFn);

    const history = asBitcoinHistory(
      await fetchHistory('https://blockstream.info/api', WALLET, 'bitcoin', 'Bitcoin', 'BTC', true)
    );

    expect(history).toHaveLength(25);
    expect(history.map(({ id }) => id)).toEqual(Array.from({ length: 25 }, (_, index) => txidAt(index + 1)));
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn).toHaveBeenNthCalledWith(2, `https://blockstream.info/api/address/${WALLET}/txs/chain/${txidAt(25)}`, { signal: expect.any(AbortSignal) });
  });

  it('caps Bitcoin history pagination when every page is full', async () => {
    const fetchFn = vi.fn(async () => {
      const offset = (fetchFn.mock.calls.length - 1) * ESPLORA_PAGE_SIZE;

      return jsonResponse(
        Array.from({ length: ESPLORA_PAGE_SIZE }, (_, index) => outgoingBitcoinTx(offset + index + 1))
      );
    });
    vi.stubGlobal('fetch', fetchFn);

    const history = asBitcoinHistory(
      await fetchHistory('https://blockstream.info/api', WALLET, 'bitcoin', 'Bitcoin', 'BTC', true)
    );

    expect(history).toHaveLength(300);
    expect(history[0]?.id).toBe(txidAt(1));
    expect(history[history.length - 1]?.id).toBe(txidAt(300));
    expect(fetchFn).toHaveBeenCalledTimes(12);
    expect(fetchFn).toHaveBeenNthCalledWith(
      12,
      `https://blockstream.info/api/address/${WALLET}/txs/chain/${txidAt(275)}`, { signal: expect.any(AbortSignal) }
    );
  });

  it('returns undefined on Bitcoin indexer outage so cached history can be preserved', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const fetchFn = vi.fn(async () => jsonResponse({ error: 'unavailable' }, 503));
    vi.stubGlobal('fetch', fetchFn);

    const pending = fetchHistory('https://blockstream.info/api', WALLET, 'bitcoin', 'Bitcoin', 'BTC', true);
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toBeUndefined();
    expect(fetchFn).toHaveBeenCalledTimes(6);
    expect(fetchFn).toHaveBeenCalledWith(`https://mempool.space/api/address/${WALLET}/txs`, { signal: expect.any(AbortSignal) });
    expect(fetchFn).toHaveBeenCalledWith(`https://blockstream.info/api/address/${WALLET}/txs`, { signal: expect.any(AbortSignal) });

    info.mockRestore();
  });

  it('retries a rate-limited Esplora request before loading history', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'Too Many Requests' }, 429))
      .mockResolvedValueOnce(jsonResponse([outgoingBitcoinTx(1)]));
    vi.stubGlobal('fetch', fetchFn);

    const pending = fetchHistory('https://blockstream.info/api', WALLET, 'bitcoin', 'Bitcoin', 'BTC', true);
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toEqual([expect.objectContaining({ id: txidAt(1) })]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('formats Bitcoin history arrays for store pagination shape', () => {
    const formatted = getFormattedHistory(
      [
        {
          address: WALLET,
          id: TXID_1,
          success: true,
          timestamp: '1710000000',
          transfer: {
            amount: '1',
            fee: '0',
            from: '',
            to: WALLET,
          },
        },
      ],
      'bitcoin'
    );

    expect(formatted).toMatchObject({
      nodes: [expect.objectContaining({ id: TXID_1 })],
      pageInfo: { endCursor: '', startCursor: '' },
    });
  });
});
