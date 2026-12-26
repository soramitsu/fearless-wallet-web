import assert from 'node:assert/strict';
import { request } from 'node:http';
import test from 'node:test';
import { createOwnerHttpServer } from '../src/http.js';
import { AuthorityError } from '../src/validation.js';

const prefix = '/api/passkey-backup/v1';
async function fixture(t) {
  let calls = 0;
  const authority = Object.fromEntries(['beginBootstrap', 'completeBootstrap', 'beginAuthentication', 'completeAuthentication', 'commitChallengeReadRoute', 'verifyAndCommitChallengeCredentialMutation', 'commitChallengeCredentialMutation', 'issueGrant', 'readBackupHead', 'backupOperationStatus', 'issueGenerationGrant', 'commitGenerationMetadata'].map(name => [name, () => { calls++; return { accepted: true }; }]));
  const server = createOwnerHttpServer({ authority, audience: 'boundary-tests', enableCandidate: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const send = ({ path = `${prefix}/owner/authentication/challenge`, method = 'POST', chunks = [Buffer.from('{"schemaVersion":1,"platform":"android"}')], headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: server.address().port, path, method, headers: { 'content-type': 'application/json', ...headers } }, response => {
      const bytes = []; response.on('data', chunk => bytes.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: JSON.parse(Buffer.concat(bytes).toString()) }));
    }); req.on('error', reject); chunks.forEach(chunk => req.write(chunk)); req.end();
  });
  return { send, authority, calls: () => calls };
}
for (const [name, chunks, status] of [
  ['empty body', [], 400], ['truncated UTF-8', [Buffer.from([0x22, 0xe7, 0x8c, 0x22])], 400],
  ['chunked overflow', [Buffer.from(' '.repeat(65536)), Buffer.from(' ')], 413],
  ['excessive depth', [Buffer.from('['.repeat(34) + '0' + ']'.repeat(34))], 400],
]) test(`rejects ${name} without entering authority code`, async t => {
  const { send, calls } = await fixture(t); assert.equal((await send({ chunks })).status, status); assert.equal(calls(), 0);
});
test('enforces the exact regular body limit even for chunked requests', async t => {
  const { send, calls } = await fixture(t);
  const json = '{"schemaVersion":1,"platform":"android"}';
  const bytes = Buffer.from(json.padEnd(65536, ' '));
  assert.equal((await send({ chunks: [bytes] })).status, 200);
  assert.equal((await send({ chunks: [bytes, Buffer.from(' ')] })).status, 413);
  assert.equal(calls(), 1);
});
test('allows the larger bootstrap completion envelope only on its dedicated route', async t => {
  const { send, calls } = await fixture(t);
  const json = JSON.stringify({ schemaVersion: 1, ceremonyId: 'test', credential: {}, walletProof: {}, appAttestation: {} });
  const bytes = Buffer.from(json.padEnd(128 * 1024, ' '));
  assert.equal((await send({ path: `${prefix}/owner/bootstrap/complete`, chunks: [bytes] })).status, 200);
  assert.equal((await send({ path: `${prefix}/owner/bootstrap/complete`, chunks: [bytes, Buffer.from(' ')] })).status, 413);
  assert.equal((await send({ chunks: [bytes] })).status, 413); assert.equal(calls(), 1);
});
test('does not expose thrown internal details and remains usable afterwards', async t => {
  const { send, authority } = await fixture(t);
  authority.beginAuthentication = () => { throw new Error('private diagnostic'); };
  const failure = await send(); assert.equal(failure.status, 500); assert.equal(failure.body.error, 'internal_error');
  assert.equal(JSON.stringify(failure).includes('private diagnostic'), false);
  authority.beginAuthentication = () => ({ accepted: true }); assert.equal((await send()).status, 200);
});
test('maps a typed authority refusal without exposing an internal exception', async t => {
  const { send, authority } = await fixture(t);
  authority.beginAuthentication = () => { throw new AuthorityError('capacity_exceeded'); };
  const result = await send(); assert.equal(result.status, 503); assert.equal(result.body.error, 'capacity_exceeded');
});
test('advertises allowed methods and protects health responses from caching', async t => {
  const { send, calls } = await fixture(t);
  const health = await send({ path: `${prefix}/health`, method: 'GET', chunks: [] });
  assert.equal(health.status, 200); assert.equal(health.headers['cache-control'], 'no-store');
  assert.equal((await send({ path: `${prefix}/health`, chunks: [] })).headers.allow, 'GET');
  assert.equal((await send({ method: 'GET', chunks: [] })).headers.allow, 'POST'); assert.equal(calls(), 0);
});
