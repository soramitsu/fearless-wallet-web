import { base58Encode } from '@polkadot/util-crypto';
import { createSolanaRpcBalanceClient } from '@extension-base/services/balance-service/solanaRpcBalances';
import {
  createClusterBoundSolanaRpcClient,
  SOLANA_GENESIS_HASHES,
  SolanaRpcClient,
} from '@extension-base/services/solana-rpc-service';
import { expect, it, vi } from 'vitest';

const provider = 'https://solana-rpc.publicnode.com';
const endpoint = 'https://si.soramitsu.io/api/discovery';
const owner = '4kg8oh3jdNtn7j2wcS7TrUua31AgbLzDVkBZgTAe44aF';
const programs = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const key = (id: number) => base58Encode(new Uint8Array(32).fill(id));
const mint = key(111);
const sets = [Array.from({ length: 36 }, (_, i) => key(i + 1)), Array.from({ length: 5 }, (_, i) => key(i + 37))];
const groups = () => sets.map((keys, i) => ({ programId: programs[i], slot: 1001 + i, keys: [...keys] }));
const identity = { version: 1, service: 'fearless-solana-discovery', readOnly: true, chainId: 'solana:mainnet', slot: 1000, genesis: SOLANA_GENESIS_HASHES.mainnet };
const fixture = () => ({ ...identity, owner, groups: groups() });

function row(k: string) {
  const spl = sets[0].includes(k);
  const amount = sets[0].slice(0, 6).includes(k) ? '0' : '18446744073709551615';
  const info = { owner, mint: spl ? mint : key(112), state: 'initialized', tokenAmount: { amount, decimals: 6 } };
  return {
    executable: false, lamports: 1, owner: programs[spl ? 0 : 1], space: 165,
    data: { parsed: { type: 'account', info } },
  };
}

const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
function setup(options: {
  mutate?: (value: ReturnType<typeof fixture>) => void;
  changeRow?: (entry: ReturnType<typeof row>) => void;
  health?: Record<string, unknown>;
  post?: () => Response;
  stale?: boolean;
  direct?: boolean;
  short?: boolean;
  devnet?: boolean;
  customOnly?: boolean;
  unbound?: boolean;
  code?: number;
  blocked?: boolean;
  partial?: boolean;
  partialDirect?: boolean;
  stall?: (signal: AbortSignal) => Promise<Response>;
} = {}) {
  const calls: string[] = [];
  const owners: string[] = [];
  const batches: number[] = [];
  const minimumSlots: number[] = [];
  const url = options.customOnly ? 'https://custom.invalid' : provider;
  const fetchFn = vi.fn(async (input: string | URL, init: RequestInit) => {
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
    if (input === endpoint) {
      calls.push(init.method);
      expect(init.referrerPolicy).toBe('no-referrer');
      expect(init.cache).toBe('no-store');
      if (init.method === 'GET') {
        expect(init.body).toBeUndefined();
        if (options.partial) return new Response(JSON.stringify(identity), {
          headers: { 'content-type': 'application/json', 'content-range': 'bytes 0-200/500' },
        });
        if (options.blocked) return new Response('', { status: 404 });
        return json(options.health ?? identity);
      }
      const payload = JSON.parse(String(init.body));
      owners.push(payload.owner);
      expect(payload).toEqual({ owner: payload.owner, minContextSlot: Math.max(1000, Number(options.health?.slot ?? 1000)) });
      const body = fixture();
      options.mutate?.(body);
      return options.post ? options.post() : json(body);
    }
    expect(input).toBe(url);
    const { method, id, params } = JSON.parse(String(init.body));
    calls.push(method);
    const rpc = (result: unknown) => json({ jsonrpc: '2.0', id, result });
    if (method === 'getGenesisHash') return rpc(options.devnet ? SOLANA_GENESIS_HASHES.devnet : identity.genesis);
    if (method === 'getSlot') return rpc(1000);
    if (method === 'getBalance') return rpc({ context: { slot: 1000 }, value: 42 });
    if (method === 'getTokenAccountsByOwner') {
      if (options.partialDirect) return new Response(JSON.stringify({ id, jsonrpc: '2.0', result: { value: [] } }), {
        status: 206, headers: { 'content-type': 'application/json' },
      });
      if (options.code) return json({ jsonrpc: '2.0', id, error: { code: options.code, message: 'RPC error' } });
      if (options.direct) return rpc({ context: { slot: 1000 }, value: [] });
      return new Response('', { status: 403 });
    }
    if (method === 'getMultipleAccounts') {
      const keys: string[] = params[0];
      const config = params[1];
      expect(config.commitment).toBe('confirmed');
      expect(config.encoding).toBe('jsonParsed');
      batches.push(keys.length);
      if (options.stall) return options.stall(init.signal);
      minimumSlots.push(config.minContextSlot);
      const value = keys.map(row);
      if (options.short) value.pop();
      options.changeRow?.(value[0]);
      return rpc({ context: { slot: options.stale ? config.minContextSlot - 1 : 1010 }, value });
    }
    throw new Error('unexpected method');
  });
  const config = { fetchFn, rpcUrls: [url], failover: { rounds: 1 } };
  const rpc = options.unbound ? new SolanaRpcClient(config)
    : createClusterBoundSolanaRpcClient({ ...config, network: options.devnet ? 'devnet' : 'mainnet' });
  return { rpc, calls, batches, minimumSlots, owners };
}

it('verifies all owner accounts in bounded reads and consumes both programs from one lookup', async () => {
  const { rpc, calls, batches, minimumSlots } = setup();
  const result = await createSolanaRpcBalanceClient(rpc).getBalances(owner);
  expect(result.tokensUnavailable).toBeUndefined();
  expect(result.native.lamports).toBe('42');
  expect(result.tokens).toHaveLength(35);
  expect(result.tokens[0].amount).toBe('18446744073709551615');
  expect(result.tokens.filter(t => t.programId === programs[1])).toHaveLength(5);
  expect(calls.filter(m => m === 'POST')).toHaveLength(1);
  expect(calls.indexOf('getSlot')).toBeLessThan(calls.indexOf('GET'));
  expect(calls.indexOf('GET')).toBeLessThan(calls.indexOf('POST'));
  expect(batches).toEqual([10, 10, 10, 10, 1]);
  expect(minimumSlots).toEqual([1001, 1001, 1001, 1002, 1002]);
  await rpc.getTokenAccountsByOwner(owner, programs[1]);
  expect(calls.filter(m => m === 'POST')).toHaveLength(2);
});

it('filters by the mint returned by RPC and does not send a mint to discovery', async () => {
  const { rpc } = setup();
  expect((await rpc.getTokenAccountsByOwner(owner, { mint })).map(a => a.pubkey)).toEqual(sets[0]);
});

it('keeps a completed empty inventory distinct from an unavailable service', async () => {
  const { rpc, batches } = setup({ mutate: body => body.groups.forEach(g => { g.keys = []; }) });
  const result = await createSolanaRpcBalanceClient(rpc).getBalances(owner);
  expect(result.tokensUnavailable).toBeUndefined();
  expect(result.tokens).toEqual([]);
  expect(batches).toEqual([]);
});

it('keeps a successful direct request on the RPC node', async () => {
  const { rpc, calls } = setup({ direct: true });
  expect(await rpc.getTokenAccountsByOwner(owner, programs[0])).toEqual([]);
  expect(calls).not.toContain('GET');
});

it.each([{ customOnly: true }, { unbound: true }, { devnet: true }])('does not expand trust for %j', async (config) => {
  const { rpc, calls } = setup(config);
  await expect(rpc.getTokenAccountsByOwner(owner, programs[0])).rejects.toThrow();
  expect(calls).not.toContain('GET');
  expect(calls).not.toContain('POST');
});

it('requires both a verified direct RPC and a verified service before an owner request', async () => {
  vi.resetModules();
  const { createClusterBoundSolanaRpcClient: freshClient } = await import('@extension-base/services/solana-rpc-service');
  const methods: string[] = [];
  const rpc = freshClient({ network: 'mainnet', rpcUrls: [provider], failover: { rounds: 1 },
    fetchFn: async (_url, init) => {
      const { id, method } = JSON.parse(String(init.body));
      methods.push(method);
      return json({ jsonrpc: '2.0', id, result: SOLANA_GENESIS_HASHES.devnet });
    } });
  await expect(rpc.getTokenAccountsByOwner(owner, programs[0])).rejects.toThrow();
  expect(methods.length).toBeGreaterThan(0);
  expect(methods.every(m => m === 'getGenesisHash')).toBe(true);
});

it.each([{ version: 2 }, { readOnly: false }, { chainId: 'solana:devnet' }, { service: 'other' }, { genesis: SOLANA_GENESIS_HASHES.devnet }, { slot: 50 }, { slot: 5000 }])(
  'does not disclose the owner to an ineligible service %j', async change => {
    const { rpc, calls } = setup({ health: { ...identity, ...change } });
    await expect(rpc.getTokenAccountsByOwner(owner, programs[0])).rejects.toThrow();
    expect(calls).toContain('GET');
    expect(calls).not.toContain('POST');
  }
);

const malformed: Record<string, Parameters<typeof setup>[0]> = {
  differentOwner: { mutate: d => { d.owner = key(100); } },
  duplicate: { mutate: d => { d.groups[1].keys[0] = d.groups[0].keys[0]; } },
  missing: { mutate: d => { d.groups.pop(); } },
  wrongProgram: { mutate: d => { d.groups[0].programId = programs[1]; } },
  staleSlot: { mutate: d => { d.groups[1].slot = 999; } },
  key: { mutate: d => { d.groups[0].keys[0] = 'z'.repeat(44); } },
  many: { mutate: d => { d.groups[0].keys = Array(501).fill(key(7)); } },
  duplicateJsonKey: { post: () => new Response('{"version":0,' + JSON.stringify(fixture()).slice(1), { headers: { 'content-type': 'application/json' } }) },
  oversize: { post: () => new Response(' '.repeat(33000), { headers: { 'content-type': 'application/json' } }) },
  unavailable: { post: () => new Response('', { status: 503 }) },
  staleRpc: { stale: true },
  behindIdentity: { health: { ...identity, slot: 1001 } },
  rangedService: { partial: true },
  rangedRpc: { partialDirect: true },
  staleBothEmpty: {
    health: { ...identity, slot: 936 },
    mutate: d => { d.slot = 936; d.groups.forEach(group => { group.keys = []; group.slot = 936; }); },
  },
  emptyGroupBehindLatestRead: {
    mutate: d => { d.groups[0].keys = []; d.groups[0].slot = 999; },
  },
  staleOneEmpty: {
    health: { ...identity, slot: 999 },
    mutate: d => { d.slot = 999; d.groups[1].keys = []; d.groups[1].slot = 999; },
  },
  tooFarAhead: { mutate: d => { d.slot = 1064; d.groups.forEach(group => { group.slot = 1065; }); } },
  missingRpcEntry: { short: true },
  programMismatch: { changeRow: r => { r.owner = programs[1]; } },
  notOwner: { changeRow: r => { r.data.parsed.info.owner = key(9); } },
  executable: { changeRow: r => { r.executable = true; } },
  amountOverflow: { changeRow: r => { r.data.parsed.info.tokenAmount.amount = '18446744073709551616'; } },
  decimals: { changeRow: r => { r.data.parsed.info.tokenAmount.decimals = -1; } },
};
it.each(Object.keys(malformed))('retains SOL and marks token data unavailable on %s', async (caseName) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const { rpc } = setup(malformed[caseName]);
    const result = await createSolanaRpcBalanceClient(rpc).getBalances(owner);
    expect(result.native.lamports).toBe('42');
    expect(result.tokensUnavailable).toBe(true);
    expect(result.tokens).toEqual([]);
  } finally { warn.mockRestore(); }
});

it('reads metadata for large portfolios in order within the public node limit', async () => {
  const { rpc, batches } = setup();
  const mints = sets.flat();
  const result = await createSolanaRpcBalanceClient(rpc).getTokenMetadataBatch(mints);
  expect(batches).toEqual([10, 10, 10, 10, 1]);
  expect(result.tokens.map(t => t.mint)).toEqual(mints);
});

it.each([-32010, -32601])('uses discovery when an owner index is disabled (%d)', async code => {
  const { rpc, calls } = setup({ code });
  expect(await rpc.getTokenAccountsByOwner(owner, programs[1])).toHaveLength(5);
  expect(calls.filter(m => m === 'POST')).toHaveLength(1);
});

it('does not mask method errors or send an address after an absent identity route', async () => {
  const failure = setup({ code: -32602 });
  await expect(failure.rpc.getTokenAccountsByOwner(owner, programs[0])).rejects.toThrow('solana_rpc_error');
  expect(failure.calls).not.toContain('GET');
  const absent = setup({ blocked: true });
  await expect(absent.rpc.getTokenAccountsByOwner(owner, { mint })).rejects.toThrow('solana_rpc_unavailable');
  expect(absent.calls).toContain('GET');
  expect(absent.calls).not.toContain('POST');
  const invalid = setup({ mutate: data => { data.owner = mint; } });
  await expect(invalid.rpc.getTokenAccountsByOwner(owner, { mint })).rejects.toThrow('invalid_solana_discovery');
});

it('never sends unsupported filters, commitments or invalid keys to discovery', async () => {
  const { rpc, calls } = setup();
  await expect(rpc.getTokenAccountsByOwner(owner, key(33))).rejects.toThrow();
  await expect(rpc.getTokenAccountsByOwner(owner, programs[0], 'finalized')).rejects.toThrow();
  await expect(rpc.getTokenAccountsByOwner(owner, { mint: 'z'.repeat(44) })).rejects.toThrow();
  expect(calls).not.toContain('GET');
});

it('does not reuse a previous inventory across requests or owners', async () => {
  const { rpc, calls, owners } = setup();
  await rpc.getTokenAccountsByOwner(owner, programs[0]);
  expect(await rpc.getTokenAccountsByOwner(owner, programs[1])).toHaveLength(5);
  await rpc.getTokenAccountsByOwner(owner, programs[0]);
  await expect(rpc.getTokenAccountsByOwner(key(88), programs[1])).rejects.toThrow('invalid_solana_discovery');
  expect(owners).toEqual([owner, owner, owner, key(88)]);
  expect(calls.filter(m => m === 'POST')).toHaveLength(4);
});

it('aborts independent reads at the overall deadline without starting the next batch', async () => {
  vi.useFakeTimers();
  try {
    let aborted = false;
    const { rpc, batches } = setup({ stall: signal => new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => { aborted = true; reject(new Error('cancelled')); }, { once: true });
    }) });
    const attempt = expect(rpc.getTokenAccountsByOwner(owner, programs[0])).rejects.toThrow('solana_rpc_unavailable');
    await vi.advanceTimersByTimeAsync(12_001);
    await attempt;
    expect(aborted).toBe(true);
    expect(batches).toEqual([10]);
  } finally { vi.useRealTimers(); }
});
