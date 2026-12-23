import { APIItemState } from '@extension-base/api/types/networks';
import { getMockAssets } from '@extension-base/background/helpers/assets';
import BalanceService from '@extension-base/services/balance-service';
import SolanaBalanceService from '@extension-base/services/balance-service/SolanaBalanceService';
import { createSolanaRpcBalanceClient } from '@extension-base/services/balance-service/solanaRpcBalances';
import {
  createClusterBoundSolanaRpcClient,
  SOLANA_GENESIS_HASHES,
  SolanaRpcClient,
} from '@extension-base/services/solana-rpc-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type State from '@extension-base/background/handlers/State';
import type { NetworkJson } from '@extension-base/types';
import type {
  SolanaTokenBalance,
  SolanaWalletBalancesResponse,
} from '@extension-base/services/solana-indexer-service';
import { UNIVERSAL_WALLET_SOLANA_RPC_FAILOVER_ENDPOINTS } from '@/consts/solanaRpc';
import { WalletEcosystem } from '@/interfaces';
import { createUniversalWalletRegistryNetworks } from '@/util/universalWalletRegistryNetworks';

const storageMock = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));

vi.mock('@extension-base/stores/Storage', () => ({ storage: storageMock }));

const WALLET = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const SIGNATURE = '5NfHnqDyzT9qyfxZDq2sSskAMGuFZ3VRqW4EQxghKqrKYdKq6cZNW1J34w7qE6nGx1eDQe5s2eKxB2ZtE1xU9qgN';
const [PUBLICNODE, VIBE_STATION] = UNIVERSAL_WALLET_SOLANA_RPC_FAILOVER_ENDPOINTS.mainnet;
// Restored or custom node lists can still include these two retired defaults.
const MAINNET_BETA = 'https://api.mainnet-beta.solana.com';
const DRPC = 'https://solana.drpc.org';
const historicalNodes = [MAINNET_BETA, PUBLICNODE, VIBE_STATION, DRPC];
const noWait = { sleep: async () => undefined };

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' }, status });
const rpcResult = (id: number, result: unknown) => jsonResponse({ id, jsonrpc: '2.0', result });

type Answer = (body: { id: number; method: string }) => Response;

/**
 * The production endpoints as they answered an extension origin on 2026-10-10 (audit EXT-R2) and 2026-10-24: the
 * public mainnet node refuses every request carrying an Origin header with 403, publicnode serves balances but refuses
 * token accounts with 403, Solana Vibe Station's public node serves token accounts (and answers 429 to requests that
 * arrive together), and drpc's free plan answers 400 for Solana.
 */
const THROTTLED: Answer = () =>
  new Response('<html><head><title>429 Too Many Requests</title></head></html>', {
    headers: { 'content-type': 'text/html' },
    status: 429,
  });
const usdcAccount = {
  account: {
    data: {
      parsed: {
        info: { mint: USDC_MINT, owner: WALLET, state: 'initialized', tokenAmount: { amount: '12500000', decimals: 6, uiAmountString: '12.5' } },
        type: 'account',
      },
      program: 'spl-token',
      space: 165,
    },
    executable: false,
    lamports: 2_039_280,
    owner: SPL_TOKEN_PROGRAM,
    space: 165,
  },
  pubkey: '7YttLkHDoNj9wyDur5pM1ejNaAvT9X4eqaYcHQqtj2G5',
};
const PRODUCTION_FROM_AN_EXTENSION: Record<string, Answer> = {
  [MAINNET_BETA]: () => jsonResponse({ jsonrpc: '2.0', error: { code: 403, message: 'Access forbidden' } }, 403),
  [PUBLICNODE]: ({ id, method }) =>
    method === 'getTokenAccountsByOwner'
      ? new Response('Request blocked', { status: 403 })
      : method === 'sendTransaction'
        ? rpcResult(id, SIGNATURE)
        : rpcResult(id, { context: { slot: 1 }, value: 2_500_000_000 }),
  [VIBE_STATION]: ({ id, method }) =>
    method === 'getTokenAccountsByOwner'
      ? rpcResult(id, { context: { slot: 1 }, value: [] })
      : rpcResult(id, { context: { slot: 1 }, value: 2_500_000_000 }),
  [DRPC]: () => jsonResponse({ message: 'chain is not available on free plan' }, 400),
};
// Every node refuses the token accounts: the throttling node is mid-burst.
const NO_NODE_SERVES_TOKEN_ACCOUNTS: Record<string, Answer> = { ...PRODUCTION_FROM_AN_EXTENSION, [VIBE_STATION]: THROTTLED };

function endpoints(answers: Record<string, Answer>, { clusterBound = false } = {}) {
  const posts: Array<{ method: string; url: string }> = [];
  const fetchFn = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const body = JSON.parse(init?.body as string);
    const url = input.toString().replace(/\/$/u, '');

    posts.push({ method: body.method, url });

    return answers[url](body);
  });
  const options = { fetchFn, network: 'mainnet' as const, failover: noWait, rpcUrls: historicalNodes };

  return { client: clusterBound ? createClusterBoundSolanaRpcClient(options) : new SolanaRpcClient(options), posts };
}

describe('Solana JSON-RPC endpoints that refuse the extension', () => {
  // Each case starts after the wallet has forgotten which nodes refused token accounts in the case before, an hour
  // later, so a case that moves the clock on by itself cannot carry its refusals into the next.
  let clock = Date.parse('2026-10-24T00:00:00Z');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime((clock += 60 * 60_000));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the balance from the next endpoint after a 403, instead of giving up', async () => {
    const { client, posts } = endpoints(PRODUCTION_FROM_AN_EXTENSION);

    await expect(client.getBalance(WALLET)).resolves.toBe(2_500_000_000);
    expect(posts.map(({ url }) => url)).toEqual([MAINNET_BETA, PUBLICNODE]);
  });

  it('fails over on 401 the same way (a key or a paid plan is required)', async () => {
    const { client, posts } = endpoints({
      ...PRODUCTION_FROM_AN_EXTENSION,
      [MAINNET_BETA]: () => new Response('Unauthorized', { status: 401 }),
    });

    await expect(client.getBalance(WALLET)).resolves.toBe(2_500_000_000);
    expect(posts.map(({ url }) => url)).toEqual([MAINNET_BETA, PUBLICNODE]);
  });

  it('keeps asking the endpoint that served, not the last one that refused', async () => {
    const { client, posts } = endpoints(NO_NODE_SERVES_TOKEN_ACCOUNTS);

    await client.getBalance(WALLET);
    posts.length = 0;
    // Every endpoint refuses token accounts, drpc's free plan with a 400. None of them is an answer to the call.
    await expect(client.getTokenAccountsByOwner(WALLET, SPL_TOKEN_PROGRAM)).rejects.toMatchObject({
      name: 'SolanaRpcError',
      message: expect.stringMatching(/^solana_rpc_http_4(00|03|29)$/u),
    });
    expect(new Set(posts.map(({ url }) => url))).toEqual(new Set([MAINNET_BETA, PUBLICNODE, VIBE_STATION, DRPC]));
    posts.length = 0;

    await expect(client.getBalance(WALLET)).resolves.toBe(2_500_000_000);
    expect(posts.map(({ url }) => url)).toEqual([PUBLICNODE]);
  });

  it('shows SOL when only the token accounts are refused, and says the tokens were not read', async () => {
    const { client } = endpoints(NO_NODE_SERVES_TOKEN_ACCOUNTS);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const balances = await createSolanaRpcBalanceClient(client).getBalances(WALLET);

    expect(balances).toMatchObject({
      native: { lamports: '2500000000', uiAmountString: '2.5' },
      tokens: [],
      tokensUnavailable: true,
    });
    warn.mockRestore();
  });

  it('broadcasts through the next endpoint after a refusal, and a refusal is never "maybe sent"', async () => {
    const { client, posts } = endpoints(PRODUCTION_FROM_AN_EXTENSION);
    const signed = Buffer.from([
      1,
      ...new Uint8Array(64).fill(7),
      ...[1, 0, 1, 2],
      ...new Uint8Array(32).fill(1),
      ...new Uint8Array(32),
      ...new Uint8Array(32).fill(9),
      ...[1, 1, 1, 0, 0],
    ]).toString('base64');

    await expect(client.sendRawTransaction(signed)).resolves.toBe(SIGNATURE);
    expect(posts.map(({ url }) => url)).toEqual([MAINNET_BETA, PUBLICNODE]);

    // As in the wallet: an endpoint is asked for its cluster first, so one that refuses every call never gets the send.
    const refusedEverywhere = endpoints({
      [MAINNET_BETA]: PRODUCTION_FROM_AN_EXTENSION[MAINNET_BETA],
      [PUBLICNODE]: () => new Response('Request blocked', { status: 403 }),
      [VIBE_STATION]: () => new Response('Request blocked', { status: 403 }),
      [DRPC]: PRODUCTION_FROM_AN_EXTENSION[DRPC],
    }, { clusterBound: true });

    await expect(refusedEverywhere.client.sendRawTransaction(signed)).rejects.toMatchObject({
      ambiguous: false,
      message: 'solana_broadcast_rejected',
    });
    expect(refusedEverywhere.posts.map(({ method }) => method)).toEqual(Array(4).fill('getGenesisHash'));
  });

  it('reads the token accounts from the node that serves them when PublicNode refuses', async () => {
    const { client, posts } = endpoints({
      ...PRODUCTION_FROM_AN_EXTENSION,
      [VIBE_STATION]: ({ id, method, params }: { id: number; method: string; params?: unknown[] }) =>
        method === 'getTokenAccountsByOwner'
          ? rpcResult(id, { context: { slot: 1 }, value: (params?.[1] as { programId?: string })?.programId === SPL_TOKEN_PROGRAM ? [usdcAccount] : [] })
          : rpcResult(id, { context: { slot: 1 }, value: 2_500_000_000 }),
    } as Record<string, Answer>);

    const balances = await createSolanaRpcBalanceClient(client).getBalances(WALLET);

    expect(balances.tokensUnavailable).toBeUndefined();
    expect(balances.tokens).toEqual([expect.objectContaining({ amount: '12500000', mint: USDC_MINT, program: 'spl-token' })]);
    expect(posts.filter(({ url, method }) => url === VIBE_STATION && method === 'getTokenAccountsByOwner')).toHaveLength(2);
  });

  it('asks for the two token programs one after the other, so a throttling node is never hit by both at once', async () => {
    let inFlight = 0;
    let most = 0;
    const slowTokenAccounts: Answer = ({ id, method }) => {
      if (method !== 'getTokenAccountsByOwner') return rpcResult(id, { context: { slot: 1 }, value: 2_500_000_000 });
      inFlight += 1;
      most = Math.max(most, inFlight);
      return rpcResult(id, { context: { slot: 1 }, value: [] });
    };
    const posts: string[] = [];
    const fetchFn = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string);
      const url = input.toString().replace(/\/$/u, '');

      posts.push(`${url} ${body.method}`);
      if (url !== VIBE_STATION) return PRODUCTION_FROM_AN_EXTENSION[url](body);

      const response = slowTokenAccounts(body);

      await new Promise((resolve) => setTimeout(resolve, 5));
      if (body.method === 'getTokenAccountsByOwner') inFlight -= 1;

      return response;
    });
    const client = new SolanaRpcClient({ fetchFn, network: 'mainnet', failover: noWait });

    await createSolanaRpcBalanceClient(client).getBalances(WALLET);

    expect(most).toBe(1);
  });

  it('still reads both token programs when the throttling node turns the second one away once', async () => {
    let tokenCalls = 0;
    const { client } = endpoints({
      ...PRODUCTION_FROM_AN_EXTENSION,
      [VIBE_STATION]: (body) => {
        if (body.method !== 'getTokenAccountsByOwner') return rpcResult(body.id, { context: { slot: 1 }, value: 2_500_000_000 });
        tokenCalls += 1;

        return tokenCalls === 2 ? THROTTLED(body) : rpcResult(body.id, { context: { slot: 1 }, value: [] });
      },
    });

    const balances = await createSolanaRpcBalanceClient(client).getBalances(WALLET);

    expect(balances.tokensUnavailable).toBeUndefined();
    expect(tokenCalls).toBe(3);
  });

  it('keeps other requests on the node that served them after the token accounts came from another node', async () => {
    const { client, posts } = endpoints(PRODUCTION_FROM_AN_EXTENSION);

    await createSolanaRpcBalanceClient(client).getBalances(WALLET);
    expect(posts.filter(({ method }) => method === 'getTokenAccountsByOwner').at(-1)?.url).toBe(VIBE_STATION);
    posts.length = 0;

    await client.getBalance(WALLET);
    expect(posts.map(({ url }) => url)).toEqual([PUBLICNODE]);
  });

  it('asks a node that refused token accounts last on the next refresh, but still asks it', async () => {
    const tokenPosts = (posts: Array<{ method: string; url: string }>) =>
      posts.filter(({ method }) => method === 'getTokenAccountsByOwner').map(({ url }) => url);
    const first = endpoints(PRODUCTION_FROM_AN_EXTENSION);

    await createSolanaRpcBalanceClient(first.client).getBalances(WALLET);
    expect(tokenPosts(first.posts)).toEqual([MAINNET_BETA, PUBLICNODE, VIBE_STATION, VIBE_STATION]);

    // The next refresh builds a new client and goes straight to the node that serves token accounts.
    const next = endpoints(PRODUCTION_FROM_AN_EXTENSION);

    await createSolanaRpcBalanceClient(next.client).getBalances(WALLET);
    expect(tokenPosts(next.posts)).toEqual([VIBE_STATION, VIBE_STATION]);

    // A node asked last is still asked when nothing ahead of it serves.
    const throttled = endpoints(NO_NODE_SERVES_TOKEN_ACCOUNTS);

    await expect(throttled.client.getTokenAccountsByOwner(WALLET, SPL_TOKEN_PROGRAM)).rejects.toThrow();
    expect(tokenPosts(throttled.posts).slice(0, 4)).toEqual([VIBE_STATION, DRPC, MAINNET_BETA, PUBLICNODE]);

    // After a while every node is asked in the usual order again.
    vi.setSystemTime(Date.now() + 11 * 60_000);
    const later = endpoints(PRODUCTION_FROM_AN_EXTENSION);

    await later.client.getTokenAccountsByOwner(WALLET, SPL_TOKEN_PROGRAM);
    expect(tokenPosts(later.posts)).toEqual([MAINNET_BETA, PUBLICNODE, VIBE_STATION]);
  });

  it('asks a node that answered 401 last too, for ten minutes, but never one that only throttled', async () => {
    let throttledOnce = false;
    const answers: Record<string, Answer> = {
      ...PRODUCTION_FROM_AN_EXTENSION,
      [MAINNET_BETA]: () => new Response('Unauthorized', { status: 401 }),
      [VIBE_STATION]: (body) => {
        if (body.method === 'getTokenAccountsByOwner' && !throttledOnce) {
          throttledOnce = true;

          return THROTTLED(body);
        }

        return PRODUCTION_FROM_AN_EXTENSION[VIBE_STATION](body);
      },
    };
    const first = endpoints(answers);

    await expect(first.client.getTokenAccountsByOwner(WALLET, SPL_TOKEN_PROGRAM)).resolves.toEqual([]);
    expect(first.posts.map(({ url }) => url)).toEqual([MAINNET_BETA, PUBLICNODE, VIBE_STATION, DRPC, MAINNET_BETA, PUBLICNODE, VIBE_STATION]);

    // The 401 is remembered like the 403; the throttling node keeps its place ahead of both.
    vi.setSystemTime(Date.now() + 9 * 60_000);
    const next = endpoints(answers);

    await next.client.getTokenAccountsByOwner(WALLET, SPL_TOKEN_PROGRAM);
    expect(next.posts.map(({ url }) => url)).toEqual([VIBE_STATION]);
  });

  it('asks a node whose cluster check refused the extension last too', async () => {
    const withGenesis =
      (answer: Answer): Answer =>
      (body) =>
        body.method === 'getGenesisHash' ? rpcResult(body.id, SOLANA_GENESIS_HASHES.mainnet) : answer(body);
    // The public mainnet node refuses the genesis lookup as it refuses every other request from an extension.
    const answers: Record<string, Answer> = {
      ...PRODUCTION_FROM_AN_EXTENSION,
      [PUBLICNODE]: withGenesis(PRODUCTION_FROM_AN_EXTENSION[PUBLICNODE]),
      [VIBE_STATION]: withGenesis(PRODUCTION_FROM_AN_EXTENSION[VIBE_STATION]),
    };
    const calls = (posts: Array<{ method: string; url: string }>) => posts.map(({ method, url }) => `${url} ${method}`);
    const first = endpoints(answers, { clusterBound: true });

    await expect(first.client.getTokenAccountsByOwner(WALLET, SPL_TOKEN_PROGRAM)).resolves.toEqual([]);
    expect(calls(first.posts)).toEqual([
      `${MAINNET_BETA} getGenesisHash`,
      `${PUBLICNODE} getGenesisHash`,
      `${PUBLICNODE} getTokenAccountsByOwner`,
      `${VIBE_STATION} getGenesisHash`,
      `${VIBE_STATION} getTokenAccountsByOwner`,
    ]);

    // The next refresh goes straight to the node that served, whose cluster is already proven.
    const next = endpoints(answers, { clusterBound: true });

    await next.client.getTokenAccountsByOwner(WALLET, SPL_TOKEN_PROGRAM);
    expect(calls(next.posts)).toEqual([`${VIBE_STATION} getTokenAccountsByOwner`]);
  });
});

describe('Solana token rows when the token accounts cannot be read', () => {
  const networks = createUniversalWalletRegistryNetworks().map((network) => ({ ...network, active: !network.disabled }));
  const networkMap = Object.fromEntries(networks.map((network) => [network.name, network])) as Record<string, NetworkJson>;
  const ADDRESS = 'wallet-address';
  const usdc: SolanaTokenBalance = {
    accountAddress: '7YttLkHDoNj9wyDur5pM1ejNaAvT9X4eqaYcHQqtj2G5',
    amount: '12500000',
    decimals: 6,
    delegatedAmount: null,
    isNative: false,
    mint: USDC_MINT,
    owner: WALLET,
    program: 'spl-token',
    programId: SPL_TOKEN_PROGRAM,
    rentExemptReserve: null,
    state: 'initialized',
    type: 'token',
    uiAmountString: '12.5',
  };
  const response = (sol: string, tokens: SolanaTokenBalance[], tokensUnavailable?: boolean): SolanaWalletBalancesResponse => ({
    native: { decimals: 9, lamports: '0', mint: 'SOL', type: 'native', uiAmountString: sol },
    syncedAt: 1,
    tokens,
    total: tokens.length + 1,
    wallet: WALLET,
    ...(tokensUnavailable ? { tokensUnavailable } : {}),
  });

  beforeEach(() => {
    storageMock.get.mockReset().mockResolvedValue({ assetBalances: {}, networkScanStates: {} });
    storageMock.set.mockReset().mockResolvedValue(undefined);
  });

  function startBackground(answers: SolanaWalletBalancesResponse[]) {
    const state = {
      networkService: { activeNetworkByEcosystem: { solana: [networkMap.Solana] }, networkMap, networkValues: networks },
      timeoutService: { lazyNext: (_key: string, callback: () => void) => callback() },
    } as unknown as State;
    const balanceService = new BalanceService(state);
    Object.assign(state, { balanceService });
    balanceService.balanceMap[ADDRESS] = getMockAssets(networkMap, WalletEcosystem.Solana);
    const getBalances = vi.fn(async () => answers.shift()!);
    // A left-out token's accounts are read again before it is zeroed; here they are closed.
    const getTokenAccounts = vi.fn(async (addresses: string[]) => addresses.map(() => null));
    const solana = new SolanaBalanceService(state, { getBalances, getTokenAccounts });
    const fetch = () => solana.fetchBalance({ address: ADDRESS, solanaAddress: WALLET, networks: ['solana'] });
    const balanceOf = (id: string) =>
      balanceService.balanceMap[ADDRESS].flatMap(({ balances }) => balances).find((balance) => balance.id === id && balance.name === 'Solana');

    return { fetch, balanceOf };
  }

  it('keeps the token amount last read, marked as not updated, while SOL updates', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { fetch, balanceOf } = startBackground([response('2.5', [usdc]), response('3', [], true)]);

    await fetch();
    expect(balanceOf(USDC_MINT)).toMatchObject({ state: APIItemState.READY, total: '12.5' });

    const answered = await fetch();

    expect(balanceOf('SOL')).toMatchObject({ state: APIItemState.READY, total: '3', scanCoverage: 'limited' });
    // Not zeroed by the unread list: the last amount stays, flagged so the row says it is not current.
    expect(balanceOf(USDC_MINT)).toMatchObject({ state: APIItemState.ERROR, total: '12.5' });
    expect(answered).toEqual(
      expect.arrayContaining([
        { assetId: 'SOL', balance: '3', network: 'Solana' },
        { assetId: USDC_MINT, balance: '12.5', network: 'Solana' },
      ])
    );
    warn.mockRestore();
  });

  it('still zeroes a token that a complete read no longer lists and whose account is closed', async () => {
    const { fetch, balanceOf } = startBackground([response('2.5', [usdc]), response('2.5', [])]);

    await fetch();
    await fetch();

    expect(balanceOf('SOL')).toMatchObject({ state: APIItemState.READY, scanCoverage: 'complete' });
    expect(balanceOf(USDC_MINT)).toMatchObject({ state: APIItemState.READY, total: '0' });
  });
});
