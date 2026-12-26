import { base58Encode } from '@polkadot/util-crypto';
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
