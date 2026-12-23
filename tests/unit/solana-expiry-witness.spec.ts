import { NOTHING_TO_TELL } from '@extension-base/utils/onceShown';
import { base58Encode } from '@polkadot/util-crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SYSTEM_PROGRAM_ADDRESS, makeSolanaTransfer } from '@extension-base/api/solana/transfer';
import {
  SOLANA_GENESIS_HASHES,
  SolanaRpcClient,
  createClusterBoundSolanaRpcClient,
  type SolanaSignatureResolution,
  type SolanaSignatureStatus,
} from '@extension-base/services/solana-rpc-service';
import vectors from '../../docs/universal-wallet-v2-vectors.json';
import type State from '@extension-base/background/handlers/State';
import type { NetworkJson } from '@extension-base/types';
import type { SolanaPendingSend } from '@extension-base/api/solana/pendingSends';
import { SOLANA_PORTFOLIO_RPC as WITNESS } from '@/consts/solanaDiscovery';
import { UNIVERSAL_WALLET_SOLANA_RPC_FAILOVER_ENDPOINTS as defaults } from '@/consts/solanaRpc';
import { WalletEcosystem } from '@/interfaces';

vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: vi.fn(), set: vi.fn() } }));

const [FIRST, SECOND] = defaults.mainnet;
const HOUR = 60 * 60_000;
const LAST_VALID = 456;
const mnemonic = vectors.vectors[0].mnemonic;
const solanaAddress = vectors.vectors[0].expected.solana.address;
const recipient = vectors.vectors[1].expected.solana.address;
const blockhash = '7GjNiPun3AzEazTZoFEjZgcBMeuaXdpjHq2raZTmTrfs';
const confirmed = { confirmationStatus: 'confirmed', confirmations: 1, err: null, slot: 900 };
const processed = { confirmationStatus: 'processed', confirmations: 0, err: null, slot: 900 };

/** How a host answers about an earlier send, whose last valid block is `LAST_VALID`. */
type Mood =
  | 'dead' // refuses the connection
  | 'lagging' // has not finalized past the last valid block
  | 'landed' // has the transaction, confirmed
  | 'proof' // finalized past the last valid block and has no trace
  | 'refused' // HTTP 403
  | 'stale' // looks the signature up in a state older than the one it finalized
  | 'throttled' // HTTP 429 to everything but its cluster
  | 'throttled lookup' // HTTP 429 to the signature lookup only
  | 'throttled outright' // HTTP 429 to everything
  | 'trace' // has seen the transaction, not confirmed
  | 'wrong cluster';

type Call = { method: string; params: unknown[]; url: string };

const rpcResult = (id: number, result: unknown) => Response.json({ id, jsonrpc: '2.0', result });

/**
 * Hosts that answer over HTTP as mainnet nodes do. `sends` maps the signatures broadcast through them to the number of
 * lookups after which they are confirmed; `seen` gives a signature its own status at the witness.
 */
function serve(
  moods: Record<string, Mood>,
  { confirmsAfter = 1, lastValid = LAST_VALID + 150, relays = true, seen = {} as Record<string, unknown> } = {}
) {
  const calls: Call[] = [];
  const sends = new Map<string, number>();
  const fetchFn = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    const mood = moods[url];

    calls.push({ method, params, url });
    if (mood === undefined) throw new Error(`unexpected request to ${url}`);
    if (mood === 'dead') throw new TypeError('fetch failed');
    if (mood === 'refused') return new Response('no key', { status: 403 });
    if (
      mood === 'throttled outright' ||
      (mood === 'throttled' && method !== 'getGenesisHash') ||
      (mood === 'throttled lookup' && method === 'getSignatureStatuses')
    ) return new Response('too many requests from this address', { headers: { 'retry-after': '1' }, status: 429 });

    switch (method) {
      case 'getGenesisHash':
        return rpcResult(id, SOLANA_GENESIS_HASHES[mood === 'wrong cluster' ? 'devnet' : 'mainnet']);
      case 'getEpochInfo':
        return rpcResult(id, { absoluteSlot: 1_000, blockHeight: mood === 'lagging' ? LAST_VALID : LAST_VALID + 50 });
      case 'getSignatureStatuses':
        return rpcResult(id, {
          context: { slot: mood === 'stale' ? 999 : 1_001 },
          value: (params[0] as string[]).map((signature) => {
            const left = sends.get(signature);

            if (url === WITNESS && signature in seen) return seen[signature];
            if (left !== undefined) {
              sends.set(signature, left - 1);

              return left > 0 ? null : confirmed;
            }

            return mood === 'landed' ? confirmed : mood === 'trace' ? processed : null;
          }),
        });
      case 'getAccountInfo':
        return rpcResult(id, {
          context: { slot: 1 },
          value: { data: ['', 'base64'], executable: false, lamports: 5_000_000, owner: SYSTEM_PROGRAM_ADDRESS },
        });
      case 'getBalance':
        return rpcResult(id, { context: { slot: 1 }, value: 2_000_000_000 });
      case 'getMinimumBalanceForRentExemption':
        return rpcResult(id, 890_880);
      case 'getLatestBlockhash':
        return rpcResult(id, { context: { slot: 1 }, value: { blockhash, lastValidBlockHeight: lastValid } });
      case 'getRecentPrioritizationFees':
        return rpcResult(id, []);
      case 'getFeeForMessage':
        return rpcResult(id, { context: { slot: 1 }, value: 5_000 });
      case 'simulateTransaction':
        return rpcResult(id, { context: { slot: 1 }, value: { err: null, logs: [] } });
      case 'sendTransaction': {
        const bytes = Uint8Array.from(atob(params[0] as string), (char) => char.charCodeAt(0));
        const signature = base58Encode(bytes.slice(1, 65));

        if (!relays) return new Response('bad gateway', { status: 502 });
        if (!sends.has(signature)) sends.set(signature, confirmsAfter);

        return rpcResult(id, signature);
      }
      default:
        throw new Error(`unexpected ${method}`);
    }
  };

  return {
    calls,
    fetchFn,
    askedOf: (url: string) => calls.filter((call) => call.url === url).map(({ method }) => method),
  };
}

// Each test starts past the cluster-check cache, which every client of the worker shares.
let clock = Date.UTC(2026, 11, 21);
const originalFlag = process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS;

beforeEach(() => {
  process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS = 'true';
  vi.spyOn(Date, 'now').mockReturnValue((clock += HOUR));
});

afterEach(() => {
  if (originalFlag === undefined) delete process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS;
  else process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS = originalFlag;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a pending Solana send on the wallet\'s standard mainnet nodes', () => {
  const CREATED = 1_000_000;
  let records: SolanaPendingSend[];
  const pendingStore = {
    list: async () => records,
    refuse: async () => {},
    remove: async (signatures: string[]) => {
      records = records.filter(({ signature }) => !signatures.includes(signature));
    },
    save: async (record: SolanaPendingSend) => {
      records = [...records, record];
    },
  };
  const state = {
    balanceService: { fetchBalance: vi.fn(async () => []) },
    keyringService: {
      exportMnemonic: vi.fn(() => ({ seed: mnemonic })),
      getAllAccounts: vi.fn(() => [{ address: 'account', meta: { solanaAddress, walletEcosystem: WalletEcosystem.Substrate } }]),
    },
    networkService: {
      networkMap: {
        Solana: {
          active: true, assets: [], chainId: 'solana:mainnet', currentProvider: '', customNodes: [], ecosystem: 'solana',
          key: 'Solana', name: 'Solana', nodes: [], providers: {},
        } as unknown as NetworkJson,
      },
    },
  } as unknown as State;

  /** One send through the wallet's own client, from the background's `fetch`. */
  const send = async (at: number, amount = '0.1', maxConfirmationWaitMs = 20_000) => {
    let now = at;
    const callback = vi.fn(() => NOTHING_TO_TELL);

    await makeSolanaTransfer(
      { amount, approvedMaxFee: '1', assetId: 'SOL', callback, from: 'account', networkKey: 'Solana', state, to: recipient },
      undefined,
      { maxConfirmationWaitMs, now: () => now, pendingStore, pollIntervalMs: 1_000, sleep: async (ms) => void (now += ms) }
    );

    return callback;
  };

  /** Journals a send whose broadcast no node acknowledged, then lets its blockhash expire. */
  const journalLostSend = async () => {
    records = [];
    vi.stubGlobal('fetch', serve({ [FIRST]: 'lagging', [SECOND]: 'dead', [WITNESS]: 'dead' }, { relays: false }).fetchFn);
    await expect(send(CREATED, '0.5', 1_000)).rejects.toThrow('solana_broadcast_ambiguous');
    expect(records).toHaveLength(1);
    records = [{ ...records[0], lastValidBlockHeight: LAST_VALID }];
    // The next attempt asks each host for its cluster again.
    vi.mocked(Date.now).mockReturnValue((clock += HOUR));

    return records[0];
  };

  const nextSend = async (moods: Record<string, Mood>, later = 60_000) => {
    const node = serve(moods);

    vi.stubGlobal('fetch', node.fetchFn);
    const outcome = await send(CREATED + later).then(() => 'sent', (error: Error) => error.message);

    return { ...node, outcome };
  };

  it('is released once one standard host and the witness each prove its expiry, while the other standard host is down', async () => {
    await journalLostSend();
    const { calls, outcome } = await nextSend({ [FIRST]: 'proof', [SECOND]: 'dead', [WITNESS]: 'proof' });

    expect(outcome).toBe('sent');
    expect(records).toEqual([]);
    expect(calls.filter(({ method }) => method === 'sendTransaction').map(({ url }) => url)).toEqual([FIRST]);
  });

  it('is reported as gone through when the witness saw it land, although one standard host proved its expiry', async () => {
    const lost = await journalLostSend();
    const { calls, outcome } = await nextSend({ [FIRST]: 'proof', [SECOND]: 'dead', [WITNESS]: 'landed' });

    expect(outcome).toBe('solana_previous_send_confirmed');
    expect(records).toEqual([]);
    expect(calls.some(({ params }) => params[0] === lost.transactionBase64)).toBe(false);
  });

  it.each<Mood>(['trace', 'lagging', 'stale', 'dead', 'refused', 'throttled', 'throttled outright', 'wrong cluster'])(
    'stays held on one host\'s proof when the witness is "%s"',
    async (mood) => {
      const lost = await journalLostSend();
      const { askedOf, calls, outcome } = await nextSend({ [FIRST]: 'proof', [SECOND]: 'dead', [WITNESS]: mood });

      expect(outcome).toBe('solana_previous_send_pending');
      expect(records).toEqual([lost]);
      expect(calls.some(({ method }) => method === 'getLatestBlockhash')).toBe(false);
      if (mood === 'wrong cluster') expect(askedOf(WITNESS)).toEqual(['getGenesisHash']);
    }
  );

  it.each<Mood>(['trace', 'stale', 'dead'])(
    'is released on two standard hosts\' proofs without asking the witness, which is "%s"',
    async (mood) => {
      await journalLostSend();
      const { askedOf, outcome } = await nextSend({ [FIRST]: 'proof', [SECOND]: 'proof', [WITNESS]: mood });

      expect(outcome).toBe('sent');
      expect(records).toEqual([]);
      expect(askedOf(WITNESS)).toEqual([]);
    }
  );

  it('is released with the warning after six hours on one host\'s proof, whatever the witness proves', async () => {
    for (const mood of ['dead', 'proof'] as const) {
      await journalLostSend();
      const { outcome } = await nextSend({ [FIRST]: 'proof', [SECOND]: 'dead', [WITNESS]: mood }, 6 * HOUR);

      expect(outcome).toBe('solana_previous_send_unverified');
      expect(records).toEqual([]);
    }
  });

  it('stays held, and the witness unasked, while no standard host answers, however old the record is', async () => {
    const lost = await journalLostSend();

    for (const later of [60_000, 7 * HOUR]) {
      const { askedOf, outcome } = await nextSend({ [FIRST]: 'dead', [SECOND]: 'dead', [WITNESS]: 'proof' }, later);

      expect(outcome).toBe('solana_previous_send_pending');
      expect(records).toEqual([lost]);
      expect(askedOf(WITNESS)).toEqual([]);
    }
  });

  it('asks the witness once about the earlier send, and nothing about the send that follows', async () => {
    const lost = await journalLostSend();
    // The new transaction is confirmed only after the wallet has polled, checked for expiry and rebroadcast it.
    const node = serve({ [FIRST]: 'proof', [SECOND]: 'dead', [WITNESS]: 'proof' }, { confirmsAfter: 12 });

    vi.stubGlobal('fetch', node.fetchFn);
    const callback = await send(CREATED + 60_000);

    expect(callback).toHaveBeenCalledWith({ status: true });
    expect(records).toEqual([]);
    expect(node.askedOf(WITNESS)).toEqual(['getGenesisHash', 'getEpochInfo', 'getSignatureStatuses']);
    expect(node.calls.filter(({ url }) => url === WITNESS).at(-1)?.params).toEqual([
      [lost.signature],
      { searchTransactionHistory: true },
    ]);

    // The rest of the send, its expiry checks and rebroadcasts included, reached only the standard nodes.
    expect(node.askedOf(FIRST).filter((method) => method === 'getEpochInfo').length).toBeGreaterThan(1);
    expect([...new Set(node.askedOf(FIRST))].sort()).toEqual([
      'getAccountInfo', 'getBalance', 'getEpochInfo', 'getFeeForMessage', 'getGenesisHash', 'getLatestBlockhash',
      'getMinimumBalanceForRentExemption', 'getRecentPrioritizationFees', 'getSignatureStatuses', 'sendTransaction',
      'simulateTransaction',
    ]);
    expect(node.calls.filter(({ method }) => method === 'sendTransaction').length).toBeGreaterThan(1);
  });

  it('is reported expired by its own send once the witness proves it too, and holds nothing', async () => {
    records = [];
    const node = serve(
      { [FIRST]: 'proof', [SECOND]: 'dead', [WITNESS]: 'proof' },
      { confirmsAfter: Number.POSITIVE_INFINITY, lastValid: LAST_VALID }
    );

    vi.stubGlobal('fetch', node.fetchFn);
    await expect(send(CREATED)).rejects.toThrow('solana_transaction_expired');
    expect(records).toEqual([]);
  });
});

describe('the witness of the Solana signature resolution', () => {
  const signature = '5'.repeat(88);
  const query = [{ lastValidBlockHeight: LAST_VALID, signature }];
  const failover = { rounds: 1, sleep: async () => undefined };
  const clientOf = (moods: Record<string, Mood>, rpcUrls: readonly string[] = defaults.mainnet) => {
    const node = serve(moods);

    return { ...node, client: createClusterBoundSolanaRpcClient({ failover, fetchFn: node.fetchFn, network: 'mainnet', rpcUrls }) };
  };

  it.each<[Mood, SolanaSignatureResolution]>([
    ['proof', { provingHosts: 2, state: 'expired' }],
    ['landed', { state: 'landed', status: confirmed as SolanaSignatureStatus }],
    ['trace', { state: 'pending' }],
    ['lagging', { provingHosts: 1, state: 'expired' }],
    ['stale', { provingHosts: 1, state: 'expired' }],
    ['refused', { provingHosts: 1, state: 'expired' }],
    ['dead', { provingHosts: 1, state: 'expired' }],
    ['wrong cluster', { provingHosts: 1, state: 'expired' }],
  ])('turns one host\'s proof, when it answers "%s", into %o', async (mood, resolution) => {
    const { client } = clientOf({ [FIRST]: 'proof', [SECOND]: 'dead', [WITNESS]: mood });

    await expect(client.resolveSignatures(query)).resolves.toEqual([resolution]);
  });

  it.each<[string, Mood, Mood, SolanaSignatureResolution | string]>([
    ['pending, one host lagging', 'proof', 'lagging', { state: 'pending' }],
    ['pending, one host with a trace', 'proof', 'trace', { state: 'pending' }],
    ['pending, no host past the last valid block', 'lagging', 'dead', { state: 'pending' }],
    ['landed', 'landed', 'proof', { state: 'landed', status: confirmed as SolanaSignatureStatus }],
    ['expired, by two hosts', 'proof', 'proof', { provingHosts: 2, state: 'expired' }],
    ['nothing, no host answering', 'dead', 'throttled', 'solana_rpc_http_429'],
  ])('is not contacted when the standard nodes say %s', async (_label, first, second, expected) => {
    const { askedOf, client } = clientOf({ [FIRST]: first, [SECOND]: second, [WITNESS]: 'landed' });
    const resolved = client.resolveSignatures(query);

    if (typeof expected === 'string') await expect(resolved).rejects.toThrow(expected);
    else await expect(resolved).resolves.toEqual([expected]);
    expect(askedOf(WITNESS)).toEqual([]);
  });

  it('is asked once for every signature that needs it, and for no other', async () => {
    const [landing, tracing, expiring] = ['6', '7', '8'].map((digit) => digit.repeat(88));
    const node = serve(
      { [FIRST]: 'proof', [SECOND]: 'dead', [WITNESS]: 'proof' },
      { seen: { [landing]: confirmed, [tracing]: processed } }
    );
    const client = createClusterBoundSolanaRpcClient({ failover, fetchFn: node.fetchFn, network: 'mainnet' });
    const resolutions = await client.resolveSignatures([
      { lastValidBlockHeight: LAST_VALID, signature: landing },
      { lastValidBlockHeight: LAST_VALID + 50, signature },
      { lastValidBlockHeight: LAST_VALID, signature: tracing },
      { lastValidBlockHeight: LAST_VALID, signature: expiring },
    ]);

    // Each answer reaches its own signature; the one no host has proved expired is not put to the witness.
    expect(resolutions).toEqual([
      { state: 'landed', status: confirmed },
      { state: 'pending' },
      { state: 'pending' },
      { provingHosts: 2, state: 'expired' },
    ]);
    expect(node.askedOf(WITNESS)).toEqual(['getGenesisHash', 'getEpochInfo', 'getSignatureStatuses']);
    expect(node.calls.filter(({ url }) => url === WITNESS).at(-1)?.params[0]).toEqual([landing, tracing, expiring]);
  });

  it('is asked beside a node the user added, which keeps the standard nodes in its pool', async () => {
    const custom = 'https://my-node.example';
    const { client } = clientOf({ [custom]: 'proof', [FIRST]: 'dead', [SECOND]: 'dead', [WITNESS]: 'proof' }, [custom, ...defaults.mainnet]);

    await expect(client.resolveSignatures(query)).resolves.toEqual([{ provingHosts: 2, state: 'expired' }]);
  });

  it('is one host, however the pool spells it', async () => {
    const spelled = `${WITNESS}/v1`;
    const { client } = clientOf(
      { [spelled]: 'proof', [FIRST]: 'dead', [SECOND]: 'dead', [WITNESS]: 'proof' },
      [...defaults.mainnet, spelled]
    );
    const listed = clientOf({ [FIRST]: 'dead', [SECOND]: 'dead', [WITNESS]: 'proof' }, [...defaults.mainnet, WITNESS]);

    await expect(client.resolveSignatures(query)).resolves.toEqual([{ provingHosts: 1, state: 'expired' }]);
    await expect(listed.client.resolveSignatures(query)).resolves.toEqual([{ provingHosts: 1, state: 'expired' }]);
    // Its cluster is already known; as a listed node it is asked once, not again as the witness.
    expect(listed.askedOf(WITNESS)).toEqual(['getEpochInfo', 'getSignatureStatuses']);
  });

  describe('that does not answer', () => {
    const DEADLINE = 8_000;
    const slowly = (first: Mood, second: Mood, delays: Record<string, number>) => {
      vi.useFakeTimers();
      // Past the cluster-check cache here too, so the witness's own check is part of its round.
      vi.setSystemTime((clock += HOUR));
      const node = serve({ [FIRST]: first, [SECOND]: second, [WITNESS]: 'proof' });
      const fetchFn = async (input: string | URL, init?: RequestInit) => {
        const { method } = JSON.parse(String(init?.body)) as { method: string };

        if (String(input) === WITNESS && delays[method]) {
          const answer = await node.fetchFn(input, init);

          return new Promise<Response>((resolve) => setTimeout(() => resolve(answer), delays[method]));
        }

        return node.fetchFn(input, init);
      };
      const settled = vi.fn();
      const client = createClusterBoundSolanaRpcClient({ failover, fetchFn, network: 'mainnet' });

      client.resolveSignatures(query).then(settled, settled);

      return { ...node, settled };
    };

    it.each<[string, Record<string, number>, string[]]>([
      ['its cluster check', { getGenesisHash: 9_000 }, ['getGenesisHash']],
      ['its finality', { getEpochInfo: 9_000 }, ['getGenesisHash', 'getEpochInfo']],
      ['its lookup', { getSignatureStatuses: 9_000 }, ['getGenesisHash', 'getEpochInfo', 'getSignatureStatuses']],
      ['any step quickly', { getEpochInfo: 5_000, getGenesisHash: 5_000 }, ['getGenesisHash', 'getEpochInfo']],
    ])('costs one deadline in all, and is asked nothing more, when it delays %s', async (_label, delays, asked) => {
      const { askedOf, settled } = slowly('proof', 'dead', delays);

      await vi.advanceTimersByTimeAsync(DEADLINE - 1);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toHaveBeenCalledWith([{ provingHosts: 1, state: 'expired' }]);
      // A late answer changes nothing and starts nothing.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(askedOf(WITNESS)).toEqual(asked);
      expect(settled).toHaveBeenCalledOnce();
    });

    it.each<[Mood, Mood]>([['proof', 'proof'], ['lagging', 'dead'], ['landed', 'dead'], ['dead', 'dead']])(
      'costs nothing when the standard nodes are "%s" and "%s"',
      async (first, second) => {
        const { settled } = slowly(first, second, { getGenesisHash: 9_000 });

        await vi.advanceTimersByTimeAsync(0);
        expect(settled).toHaveBeenCalledOnce();
      }
    );
  });

  it.each<[Mood, string[]]>([
    ['throttled outright', ['getGenesisHash']],
    ['throttled', ['getGenesisHash', 'getEpochInfo']],
    ['throttled lookup', ['getGenesisHash', 'getEpochInfo', 'getSignatureStatuses']],
  ])('is asked each step at most once when it is "%s", which changes nothing about the others', async (mood, asked) => {
    const sleep = vi.fn(async () => undefined);
    const node = serve({ [FIRST]: 'proof', [SECOND]: 'dead', [WITNESS]: mood });
    // The default retry policy, whose waits would show here.
    const client = createClusterBoundSolanaRpcClient({ failover: { sleep }, fetchFn: node.fetchFn, network: 'mainnet' });

    // One attempt at the refused step, nothing after it, and no wait for the time it named.
    await expect(client.resolveSignatures(query)).resolves.toEqual([{ provingHosts: 1, state: 'expired' }]);
    expect(node.askedOf(WITNESS)).toEqual(asked);

    // The next call asks again, once, and its cluster check is not repeated once it has passed.
    node.calls.length = 0;
    await client.resolveSignatures(query);
    expect(node.askedOf(WITNESS)).toEqual(mood === 'throttled outright' ? asked : asked.slice(1));
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each<[string, readonly string[]]>([
    ['a custom node alone', ['https://my-node.example']],
    ['only one of the standard nodes', [FIRST]],
  ])('is never contacted for a pool of %s', async (_label, rpcUrls) => {
    const { calls, client } = clientOf({ 'https://my-node.example': 'proof', [FIRST]: 'proof' }, rpcUrls);

    await expect(client.resolveSignatures(query)).resolves.toEqual([{ provingHosts: 1, state: 'expired' }]);
    expect(new Set(calls.map(({ url }) => url))).toEqual(new Set(rpcUrls));
  });

  it('is never contacted on devnet, or by a client that verifies no cluster', async () => {
    const devnet = serve(Object.fromEntries(defaults.devnet.map((url) => [url, 'wrong cluster' as const])));
    const unbound = serve({ [FIRST]: 'proof', [SECOND]: 'dead' });

    for (const client of [
      createClusterBoundSolanaRpcClient({ failover, fetchFn: devnet.fetchFn, network: 'devnet' }),
      new SolanaRpcClient({ failover, fetchFn: unbound.fetchFn }),
    ]) await expect(client.resolveSignatures(query)).resolves.toEqual([{ provingHosts: 1, state: 'expired' }]);
    expect(devnet.askedOf(WITNESS)).toEqual([]);
    expect(unbound.askedOf(WITNESS)).toEqual([]);
  });

  it('never serves another method, even when every standard node is down', async () => {
    const { calls, client } = clientOf({ [FIRST]: 'dead', [SECOND]: 'dead', [WITNESS]: 'proof' });
    const transaction = btoa('signed bytes');
    const requests: Array<() => Promise<unknown>> = [
      () => client.sendRawTransaction(transaction),
      () => client.sendRawTransaction(transaction, { maxRetries: 0, skipPreflight: true }),
      () => client.simulateTransaction(transaction),
      () => client.getSignatureStatuses([signature]),
      () => client.getLatestBlockhash(),
      () => client.getBlockHeight(),
      () => client.getFeeForMessage(transaction),
      () => client.getMinimumBalanceForRentExemption(0),
      () => client.getRecentPrioritizationFees(),
      () => client.getAccountInfo(recipient),
      () => client.getMultipleAccounts([recipient]),
      () => client.getBalance(recipient),
      () => client.getGenesisHash(),
      () => client.getRecentSignatures(recipient, 5),
      () => client.getHistoryTransaction(signature),
    ];

    for (const request of requests) await expect(request()).rejects.toThrow();
    expect(new Set(calls.map(({ url }) => url))).toEqual(new Set([FIRST, SECOND]));
  });
});
