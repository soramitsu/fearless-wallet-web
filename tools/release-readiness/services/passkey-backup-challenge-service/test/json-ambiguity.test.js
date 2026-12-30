import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createServer } from '../src/server.js';
import { validateClientDataJSON } from '../src/validation.js';

const fields = '"accountName":"alice@example.test","displayName":"Alice","rpId":"fearlesswallet.io","schemaVersion":1';

for (const [label, body] of [
  ['duplicate wallet ID', `{"walletId":"different-wallet","walletId":"wallet-test-123",${fields}}`],
  ['escaped duplicate key', `{"walletId":"different-wallet","wallet\\u0049d":"wallet-test-123",${fields}}`],
  ['nested duplicate member', '{"outer":{"value":1,"value":2}}'],
  ['excessive nesting', '['.repeat(34) + '0' + ']'.repeat(34)],
]) {
  it(`rejects ${label} before authorizing or executing a request`, async (t) => {
    let authorized = 0;
    const server = createServer({ requestAuthorizer: { async authorize() {
      authorized += 1;
      return { subjectHash: Buffer.alloc(32, 0x42).toString('base64url'), platform: 'android' };
    } } });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/passkey-backup/v1/registration/challenge`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer public-test-token' }, body,
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'invalid_json');
    assert.equal(authorized, 0);
  });
}

it('rejects ambiguous signed client data instead of choosing the last challenge', () => {
  const raw = '{"type":"webauthn.get","challenge":"different","challenge":"issued","origin":"https://fearlesswallet.io"}';
  assert.throws(() => validateClientDataJSON(Buffer.from(raw).toString('base64url'), 'webauthn.get', 'issued',
    new Set(['https://fearlesswallet.io'])), { code: 'invalid_client_data_json' });
});
