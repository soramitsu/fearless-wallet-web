import { base58Decode, base58Encode } from '@polkadot/util-crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import SolanaBalanceService from '@extension-base/services/balance-service/SolanaBalanceService';
import { createSolanaRpcBalanceClient } from '@extension-base/services/balance-service/solanaRpcBalances';
import {
  createClusterBoundSolanaRpcClient,
  createSolanaPortfolioRpc,
  SOLANA_GENESIS_HASHES,
} from '@extension-base/services/solana-rpc-service';
import type State from '@extension-base/background/handlers/State';
import { UNIVERSAL_WALLET_SOLANA_RPC_FAILOVER_ENDPOINTS as defaults } from '@/consts/solanaRpc';

vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: vi.fn(), set: vi.fn() } }));

const pocket = 'https://solana.api.pocket.network';
const molt = 'https://moltnode.ag/solana';
const holdings = 'https://api.jup.ag/ultra/v1/holdings/';
const si = 'https://si.soramitsu.io/api/discovery';
const programs = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const key = (n: number) => base58Encode(new Uint8Array(32).fill(n));
const owner = key(17);
const keys = [key(31), key(32)];
const slot = 390_000_123;
const failover = { rounds: 1, sleep: async () => undefined };
const directFaults = [
  'wrong address', 'wrong authority', 'wrong program id', 'unparsed', 'missing amount', 'duplicate account',
  'mint collision', 'decimal collision', 'malformed quantity', 'overflow', 'out of range', 'account reused',
  'duplicate field', 'ambiguous reply', 'too deep', 'oversized body', 'missing slot',
] as const;
type Fault = typeof directFaults[number] | 'connection dropped' | 'only first program' | 'valid direct' | 'backup repeated field' | 'wrong owner' | 'wrong program' | 'stale empty' | 'partial' | 'byte range' | 'throttled' |
  'missing index' | 'slice unsupported' | 'mismatched reread' | 'empty' | 'primary outage' | 'healthy' | 'wrong cluster';

// Advance beyond cluster verification and endpoint-refusal caches between independent networks.
let now = Date.UTC(2026, 11, 1);
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(now += 3_600_000);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture(fault?: Fault, network: 'devnet' | 'mainnet' = 'mainnet', rpcUrls: readonly string[] = defaults[network]) {
  const calls: Array<{ url: string; method: string; params: unknown[] }> = [];
  const fetchFn = async (input: string | URL, init: RequestInit) => {
    const url = String(input);
    if (url === si) {
      calls.push({ url, method: String(init.method), params: [] });
      return new Response(null, { status: 404 });
    }
    // The other two token list suppliers are down here. Their own tests are below.
    if (url === molt || url.startsWith(holdings)) {
      calls.push({ url, method: url === molt ? 'POST' : String(init.method), params: [] });
      return new Response(null, { status: 503 });
    }
    const { method, id, params } = JSON.parse(String(init.body));
    calls.push({ url, method, params });
    const result = (data: unknown, options?: ResponseInit) => Response.json({ id, jsonrpc: '2.0', result: data }, options);
    if (fault === 'primary outage' && url !== pocket) return new Response(null, { status: 503 });
    if (method === 'getGenesisHash') {
      return result(SOLANA_GENESIS_HASHES[url === pocket && fault === 'wrong cluster' ? 'devnet' : network]);
    }
    if (method === 'getBalance') return result({ context: { slot }, value: 500_000_000 });
    if (method === 'getSlot') return result(slot);
    if (method === 'getMultipleAccounts') {
      return result({ context: { slot: slot + 5 }, value: params[0].map((address: string) => {
        const index = keys.indexOf(address);
        return {
          owner: programs[index], executable: false, space: 165, lamports: 2_039_280,
          data: { parsed: { type: 'account', info: {
            owner: fault === 'mismatched reread' && index === 1 ? key(18) : owner,
            state: 'initialized', mint: key(51 + index), tokenAmount: { amount: String(index + 2), decimals: 6 },
          } } },
        };
      }) });
    }
    if (method !== 'getTokenAccountsByOwner') throw new Error('unexpected portfolio method');
    if (fault === 'connection dropped' && url !== pocket) throw new TypeError('network request failed');
    if (fault === 'only first program' && url !== pocket && params[1].programId === programs[0]) {
      return result({ context: { slot }, value: [] });
    }
    if ((fault === 'backup repeated field' && url === pocket) || fault === 'duplicate field') {
      return new Response(`{"id":${id},"jsonrpc":"2.0","result":{"context":{"slot":${slot}},"value":[{}],"v\\u0061lue":[]}}`);
    }
    if (fault === 'ambiguous reply') {
      return Response.json({ id, jsonrpc: '2.0', error: { code: -32010 }, result: { value: [] } });
    }
    if (fault === 'missing slot') return result({ value: [] });
    if (fault === 'too deep') return result({ context: { slot }, value: [], nested: JSON.parse('['.repeat(70) + ']'.repeat(70)) });
    if (fault === 'oversized body') return result({ context: { slot }, value: [] }, { headers: { 'content-length': '50000000' } });
    if (fault === 'valid direct' || directFaults.some(item => item === fault)) {
      const program = params[1].programId;
      const first = program === programs[0];
      const row = {
        pubkey: fault === 'wrong address' ? 'z'.repeat(44) : keys[first || fault === 'account reused' ? 0 : 1],
        account: {
          executable: false, lamports: 2_039_280, owner: fault === 'wrong program id' ? programs[1] : program,
          data: fault === 'unparsed' ? ['AAAA', 'base64'] : { parsed: { type: 'account', info: {
            owner: fault === 'wrong authority' ? key(18) : owner, state: first ? 'initialized' : 'frozen',
            mint: key(first || fault === 'mint collision' ? 51 : 52),
            tokenAmount: { amount: fault === 'missing amount' ? undefined : fault === 'malformed quantity' ? '01' :
              fault === 'overflow' ? '18446744073709551616' : first ? '2' : '3', decimals: fault === 'out of range' ? 256 : 6 },
          } } },
        },
      };
      const value = [row];
      if (fault === 'duplicate account') value.push(row);
      if (fault === 'decimal collision' && row.account.data && 'parsed' in row.account.data) {
        const copy = structuredClone(row);
        if ('parsed' in copy.account.data) copy.account.data.parsed.info.tokenAmount.decimals = 5;
        value.push({ ...copy, pubkey: key(65) });
      }
      return result({ context: { slot }, value });
    }
    if (fault === 'healthy') return result({ context: { slot }, value: [] });
    if (url !== pocket) return new Response(null, { status: 403 });
    const index = programs.indexOf(params[1].programId);
    const sibling = index === 1;
    if (sibling && fault === 'throttled') return new Response(null, { status: 429 });
    if (sibling && fault === 'slice unsupported' && calls.filter(c => c.url === pocket &&
        c.method === 'getTokenAccountsByOwner').length === 2) {
      return Response.json({ id, jsonrpc: '2.0', error: { code: -32602, message: 'Unsupported by supplier' } });
    }
    if (sibling && fault === 'missing index') {
      return Response.json({ id, jsonrpc: '2.0', error: { code: -32010, message: 'index disabled' } });
    }
    const stale = sibling && fault === 'stale empty';
    const row = {
      pubkey: keys[index],
      account: {
        executable: false, space: 165, owner: sibling && fault === 'wrong program' ? programs[0] : programs[index],
        data: [btoa(String.fromCharCode(...new Uint8Array(32).fill(sibling && fault === 'wrong owner' ? 18 : 17))), 'base64'],
      },
    };
    const headers = new Headers();
    if (sibling && fault === 'byte range') headers.set('content-range', 'bytes 0-20/50');
    return result({ context: { slot: stale ? slot - 1 : slot + index }, value: stale || fault === 'empty' ? [] : [row] },
      { status: sibling && fault === 'partial' ? 206 : 200, headers });
  };
  const rpc = createSolanaPortfolioRpc({ network, rpcUrls, fetchFn, failover });
  const balances = () => createSolanaRpcBalanceClient(rpc).getBalances(owner);
  return { calls, rpc, balances, fetchFn };
}

it('uses a single owner slice per program after direct refusals and a missing SI route, then rereads both keys', async () => {
  const { calls, balances, rpc } = fixture();
  const response = await balances();
  expect(response.tokens.map(t => t.amount)).toEqual(['2', '3']);
  expect(response.tokensUnavailable).toBeUndefined();
  expect(calls.filter(c => c.url === si).map(c => c.method)).toEqual(['GET']);
  const backup = calls.filter(c => c.url === pocket);
  expect(backup.map(c => c.method)).toEqual(['getGenesisHash', 'getTokenAccountsByOwner', 'getTokenAccountsByOwner']);
  expect(backup.slice(1).map(c => c.params)).toEqual(programs.map(programId => [
    owner, { programId }, { commitment: 'confirmed', minContextSlot: slot, encoding: 'base64', dataSlice: { offset: 32, length: 32 } },
  ]));
  expect(calls.filter(c => c.method === 'getMultipleAccounts')).toEqual([{
    url: defaults.mainnet[0], method: 'getMultipleAccounts',
    params: [keys, { commitment: 'confirmed', encoding: 'jsonParsed', minContextSlot: slot + 1 }],
  }]);
  expect(Object.keys(rpc).sort()).toEqual(['getBalance', 'getMultipleAccounts', 'getTokenAccountsByOwner']);
  expect(createClusterBoundSolanaRpcClient({ network: 'mainnet' }).rpcUrls).not.toContain(pocket);
});

it('reads SOL and token balances on a complete primary outage without adding Pocket to the transaction pool', async () => {
  const { balances, calls } = fixture('primary outage');
  const result = await balances();
  expect(result.native.lamports).toBe('500000000');
  expect(result.tokens).toHaveLength(2);
  const methods = calls.filter(c => c.url === pocket).map(c => c.method);
  expect(methods[0]).toBe('getGenesisHash');
  expect(methods).toContain('getBalance');
  expect(methods).toContain('getMultipleAccounts');
  expect(methods).not.toContain('simulateTransaction');
  expect(methods).not.toContain('sendTransaction');
});

it.each(['wrong owner', 'wrong program', 'stale empty', 'partial', 'byte range', 'throttled',
  'missing index', 'mismatched reread'] as const)('retains SOL without publishing a partial balance on %s', async fault => {
  const { calls, balances } = fixture(fault);
  expect(await balances()).toMatchObject({ native: { lamports: '500000000' }, tokens: [], tokensUnavailable: true });
  const lists = calls.filter(c => c.url === pocket && c.method === 'getTokenAccountsByOwner');
  expect(lists).toHaveLength(fault === 'missing index' ? 5 : 2);
  if (fault !== 'mismatched reread') expect(calls.some(c => c.method === 'getMultipleAccounts')).toBe(false);
});

it('retries only the supplier that rejects the fixed owner slice and verifies both results', async () => {
  const { calls, balances } = fixture('slice unsupported');
  expect((await balances()).tokens).toHaveLength(2);
  const attempts = calls.filter(c => c.url === pocket && c.method === 'getTokenAccountsByOwner');
  expect(attempts).toHaveLength(3);
  expect(attempts[2].params).toEqual(attempts[1].params);
});

it('accepts two current, verified empty programs without rereading nonexistent keys', async () => {
  const { calls, balances } = fixture('empty');
  const result = await balances();
  expect(result.tokens).toEqual([]);
  expect(result.tokensUnavailable).toBeUndefined();
  expect(calls.some(c => c.method === 'getMultipleAccounts')).toBe(false);
});

it('never releases the owner to a misrouted backup', async () => {
  const { calls, balances } = fixture('wrong cluster');
  expect((await balances()).tokensUnavailable).toBe(true);
  const backup = calls.filter(c => c.url === pocket);
  expect(backup.length).toBeGreaterThan(0);
  expect(backup.every(c => c.method === 'getGenesisHash' && c.params.length === 0)).toBe(true);
});

it('avoids extra public requests when the selected provider serves both programs', async () => {
  const { calls, balances } = fixture('healthy');
  expect((await balances()).tokensUnavailable).toBeUndefined();
  expect(calls.every(c => c.url === defaults.mainnet[0])).toBe(true);
});

it.each(['devnet', 'mainnet'] as const)('keeps a restricted %s pool isolated', async network => {
  const urls = network === 'devnet' ? defaults.devnet : ['https://custom.invalid'];
  const { calls, balances } = fixture(undefined, network, urls);
  expect((await balances()).tokensUnavailable).toBe(true);
  expect(calls.every(c => c.url === urls[0])).toBe(true);
});

it('stops the funds probe after a verified positive SOL balance', async () => {
  const { calls, fetchFn } = fixture();
  vi.stubGlobal('fetch', fetchFn);
  const network = { name: 'Solana', chainId: 'solana:mainnet', ecosystem: 'solana' };
  const state = { networkService: { activeNetworkByEcosystem: { solana: [network] }, networkMap: {} } } as unknown as State;
  expect(await new SolanaBalanceService(state).probeAddressFunds(owner)).toBe('funded');
  expect(calls.map(c => c.method)).toEqual(['getGenesisHash', 'getBalance']);
});


it.each(['connection dropped', 'only first program'] as const)('uses both groups from one validated fallback after %s', async fault => {
  const { balances, calls } = fixture(fault);
  const result = await balances();
  expect(result.tokens.map(token => token.amount)).toEqual(['2', '3']);
  expect(result.tokensUnavailable).toBeUndefined();
  expect(calls.filter(c => c.url === pocket && c.method === 'getTokenAccountsByOwner')).toHaveLength(2);
});

it.each([...directFaults, 'backup repeated field'] as const)('preserves SOL and rejects the entire scan on %s', async fault => {
  const { balances, calls } = fixture(fault);
  expect(await balances()).toMatchObject({ native: { lamports: '500000000' }, tokens: [], tokensUnavailable: true });
  if (fault !== 'backup repeated field') expect(calls.every(c => c.url === defaults.mainnet[0])).toBe(true);
});

it('keeps valid direct accounts, including frozen Token-2022 balances, local to the first provider', async () => {
  const { balances, calls } = fixture('valid direct');
  expect((await balances()).tokens.map(t => [t.amount, t.state])).toEqual([['2', 'initialized'], ['3', 'frozen']]);
  expect(calls.every(c => c.url === defaults.mainnet[0])).toBe(true);
});

it('cancels a stalled RPC response body and never treats its prefix as a successful read', async () => {
  vi.useFakeTimers();
  try {
    const cancel = vi.fn();
    const rpc = createSolanaPortfolioRpc({
      network: 'mainnet', rpcUrls: ['https://custom.invalid'], requestTimeoutMs: 100, failover,
      fetchFn: async (_, init) => {
        const { id, method } = JSON.parse(String(init.body));
        if (method === 'getGenesisHash') return Response.json({ jsonrpc: '2.0', id, result: SOLANA_GENESIS_HASHES.mainnet });
        const prefix = JSON.stringify({ jsonrpc: '2.0', id, result: { value: 0 } });
        return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(prefix)); }, cancel }));
      },
    });
    const stalled = expect(rpc.getBalance(owner)).rejects.toThrow('solana_rpc_timeout');
    await vi.advanceTimersByTimeAsync(101);
    await stalled;
    expect(cancel).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});


type SupplierFault = 'refused' | 'forbidden' | 'throttled' | 'timeout' | 'no index' | 'wrong cluster' | 'foreign owner' | 'unreadable';

/** Both default nodes refuse the owner listing. Each supplier answers, or fails in the given way. */
function suppliers(options: {
  molt?: SupplierFault; pocket?: SupplierFault; jupiter?: SupplierFault | 'empty' | 'foreign account' | 'unknown program';
  accounts?: (address: string) => 'closed' | 'foreign' | undefined; nodes?: 'down'; owner?: string;
} = {}) {
  const wallet = options.owner ?? owner;
  const calls: Array<{ url: string; method: string; params: unknown[] }> = [];
  const fail = async (fault: SupplierFault | undefined, id: number, init: RequestInit): Promise<Response | undefined> => {
    if (fault === 'refused') throw new TypeError('connection refused');
    if (fault === 'forbidden') return new Response(null, { status: 403 });
    if (fault === 'throttled') return new Response(null, { status: 429, headers: { 'retry-after': '60' } });
    if (fault === 'timeout') return new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    });
    if (fault === 'no index') return Response.json({ id, jsonrpc: '2.0', error: { code: -32010, message: 'index disabled' } });
    if (fault === 'unreadable') return new Response('<html>');
    return undefined;
  };
  const fetchFn = async (input: string | URL, init: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url === si) return new Response(null, { status: 404 });
    if (url.startsWith(holdings)) {
      calls.push({ url, method: String(init.method), params: [] });
      expect(url).toBe(holdings + wallet);
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store' });
      const failed = await fail(options.jupiter as SupplierFault, 0, init);
      if (failed) return failed;
      const row = (index: number, program = programs[index]) => ({ account: keys[index], amount: '999', decimals: 6, programId: program });
      const tokens = options.jupiter === 'empty' ? {} : {
        [key(51)]: [row(0)],
        [key(52)]: [options.jupiter === 'unknown program' ? row(1, key(99)) :
          options.jupiter === 'foreign account' ? { ...row(1), account: key(70) } : row(1)],
      };
      return Response.json({ amount: '0', uiAmount: 0, uiAmountString: '0', tokens });
    }
    const { method, id, params } = JSON.parse(String(init.body));
    calls.push({ url, method, params });
    const result = (data: unknown) => Response.json({ id, jsonrpc: '2.0', result: data });
    const supplier = url === molt ? options.molt : url === pocket ? options.pocket : undefined;
    if (method === 'getGenesisHash') return result(SOLANA_GENESIS_HASHES[supplier === 'wrong cluster' ? 'devnet' : 'mainnet']);
    if (options.nodes === 'down') return new Response(null, { status: 503 });
    if (method === 'getBalance') return result({ context: { slot }, value: 500_000_000 });
    if (method === 'getSlot') return result(slot);
    if (method === 'getMultipleAccounts') {
      return result({ context: { slot: slot + 5 }, value: params[0].map((address: string) => {
        const index = keys.indexOf(address);
        const state = options.accounts?.(address);
        if (state === 'closed') return null;
        return {
          owner: programs[Math.max(index, 0)], executable: false, space: 165, lamports: 2_039_280,
          data: { parsed: { type: 'account', info: {
            owner: index < 0 || state === 'foreign' ? key(18) : wallet, state: 'initialized', mint: key(51 + Math.max(index, 0)),
            tokenAmount: { amount: String(index + 2), decimals: 6 },
          } } },
        };
      }) });
    }
    if (method !== 'getTokenAccountsByOwner') throw new Error(`unexpected ${method}`);
    if (url !== molt && url !== pocket) return new Response(null, { status: 403 });
    const failed = await fail(supplier, id, init);
    if (failed) return failed;
    const index = programs.indexOf(params[1].programId);
    const holder = supplier === 'foreign owner' ? 18 : undefined;
    const data = holder ? btoa(String.fromCharCode(...new Uint8Array(32).fill(holder))) : btoa(String.fromCharCode(...base58Decode(wallet)));
    return result({ context: { slot: slot + index }, value: [
      { pubkey: keys[index], account: { executable: false, space: 165, owner: programs[index], data: [data, 'base64'] } },
    ] });
  };
  const rpc = createSolanaPortfolioRpc({ network: 'mainnet', rpcUrls: defaults.mainnet, fetchFn, failover, requestTimeoutMs: 50 });
  const lists = (url: string) => calls.filter(c => c.url.startsWith(url) && c.method !== 'getGenesisHash');
  return { calls, lists, balances: () => createSolanaRpcBalanceClient(rpc).getBalances(wallet) };
}
const amounts = async (read: Promise<{ tokens: { amount: string }[]; tokensUnavailable?: true | boolean }>) => {
  const { tokens, tokensUnavailable } = await read;
  return tokensUnavailable ? 'unavailable' : tokens.map(({ amount }) => amount);
};

it('lists both token programs through the first supplier and reads the amounts from the wallet\'s own node', async () => {
  const { lists, balances, calls } = suppliers();
  expect(await amounts(balances())).toEqual(['2', '3']);
  expect(lists(molt).map(c => c.method)).toEqual(['getTokenAccountsByOwner', 'getTokenAccountsByOwner']);
  expect(lists(pocket)).toEqual([]);
  expect(lists(holdings)).toEqual([]);
  expect(calls.filter(c => c.method === 'getMultipleAccounts').map(c => c.url)).toEqual([defaults.mainnet[0]]);
});

it.each(['refused', 'forbidden', 'throttled', 'timeout', 'no index', 'wrong cluster', 'unreadable'] as const)(
  'moves to the next supplier when the first is %s', async fault => {
    const { lists, balances } = suppliers({ molt: fault });
    expect(await amounts(balances())).toEqual(['2', '3']);
    expect(lists(pocket).length).toBeGreaterThan(0);
    expect(lists(holdings)).toEqual([]);
    if (fault === 'wrong cluster') expect(lists(molt)).toEqual([]);
  });

it.each(['refused', 'forbidden', 'throttled', 'timeout', 'no index'] as const)(
  'uses the holdings service for addresses only when both nodes are %s', async fault => {
    const { lists, balances } = suppliers({ molt: fault, pocket: fault });
    // The service claims 999 of each. The amounts shown come from the node.
    expect(await amounts(balances())).toEqual(['2', '3']);
    expect(lists(holdings)).toHaveLength(1);
  });

it.each(['refused', 'forbidden', 'throttled', 'timeout', 'unreadable', 'empty', 'foreign account', 'unknown program'] as const)(
  'reports the tokens as unread, never as none, when the last supplier is %s', async fault => {
    const { balances } = suppliers({ molt: 'refused', pocket: 'no index', jupiter: fault });
    expect(await balances()).toMatchObject({ native: { lamports: '500000000' }, tokens: [], tokensUnavailable: true });
  });

it('does not ask another supplier after one lists accounts of another wallet', async () => {
  const { lists, balances } = suppliers({ molt: 'foreign owner' });
  expect(await amounts(balances())).toBe('unavailable');
  expect(lists(pocket)).toEqual([]);
  expect(lists(holdings)).toEqual([]);
});

it('reads only the accounts again for two minutes, then lists again', async () => {
  const { lists, balances, calls } = suppliers({ owner: key(21) });
  await balances();
  const listed = lists(molt).length;
  calls.length = 0;
  vi.mocked(Date.now).mockReturnValue(now + 119_000);
  expect(await amounts(balances())).toEqual(['2', '3']);
  expect(calls.map(c => c.method).sort()).toEqual(['getBalance', 'getMultipleAccounts', 'getSlot']);
  vi.mocked(Date.now).mockReturnValue(now + 121_000);
  expect(await amounts(balances())).toEqual(['2', '3']);
  expect(lists(molt)).toHaveLength(listed);
});

it('lists again at once when a remembered account was closed, and never reports it as empty', async () => {
  let closed = false;
  const { lists, balances, calls } = suppliers({ owner: key(22), accounts: address => closed && address === keys[1] ? 'closed' : undefined });
  await balances();
  calls.length = 0;
  closed = true;
  // This supplier still names the closed account, so the scan stays unread instead of losing a token.
  expect(await amounts(balances())).toBe('unavailable');
  expect(lists(molt)).toHaveLength(2);
});

it('keeps the remembered list while the nodes are down', async () => {
  const options: Parameters<typeof suppliers>[0] = { owner: key(23) };
  const { lists, balances, calls } = suppliers(options);
  await balances();
  calls.length = 0;
  options.nodes = 'down';
  await expect(balances()).rejects.toThrow();
  expect(lists(holdings)).toEqual([]);
  options.nodes = undefined;
  calls.length = 0;
  expect(await amounts(balances())).toEqual(['2', '3']);
  expect(lists(molt)).toEqual([]);
});
