import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createDiscovery } from '../lib/discovery.js';

const origin = 'chrome-extension://nhlnehondigmgckngjomcpcefcdplmgc';
const owner = '11111111111111111111111111111111';
const genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const slot = 1_000;
const programs = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const keys = ['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'];
const request = (options = {}) => new Request('https://test.invalid/api/discovery', {
  method: 'POST', body: JSON.stringify({ owner }), headers: { origin, 'Content-Type': 'application/json' }, ...options,
});
const get = () => request({ method: 'GET', body: undefined });
const withSlot = minContextSlot => request({ body: JSON.stringify({ owner, minContextSlot }) });
const rawRpc = (body) => new Response(body, { headers: { 'content-type': 'application/json' } });
const unavailable = async (response) => {
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), { error: 'discovery unavailable' });
};

function fixture(change = () => {}, now = Date.now, rpcUrl) {
  const calls = [];
  const fetchFn = async (url, init) => {
    const call = JSON.parse(init.body);
    calls.push({ url, call, init });
    const { id, method, params } = call;
    const program = params[1]?.programId;
    const row = { pubkey: keys[programs.indexOf(program)], account: { space: 165, executable: false, owner: program,
      data: [Buffer.alloc(32).toString('base64'), 'base64'] } };
    const result = method === 'getGenesisHash' ? genesis : method === 'getSlot' ? slot : { context: { slot }, value: [row] };
    const payload = { jsonrpc: '2.0', id, result };
    const override = await change(payload, method, program);
    return override ?? Response.json(payload);
  };
  return { calls, handle: createDiscovery({ fetchFn, now, rpcUrl }) };
}

test('health checks genesis and a live confirmed slot without a wallet', async () => {
  const { calls, handle } = fixture();
  const reply = await handle(get());
  assert.deepEqual(await reply.json(), { version: 1, service: 'fearless-solana-discovery', readOnly: true, chainId: 'solana:mainnet', genesis, slot });
  assert.deepEqual(calls.map(({ call }) => call.method), ['getGenesisHash', 'getSlot']);
  assert(!JSON.stringify(calls).includes(owner));
});

test('only two verified sets of addresses leave the discovery service', async () => {
  const { handle, calls } = fixture();
  const response = await handle(request());
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).groups, programs.map((programId, i) => ({ programId, slot, keys: [keys[i]] })));
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(calls.length, 4);
  for (const [i, { url, call, init }] of calls.entries()) {
    assert.equal(url, 'https://api.mainnet-beta.solana.com');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert(!Object.hasOwn(init.headers, 'origin'));
    if (i < 2) continue;
    assert.equal(call.method, 'getTokenAccountsByOwner');
    assert.deepEqual(call.params, [owner, { programId: programs[i - 2] }, { commitment: 'confirmed',
      minContextSlot: slot, encoding: 'base64', dataSlice: { offset: 32, length: 32 } }]);
  }
});

test('empty success still requires both programs', async () => {
  const { handle } = fixture((body, method, program) => { if (program) body.result.value = []; });
  assert.deepEqual((await (await handle(request())).json()).groups.map(g => g.keys), [[], []]);
});

for (const offset of [-64, -1, 0, 1, 64]) {
  test('both program reads honor the higher slot at client offset ' + offset, async () => {
    const requested = slot + offset;
    const minimum = Math.max(slot, requested);
    const { handle, calls } = fixture((body, method, program) => {
      if (!program) return;
      body.result.context.slot = Math.min(slot + 64, minimum + programs.indexOf(program) + 1);
      body.result.value = [];
    });
    const reply = await handle(withSlot(requested));
    assert.equal(reply.status, 200);
    const data = await reply.json();
    assert.equal(data.slot, minimum);
    assert.equal(data.owner, owner);
    assert.deepEqual(data.groups.map(group => group.slot), [Math.min(slot + 64, minimum + 1), Math.min(slot + 64, minimum + 2)]);
    assert.deepEqual(calls.slice(2).map(({ call }) => call.params[2].minContextSlot), [minimum, minimum]);
    assert.equal((await (await handle(get())).json()).slot, slot);
  });
}

test('a previous GET cannot substitute for a fresh slot measured during POST', async () => {
  let observed = slot;
  const { handle, calls } = fixture((body, method) => {
    if (method === 'getSlot') body.result = observed;
  });
  assert.equal((await (await handle(get())).json()).slot, slot);
  observed += 66;
  const reply = await handle(withSlot(slot + 1));
  assert.equal(reply.status, 400);
  assert.deepEqual(calls.map(({ call }) => call.method), ['getGenesisHash', 'getSlot', 'getGenesisHash', 'getSlot']);
  assert(!calls.some(({ init }) => init.body.includes(owner)));
});

test('rejects a distant slot before sending the owner to the RPC provider', async () => {
  for (const requested of [slot - 65, slot + 65, Number.MAX_SAFE_INTEGER]) {
    const { handle, calls } = fixture();
    const reply = await handle(withSlot(requested));
    assert.equal(reply.status, 400);
    assert.deepEqual(await reply.json(), { error: 'invalid request' });
    assert.deepEqual(calls.map(({ call }) => call.method), ['getGenesisHash', 'getSlot']);
    assert(!calls.some(({ init }) => init.body.includes(owner)));
  }
});

test('an empty or populated sibling one slot behind the requested floor invalidates the entire inventory', async () => {
  for (const behind of programs) {
    for (const empty of [true, false]) {
      const { handle } = fixture((body, method, program) => {
        if (!program) return;
        body.result.context.slot = program === behind ? slot : slot + 1;
        if (empty && program === behind) body.result.value = [];
      });
      await unavailable(await handle(withSlot(slot + 1)));
    }
  }
});

test('requesting a newer slot cannot extend the allowed drift from the observed RPC slot', async () => {
  const { handle } = fixture((body, method, program) => {
    if (program) body.result.context.slot = slot + 65;
  });
  await unavailable(await handle(withSlot(slot + 64)));
});

test('invalid and noncanonical slot requests never reach RPC', async () => {
  const encoded = JSON.stringify({ owner, minContextSlot: slot });
  for (const body of [
    ...[null, '1000', [], {}, false, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1].map(minContextSlot =>
      JSON.stringify({ owner, minContextSlot })),
    JSON.stringify({ minContextSlot: slot }), JSON.stringify({ minContextSlot: slot, owner }),
    JSON.stringify({ owner, minContextSlot: slot, url: 'https://peer.invalid' }),
    encoded.replace('1000', '1e3'), encoded.replace('1000', '1000.0'),
    encoded.replace('1000', '1001,"minContextSlot":1000'), encoded + ' ',
  ]) {
    const { handle, calls } = fixture();
    const reply = await handle(request({ body }));
    assert.equal(reply.status, 400);
    assert.deepEqual(await reply.json(), { error: 'invalid request' });
    assert.equal(calls.length, 0);
  }
});

test('an operator-selected route is fixed for every call and never reaches the client', async () => {
  const upstream = 'https://dedicated.invalid/rpc/fixture-key?project=demo%2Bwallet';
  const { handle, calls } = fixture(undefined, Date.now, upstream);
  const response = await handle(request({
    headers: { origin, 'content-type': 'application/json', authorization: 'ignore-me',
      'x-forwarded-host': 'peer.invalid', 'x-rpc-url': 'https://peer.invalid' },
  }));
  assert.equal(response.status, 200);
  assert.equal(calls.length, 4);
  for (const { url, init } of calls) {
    assert.equal(url, upstream);
    assert.deepEqual(init.headers, { accept: 'application/json', 'content-type': 'application/json' });
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
  }
  const result = JSON.stringify([Object.fromEntries(response.headers), await response.json()]);
  assert.doesNotMatch(result, /fixture-key|dedicated\.invalid|demo%2Bwallet|peer\.invalid|ignore-me/);
});

test('invalid operator configuration fails at startup with no provider URL or fallback', () => {
  for (const rpcUrl of [
    null, '', ' ', 42, 'relative/url', 'http://upstream.invalid', 'ws://upstream.invalid',
    'https://', 'https:///wrong-host', 'https://@upstream.invalid', 'https://user:secret@upstream.invalid',
    'https://upstream.invalid:65536', 'https://upstream.invalid/path#secret', 'https://upstream.invalid/#',
    'https://upstream.invalid/?key=%zz', 'https://upstream.invalid/?key=\nsecret',
    'https://upstream.invalid\\@peer.invalid', ' https://upstream.invalid',
  ]) {
    assert.throws(() => createDiscovery({ rpcUrl }), { message: 'Invalid SOLANA_DISCOVERY_RPC_URL' });
  }
});

test('server entry reads its environment only at startup and suppresses provider diagnostics', () => {
  // Exercise the real module in isolation, with no inherited environment or live transport.
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', [
    "import assert from 'node:assert/strict';",
    'const upstream = process.env.SOLANA_DISCOVERY_RPC_URL;',
    'const seen = [];',
    'globalThis.fetch = async url => { seen.push(url); throw Error(upstream); };',
    "const { default: route } = await import('./api/discovery.js');",
    "process.env.SOLANA_DISCOVERY_RPC_URL = 'https://changed.invalid';",
    "const reply = await route.fetch(new Request('https://si.soramitsu.io/api/discovery'));",
    'assert.deepEqual(seen, [upstream]);',
    'assert.equal(reply.status, 503);',
    "assert.deepEqual(await reply.json(), { error: 'discovery unavailable' });",
  ].join('\n')], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8',
    env: { SOLANA_DISCOVERY_RPC_URL: 'https://dedicated.invalid/path?key=fixture-secret' },
  });
  assert.equal(child.status, 0);
  assert.equal(child.stdout, '');
  assert.equal(child.stderr, '');
});

test('rejects incoming ranges before querying the provider', async () => {
  const { handle, calls } = fixture();
  for (const name of ['Range', 'Content-Range']) {
    const reply = await handle(request({ headers: { 'content-type': 'application/json', [name]: 'bytes 0-15/31' } }));
    assert.equal(reply.status, 400);
  }
  assert.equal(calls.length, 0);
});

for (const [status, range] of [[200, 'bytes 0-15/31'], [200, ''], [206, 'bytes 0-15/31'], [206, null]]) {
  test('rejects incomplete provider evidence at HTTP ' + status + ' with Content-Range ' + JSON.stringify(range), async () => {
    for (const target of ['getGenesisHash', 'getSlot', programs[0], programs[1]]) {
      let cancelled = false;
      const { calls, handle } = fixture((payload, method, program) => {
        if ((program ?? method) !== target) return;
        const headers = { 'content-type': 'application/json' };
        if (range !== null) headers['CoNtEnT-RaNgE'] = range;
        // Even valid JSON describing an empty inventory is unusable in a partial response.
        if (program) payload.result.value = [];
        const body = new ReadableStream({
          start(controller) { controller.enqueue(new TextEncoder().encode(JSON.stringify(payload))); },
          pull(controller) { controller.close(); },
          cancel() { cancelled = true; },
        }, { highWaterMark: 0 });
        return new Response(body, { status, headers });
      });
      await unavailable(await handle(request()));
      assert.equal(cancelled, true);
      if (!programs.includes(target)) assert(!calls.some(({ init }) => init.body.includes(owner)));
    }
  });
}

test('a different genesis blocks owner disclosure', async () => {
  const { handle, calls } = fixture((body) => { body.result = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'; });
  assert.equal((await handle(request())).status, 503);
  assert.equal(calls.length, 1);
  assert(!calls[0].init.body.includes(owner));
});

test('duplicate provider identity is rejected before the owner is disclosed', async () => {
  const { handle, calls } = fixture((body) => rawRpc(JSON.stringify(body).replace('"result":', '"res\\u0075lt":"other","result":')));
  await unavailable(await handle(request()));
  assert.equal(calls.length, 1);
  assert(!calls[0].init.body.includes(owner));
});

test('formatted provider data may use u64 rent epochs, escaped strings and repeated names in separate objects', async () => {
  const { handle } = fixture((body, method, program) => {
    if (!program) return;
    body.result.extra = [{ owner: 'a" : {"owner": "fake"}\\' }, { owner: 'b' }];
    body.result.value[0].account.rentEpoch = 'MAX_U64';
    return rawRpc(JSON.stringify(body, null, 2).replace('"MAX_U64"', '18446744073709551615'));
  });
  assert.equal((await handle(request())).status, 200);
});

for (const [label, body] of [
  ['wrong address length', JSON.stringify({ owner: '1'.repeat(33) })],
  ['invalid key', JSON.stringify({ owner: '0'.repeat(32) })],
  ['extra data', JSON.stringify({ owner, url: 'https://example.org' })],
  ['RPC request', JSON.stringify({ method: 'sendTransaction', params: [] })],
  ['duplicate field', '{"owner":"' + owner + '","owner":"' + owner + '"}'],
  ['too large', ' '.repeat(129)],
  ['invalid JSON', '{'],
]) test('rejects ' + label + ' before contacting RPC', async () => {
  const { handle, calls } = fixture();
  const reply = await handle(request({ body }));
  assert.equal(reply.status, 400);
  assert.equal(calls.length, 0);
  assert(!(await reply.text()).includes(owner));
});

test('rejects unrelated sites, queries, paths and methods', async () => {
  const { handle, calls } = fixture();
  for (const badOrigin of ['https://example.org', origin + '.example.org', 'null']) {
    const r = await handle(request({ headers: { origin: badOrigin } }));
    assert.equal(r.status, 403);
    assert(!r.headers.has('access-control-allow-origin'));
  }
  for (const suffix of ['?owner=x', '/other']) assert.equal((await handle(new Request(get().url + suffix))).status, 400);
  assert.equal((await handle(request({ method: 'DELETE' }))).status, 405);
  assert.equal((await handle(request({ headers: {} }))).status, 415);
  const preflight = await handle(request({ method: 'OPTIONS', body: undefined,
    headers: { origin: 'moz-extension://0671cfb3-5c5c-4684-879e-385f92106889' } }));
  assert.equal(preflight.status, 204);
  assert.equal(calls.length, 0);
});

for (const [name, change] of [
  ['missing group', p => { delete p.result.value; }],
  ['RPC error', p => { p.error = { code: -1 }; }],
  ['wrong reply id', p => { p.id++; }],
  ['old slot', p => { p.result.context.slot--; }],
  ['future slot', p => { p.result.context.slot += 100; }],
  ['duplicate account', (p,r) => { r.pubkey = keys[0]; }],
  ['duplicate value hiding accounts', p => rawRpc(JSON.stringify(p).replace(/}}$/, ',"value":[]}}'))],
  ['duplicate escaped owner', p => rawRpc(JSON.stringify(p).replace('"owner":', '"own\\u0065r" \n: "other", "owner":'))],
  ['duplicate context slot', p => rawRpc(JSON.stringify(p).replace('"slot":', '"slot":1,"slot":'))],
  ['duplicate id', p => rawRpc(JSON.stringify(p).replace('"id":', '"id":1,"id":'))],
  ['excessive nesting', p => rawRpc(JSON.stringify(p).replace('"id":', '"nested":' + '['.repeat(32) + ']'.repeat(32) + ',"id":'))],
  ['invalid key', (p,r) => { r.pubkey = 'z'.repeat(44); }],
  ['oversize reply', () => new Response(' '.repeat(524289), { headers: { 'content-type': 'application/json' } })],
  ['wrong program', (p,r) => { r.account.owner = programs[0]; }],
  ['unbound owner', (p,r) => { r.account.data[0] = Buffer.alloc(32, 1).toString('base64'); }],
  ['wrong data encoding', (p,r) => { r.account.data[1] = 'base58'; }],
  ['executable', (p,r) => { r.account.executable = true; }],
  ['truncated account', (p,r) => { r.account.space = 164; }],
  ['timeout', () => { throw Error(owner); }],
]) test('does not publish partial discovery on ' + name, async () => {
  const { handle } = fixture((payload, method, program) => {
    if (program === programs[1]) return change(payload, payload.result.value[0]);
  });
  await unavailable(await handle(request()));
});

test('rejects excess traffic and recovers at the next window', async () => {
  let time = 1;
  const { handle, calls } = fixture(undefined, () => time);
  for (let i = 0; i < 10; i++) assert.equal((await handle(get())).status, 200);
  const limited = await handle(get());
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '10');
  assert.equal(calls.length, 20);
  time += 10000;
  assert.equal((await handle(get())).status, 200);
});

test('slow uploads share the four slots, time out even with a complete prefix and release capacity', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { handle, calls } = fixture();
  let cancelled = 0;
  const upload = () => request({
    duplex: 'half',
    body: new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(JSON.stringify({ owner }))); },
      cancel() { cancelled++; },
    }),
  });
  const pending = Array.from({ length: 4 }, () => handle(upload()));
  t.mock.timers.tick(7999);
  assert.equal((await handle(upload())).status, 429);
  assert.equal(cancelled, 1);
  t.mock.timers.tick(1);
  for (const response of await Promise.all(pending)) {
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'invalid request' });
  }
  assert.equal(calls.length, 0);
  assert.equal(cancelled, 5);
  const next = await Promise.all(Array.from({ length: 4 }, () => handle(get())));
  assert.deepEqual(next.map(r => r.status), [200, 200, 200, 200]);
});

test('a disconnected client cancels both provider streams and never receives partial inventory', async () => {
  const disconnect = new AbortController();
  const started = Promise.withResolvers();
  let reading = 0;
  let cancelled = 0;
  const { handle, calls } = fixture((_body, _method, program) => {
    if (!program) return;
    return rawRpc(new ReadableStream({
      pull() { if (++reading === 2) started.resolve(); },
      cancel() { cancelled++; },
    }, { highWaterMark: 0 }));
  });
  const pending = handle(request({ signal: disconnect.signal }));
  await started.promise;
  disconnect.abort(Error(owner));
  await unavailable(await pending);
  assert.equal(cancelled, 2);
  assert(calls.every(({ init }) => init.signal.aborted));
});

test('one deadline spans provider headers and body, including a fetch that ignores cancellation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waiting = Promise.withResolvers();
  const headers = Promise.withResolvers();
  let cancelled = 0;
  const stream = () => new ReadableStream({ cancel() { cancelled++; } });
  const { handle, calls } = fixture((_body, method, program) => {
    if (method === 'getGenesisHash') t.mock.timers.tick(7000);
    if (program === programs[0]) return rawRpc(stream());
    if (program === programs[1]) {
      waiting.resolve();
      return headers.promise;
    }
  });
  const pending = handle(request());
  await waiting.promise;
  t.mock.timers.tick(1000);
  await unavailable(await pending);
  assert(calls.every(({ init }) => init.signal.aborted));
  assert.equal(cancelled, 1);
  headers.resolve(rawRpc(stream()));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancelled, 2);
});

test('a bad response cancels the unread body and the sibling stream', async () => {
  let cancelled = 0;
  const { handle } = fixture((_body, _method, program) => {
    if (!program) return;
    const body = new ReadableStream({ cancel() { cancelled++; } });
    return program === programs[0] ? rawRpc(body) : new Response(body, { status: 429 });
  });
  await unavailable(await handle(request()));
  assert.equal(cancelled, 2);
});
