import { deriveAssociatedTokenAddress, SPL_TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS } from '@/util/solanaAddress';
import { fetchHistory } from '@/history/fetchingHistory';
import { getFormattedHistory } from '@/helpers/history';

vi.mock('@/extension/messaging', () => ({
  getHistory: vi.fn(),
  toggleFavoriteNetwork: vi.fn(),
}));

vi.mock('@/extension/messaging/price', () => ({
  getFiats: vi.fn(),
}));

const WALLET = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const MINT = 'So11111111111111111111111111111111111111112';
const OTHER_MINT = '5Pobwp6d9ihN9Nz38f87gVCEBFMgipFiSM2VtUhVit6w';
const SIGNATURE =
  '5Nf8p3dZAbCdEfGhijkLmNoPqRsTuVwXyZ123456789ABCDEFGHJKLMNPQRSTUVWXYZabcd';

function serviceInfo(overrides: Record<string, unknown> = {}) {
  return {
    capabilities: ['wallet-history'],
    chainId: 'solana:mainnet',
    ecosystem: 'solana',
    endpoints: {},
    network: 'mainnet',
    publicBaseUrl: 'https://si.soramitsu.io',
    readOnly: true,
    schemaVersion: 1,
    serviceId: 'si.soramitsu.io',
    serviceName: 'Soramitsu Solana Indexer',
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status,
  });
}

function transaction(overrides: Record<string, unknown> = {}) {
  return {
    feeLamports: '5000',
    nativeBalanceChangeLamports: '-1005000',
    programIds: [],
    signature: SIGNATURE,
    slot: 100,
    solswapRoute: null,
    status: 'success',
    timestamp: 1_710_000_000,
    tokenBalanceChanges: [],
    ...overrides,
  };
}

describe('Solana history fetching', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('normalizes native SOL transactions from SI', async () => {
    const fetchFn = vi.fn(async (input: string | URL) => {
      if (input.toString().endsWith('/api/indexer/v1/service-info')) return jsonResponse(serviceInfo());

      return jsonResponse({
        before: null,
        limit: 100,
        nextBefore: null,
        syncedAt: 1,
        total: 2,
        transactions: [transaction(), transaction({ nativeBalanceChangeLamports: '0', signature: `${SIGNATURE}1` })],
        wallet: WALLET,
      });
    });
    vi.stubGlobal('fetch', fetchFn);

    await expect(fetchHistory('https://si.soramitsu.io', WALLET, 'solana', 'Solana', 'SOL', true)).resolves.toEqual([
      {
        address: WALLET,
        blockHash: SIGNATURE,
        extrinsicHash: SIGNATURE,
        id: SIGNATURE,
        success: true,
        timestamp: '1710000000',
        transfer: {
          amount: '1005000',
          fee: '5000',
          from: WALLET,
          to: '',
        },
      },
    ]);
    expect(fetchFn).toHaveBeenCalledWith('https://si.soramitsu.io/api/indexer/v1/service-info', { signal: expect.any(AbortSignal) });
    expect(fetchFn).toHaveBeenCalledWith(`https://si.soramitsu.io/api/indexer/v1/accounts/${WALLET}/txs?limit=100`, { signal: expect.any(AbortSignal) });
  });

  it('aggregates matching Solana token deltas and filters unrelated token transactions', async () => {
    const fetchFn = vi.fn(async (input: string | URL) => {
      if (input.toString().endsWith('/api/indexer/v1/service-info')) return jsonResponse(serviceInfo());

      return jsonResponse({
        before: null,
        limit: 100,
        nextBefore: null,
        syncedAt: 1,
        total: 2,
        transactions: [
          transaction({
            nativeBalanceChangeLamports: '-5000',
            tokenBalanceChanges: [
              { amountDelta: '500', decimals: 6, mint: MINT, postAmount: '500', preAmount: '0', uiAmountDeltaString: '0.0005' },
              { amountDelta: '-200', decimals: 6, mint: MINT, postAmount: '300', preAmount: '500', uiAmountDeltaString: '-0.0002' },
              { amountDelta: '999', decimals: 9, mint: OTHER_MINT, postAmount: '999', preAmount: '0', uiAmountDeltaString: '0.000000999' },
            ],
          }),
          transaction({
            signature: `${SIGNATURE}2`,
            tokenBalanceChanges: [
              { amountDelta: '1', decimals: 9, mint: OTHER_MINT, postAmount: '1', preAmount: '0', uiAmountDeltaString: '0.000000001' },
            ],
          }),
        ],
        wallet: WALLET,
      });
    });
    vi.stubGlobal('fetch', fetchFn);

    await expect(fetchHistory('https://si.soramitsu.io', WALLET, 'solana', 'Solana', MINT, false)).resolves.toEqual([
      expect.objectContaining({
        address: WALLET,
        id: SIGNATURE,
        transfer: {
          amount: '300',
          fee: '5000',
          from: '',
          to: WALLET,
        },
      }),
    ]);
  });

  it('rejects Solana history from a misrouted SI service identity before transaction reads', async () => {
    const fetchFn = vi.fn(async (input: string | URL) => {
      if (input.toString().endsWith('/api/indexer/v1/service-info')) {
        return jsonResponse(serviceInfo({ publicBaseUrl: 'https://ti.soramitsu.io', serviceId: 'ti.soramitsu.io' }));
      }

      throw new Error('transaction endpoint should not be called');
    });
    vi.stubGlobal('fetch', fetchFn);

    await expect(fetchHistory('https://si.soramitsu.io', WALLET, 'solana', 'Solana', 'SOL', true)).resolves.toBeUndefined();
    expect(fetchFn.mock.calls.filter(([input]) => String(input).includes('si.soramitsu.io'))).toHaveLength(1);
    expect(fetchFn).toHaveBeenCalledWith('https://si.soramitsu.io/api/indexer/v1/service-info', { signal: expect.any(AbortSignal) });
  });

  it.each(['mainnet', 'devnet'] as const)('gets incoming SPL transfers for %s from the verified recipient token account', async (network) => {
    const genesis = network === 'mainnet'
      ? '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' : 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
    const read: string[] = [];
    const tokenProgram = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
    const fetchFn = vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (String(url).includes('si.soramitsu.io')) return jsonResponse({ error: 'not deployed' }, 404);
      const { method, params, id } = JSON.parse(String(init?.body));
      read.push(method);
      const payload = (result: unknown) => jsonResponse({ jsonrpc: '2.0', id, result });
      if (method === 'getGenesisHash') return payload(genesis);
      if (method === 'getTokenAccountsByOwner') {
        expect(params[1]).toEqual({ mint: MINT });
        return payload({ value: [{ pubkey: OTHER_MINT, account: {
          data: { parsed: { type: 'account', info: { owner: WALLET, mint: MINT, tokenAmount: { decimals: 9 } } } },
          lamports: 43, owner: tokenProgram, executable: false,
        } }] });
      }
      if (method === 'getSignaturesForAddress') return payload(params[0] === OTHER_MINT ? [{ signature: SIGNATURE, slot: 42 }] : []);
      expect(method).toBe('getTransaction');
      expect(params[1]).toMatchObject({ maxSupportedTransactionVersion: 1 });
      return payload({
        slot: 42, blockTime: 1710000000, transaction: { signatures: [SIGNATURE], message: { accountKeys: [{ pubkey: OTHER_MINT }] } },
        meta: { fee: 5000, err: null, preTokenBalances: [
          { accountIndex: 0, owner: OTHER_MINT, mint: MINT, uiTokenAmount: { amount: '21', decimals: 9 } },
        ], postTokenBalances: [
          { accountIndex: 0, owner: WALLET, mint: MINT, uiTokenAmount: { amount: '9007199254740993', decimals: 9 } },
        ] },
      });
    });
    vi.stubGlobal('fetch', fetchFn);
    await expect(fetchHistory('https://si.soramitsu.io', WALLET, 'solana', 'Solana', MINT, false,
      undefined, `solana:${network}`, [`https://${network}.example`])).resolves.toEqual([
      expect.objectContaining({ id: SIGNATURE, transfer: { amount: '9007199254740993', fee: '5000', from: '', to: WALLET } }),
    ]);
    expect(fetchFn.mock.calls.filter(([input]) => String(input).includes('si.soramitsu.io'))).toHaveLength(network === 'mainnet' ? 1 : 0);
    expect(read[0]).toBe('getGenesisHash');
    for (const [url, init] of fetchFn.mock.calls) {
      if (!String(url).includes('si.soramitsu.io')) {
        expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' });
      }
    }
  });

  it.each([SPL_TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS])(
    'finds incoming credits on a busy wallet when the owner index refuses reads for %s', async (program) => {
      const associated = deriveAssociatedTokenAddress({ mint: MINT, owner: WALLET, tokenProgramId: program });
      const newer = Array.from('123456789A', (id, i) => ({ signature: id.repeat(87), slot: 42 + i }));
      const detail: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
        const { method, params, id } = JSON.parse(init.body);
        const ok = (result: unknown) => jsonResponse({ jsonrpc: '2.0', id, result });
        if (method === 'getGenesisHash') return ok('EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
        if (method === 'getTokenAccountsByOwner') {
          return jsonResponse({ jsonrpc: '2.0', id, error: { code: -32601, message: 'index disabled' } });
        }
        if (method === 'getAccountInfo') {
          expect(params[0]).toBe(MINT);
          return ok({ value: {
            executable: false, lamports: 50, owner: program,
            data: { parsed: { type: 'mint', info: { decimals: 9 } } },
          } });
        }
        if (method === 'getSignaturesForAddress') {
          return ok(params[0] === WALLET ? newer : params[0] === associated ? [{ signature: SIGNATURE, slot: 41 }] : []);
        }
        expect(method).toBe('getTransaction');
        const signature = params[0];
        detail.push(signature);
        const credit = signature === SIGNATURE;
        return ok({
          slot: credit ? 41 : newer.find((row) => row.signature === signature)?.slot,
          blockTime: 1710000000,
          transaction: { signatures: [signature], message: { accountKeys: [{ pubkey: credit ? associated : WALLET }] } },
          meta: { err: null, fee: 5000, preTokenBalances: [], postTokenBalances: credit ? [{
            accountIndex: 0, programId: program, mint: MINT, owner: WALLET, uiTokenAmount: { amount: '345', decimals: 9 },
          }] : [] },
        });
      }));
      await expect(fetchHistory('', WALLET, 'solana', 'Solana Devnet', MINT, false,
        undefined, 'solana:devnet', ['https://history.example'])).resolves.toMatchObject([
        { id: SIGNATURE, transfer: { amount: '345', to: WALLET } },
      ]);
      expect(detail).toHaveLength(10);
      expect(new Set(detail).size).toBe(10);
    }
  );

  it.each(['slot', 'address', 'signature'])('does not accept an unrelated Solana transaction with a mismatched %s', async (field) => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const { method, id } = JSON.parse(init.body);
      const ok = (result: unknown) => jsonResponse({ jsonrpc: '2.0', id, result });
      if (method === 'getGenesisHash') return ok('EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
      if (method === 'getSignaturesForAddress') return ok([{ signature: SIGNATURE, slot: 42 }]);
      return ok({
        slot: field === 'slot' ? 43 : 42, blockTime: 1710000000,
        transaction: {
          signatures: [field === 'signature' ? '1'.repeat(87) : SIGNATURE],
          message: { accountKeys: [{ pubkey: field === 'address' ? OTHER_MINT : WALLET }] },
        },
        meta: { err: null, fee: 5, preBalances: [15], postBalances: [10] },
      });
    }));
    await expect(fetchHistory('', WALLET, 'solana', 'Solana Devnet', 'SOL', true,
      undefined, 'solana:devnet', ['https://history.example'])).resolves.toBeUndefined();
  });

  it('keeps verified movements when a different transaction body was pruned and preserves cache on total loss', async () => {
    let allMissing = false;
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const { method, params, id } = JSON.parse(init.body);
      const ok = (result: unknown) => jsonResponse({ jsonrpc: '2.0', id, result });
      if (method === 'getGenesisHash') return ok('EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
      if (method === 'getSignaturesForAddress') return ok([{ signature: SIGNATURE, slot: 42 }, { signature: '2'.repeat(87), slot: 41 }]);
      if (params[0] !== SIGNATURE || allMissing) return ok(null);
      return ok({
        slot: 42, blockTime: 1710000000,
        transaction: { signatures: [SIGNATURE], message: { accountKeys: [{ pubkey: WALLET }] } },
        meta: { err: null, fee: 5, preBalances: [15], postBalances: [10] },
      });
    }));
    const load = () => fetchHistory('', WALLET, 'solana', 'Solana Devnet', 'SOL', true,
      undefined, 'solana:devnet', ['https://history.example']);
    await expect(load()).resolves.toMatchObject([{ id: SIGNATURE, transfer: { amount: '5' } }]);
    allMissing = true;
    await expect(load()).resolves.toBeUndefined();
  });

  it('preserves the exact native delta across balances that are too large for a JavaScript number', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const { method, id } = JSON.parse(init.body);
      if (method === 'getGenesisHash') return jsonResponse({ jsonrpc: '2.0', id, result: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' });
      if (method === 'getSignaturesForAddress') return jsonResponse({ jsonrpc: '2.0', id, result: [{ signature: SIGNATURE, slot: 7 }] });
      // These are unquoted u64 values exactly as transmitted in a JSON-RPC getTransaction response.
      return new Response(`{"jsonrpc":"2.0","id":${id},"result":{"slot":7,"blockTime":1710000000,"transaction":{"signatures":["${SIGNATURE}"],"message":{"accountKeys":[{"pubkey":"${WALLET}"}]}},"meta":{"err":null,"fee":5000,"preBalances":[9007199254740993],"postBalances":[9007199254740995]}}}`);
    }));
    await expect(fetchHistory('', WALLET, 'solana', 'Solana Devnet', 'SOL', true, undefined, 'solana:devnet',
      ['https://large-balances.example'])).resolves.toEqual([
      expect.objectContaining({ transfer: expect.objectContaining({ amount: '2', to: WALLET }) }),
    ]);
  });

  it('does not read a different Solana cluster for an unsupported chain', async () => {
    const fetchFn = vi.fn();
    vi.stubGlobal('fetch', fetchFn);
    await expect(fetchHistory('', WALLET, 'solana', 'Solana Testnet', 'SOL', true)).resolves.toBeUndefined();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('formats Solana history arrays for store pagination shape', () => {
    const formatted = getFormattedHistory(
      [
        {
          address: WALLET,
          id: SIGNATURE,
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
      'solana'
    );

    expect(formatted).toMatchObject({
      nodes: [expect.objectContaining({ id: SIGNATURE })],
      pageInfo: { endCursor: '', startCursor: '' },
    });
  });
});
