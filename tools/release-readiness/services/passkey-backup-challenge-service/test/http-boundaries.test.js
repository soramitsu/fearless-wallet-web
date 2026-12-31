import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import test from 'node:test';
import { createServer, parseTrustedProxyCidrs } from '../src/server.js';
const prefix = '/api/passkey-backup/v1';
async function fixture(t, options = {}) {
  const observed = [];
  const server = createServer({
    service: { health: () => ({ ok: true }), createRegistrationChallenge: (body) => ({ accepted: body }) },
    requestAuthorizer: { authorize: async (binding) => { observed.push(binding); return {}; } },
    ...options,
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const send = ({ path = `${prefix}/registration/challenge`, method = 'POST', chunks = [Buffer.from('{}')], headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: server.address().port, path, method,
      headers: { 'content-type': 'application/json', authorization: 'Bearer boundary-test', ...headers } }, response => {
      const bytes = [];
      response.on('data', chunk => bytes.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: JSON.parse(Buffer.concat(bytes).toString()) }));
    });
    req.on('error', reject);
    chunks.forEach(chunk => req.write(chunk)); req.end();
  });
  return { send, observed };
}
test('per-client rate limit has an exact reset boundary and rounds Retry-After upward', async t => {
  let now = 1000;
  const { send, observed } = await fixture(t, { now: () => now, rateLimitWindowMillis: 1501, rateLimitMaxRequests: 1 });
  assert.equal((await send()).status, 200);
  let denied = await send(); assert.equal(denied.status, 429); assert.equal(denied.headers['retry-after'], '2');
  now = 2500; denied = await send(); assert.equal(denied.status, 429); assert.equal(denied.headers['retry-after'], '1');
  now = 2501; assert.equal((await send()).status, 200);
  assert.equal(observed.length, 2);
});
test('health requests remain available without consuming protected-route capacity', async t => {
  const { send, observed } = await fixture(t, { rateLimitMaxRequests: 1 });
  for (let i = 0; i < 3; i++) assert.equal((await send({ path: `${prefix}/health`, method: 'GET', chunks: [] })).status, 200);
  assert.equal((await send()).status, 200);
  assert.equal((await send()).status, 429);
  assert.equal((await send({ path: `${prefix}/health`, method: 'GET', chunks: [] })).status, 200);
  assert.equal(observed.length, 1);
});
test('hashes exact chunked UTF-8 bytes including a split multibyte character', async t => {
  const { send, observed } = await fixture(t);
  const bytes = Buffer.from('{ "name": "猫" }\n'); const split = bytes.indexOf(Buffer.from('猫')) + 1;
  const result = await send({ chunks: [bytes.subarray(0, split), bytes.subarray(split)] });
  assert.equal(result.status, 200); assert.deepEqual(result.body.accepted, { name: '猫' });
  assert.equal(observed[0].bodySha256, createHash('sha256').update(bytes).digest('base64url'));
});
for (const [name, chunks, status, error] of [
  ['chunked overflow', [Buffer.from(' '.repeat(32768)), Buffer.from(' '.repeat(32769))], 413, 'payload_too_large'],
  ['empty body', [], 400, 'invalid_json'],
  ['truncated UTF-8', [Buffer.from([0x22, 0xe7, 0x8c, 0x22])], 400, 'invalid_json'],
  ['invalid JSON', [Buffer.from('{')], 400, 'invalid_json'],
]) test(`rejects ${name} before invoking authorization`, async t => {
  const { send, observed } = await fixture(t); const result = await send({ chunks });
  assert.equal(result.status, status); assert.equal(result.body.error, error); assert.equal(observed.length, 0);
});
test('accepts exactly 64 KiB of valid JSON and refuses one byte more', async t => {
  const { send, observed } = await fixture(t);
  const body = Buffer.from('"' + 'x'.repeat(65534) + '"');
  assert.equal((await send({ chunks: [body] })).status, 200);
  assert.equal((await send({ chunks: [body, Buffer.from(' ')] })).status, 413);
  assert.equal(observed.length, 1);
});
test('handles non-byte-aligned proxy ranges without admitting adjacent networks', () => {
  const v4 = parseTrustedProxyCidrs('192.0.2.0/25');
  assert.equal(v4.matches('192.0.2.127'), true); assert.equal(v4.matches('192.0.2.128'), false);
  const v6 = parseTrustedProxyCidrs('2001:db8::/33');
  assert.equal(v6.matches('2001:db8:7fff::1'), true); assert.equal(v6.matches('2001:db8:8000::1'), false);
});
