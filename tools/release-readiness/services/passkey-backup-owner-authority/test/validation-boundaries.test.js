import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { backupFlags, base64, counter, credentialRecord, credentialResponse, exact, opaque, requestBinding } from '../src/validation.js';

const bytes = (length) => Buffer.alloc(length, 0xab).toString('base64url');
const binding = () => ({ schemaVersion: 1, audience: 'challenge-service', method: 'POST',
  path: '/api/passkey-backup/v1/credentials/revoke', bodySha256: bytes(32), scope: 'passkey.credentials.revoke' });

describe('request authorization binding', () => {
  it('accepts each supported path only with its matching scope', () => {
    for (const [path, scope] of [
      ['registration/challenge', 'registration.challenge'], ['registration/complete', 'registration.complete'],
      ['assertion/challenge', 'assertion.challenge'], ['assertion/complete', 'assertion.complete'],
      ['credentials/list', 'credentials.list'], ['credentials/revoke', 'credentials.revoke'],
      ['credentials/revoke-all', 'credentials.revoke-all'],
    ]) {
      const value = { ...binding(), path: `/api/passkey-backup/v1/${path}`, scope: `passkey.${scope}` };
      const result = requestBinding(value, 'challenge-service');
      assert.deepEqual(result, value);
      assert.notEqual(result, value);
    }
  });

  for (const override of [
    { schemaVersion: '1' }, { schemaVersion: 2 }, { audience: 'another-service' }, { method: 'GET' },
    { method: 'post' }, { path: '/api/passkey-backup/v1/credentials/revoke/' },
    { path: '/api/passkey-backup/v1/credentials/revoke?all=true' }, { path: '__proto__' },
    { scope: 'passkey.credentials.revoke-all' }, { bodySha256: bytes(31) }, { bodySha256: bytes(33) },
    { bodySha256: `${bytes(32)}=` }, { unrecognized: true },
  ]) {
    it(`refuses altered authorization context ${JSON.stringify(override)}`, () => {
      assert.throws(() => requestBinding({ ...binding(), ...override }, 'challenge-service'), { code: 'invalid_request' });
    });
  }

  it('requires every field to be an own property of a plain JSON object', () => {
    for (const key of Object.keys(binding())) {
      const input = binding();
      delete input[key];
      assert.throws(() => requestBinding(input, 'challenge-service'), { code: 'invalid_request' });
    }
    assert.throws(() => exact(Object.create({ owner: 'inherited' }), ['owner']), { code: 'invalid_request' });
    for (const input of [null, [], new Date(), Object.create(null)]) {
      assert.throws(() => exact(input, []), { code: 'invalid_request' });
    }
  });
});

describe('credential primitive boundaries', () => {
  it('refuses unknown ceremony kinds instead of treating them as registration', () => {
    const input = { id: bytes(16), rawId: bytes(16), type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: bytes(8), attestationObject: bytes(32) } };
    for (const kind of [undefined, null, '', 'assertion', 'Registration']) {
      assert.throws(() => credentialResponse(input, kind), { code: 'invalid_request' });
    }
    assert.deepEqual(credentialResponse(input, 'registration'), input);
  });
  it('enforces byte bounds and canonical base64url spelling', () => {
    assert.equal(base64(bytes(32), 32, 32), bytes(32));
    for (const input of [bytes(31), bytes(33), `${bytes(32)}=`, ' ', '_x', 'a', 32]) {
      assert.throws(() => base64(input, 32, 32), { code: 'invalid_request' });
    }
    assert.throws(() => base64('_x'), { code: 'invalid_request' });
    assert.equal(base64('_w'), '_w');
  });

  it('accepts unsigned 32-bit counters, including zero, but no coercions or overflow', () => {
    for (const value of [0, 1, 0xffffffff]) assert.equal(counter(value), value);
    for (const value of [-1, 0x100000000, Number.MAX_SAFE_INTEGER, 1.5, NaN, Infinity, '1', null, true]) {
      assert.throws(() => counter(value), { code: 'invalid_request' });
    }
  });

  it('binds opaque tokens to both their prefix and exact entropy length', () => {
    const token = `session_${bytes(32)}`;
    assert.equal(opaque(token, 'session_'), token);
    assert.throws(() => opaque(token, 'grant_'), { code: 'authorization_failed' });
    assert.throws(() => opaque(`session_${bytes(31)}`, 'session_'), { code: 'invalid_request' });
    assert.throws(() => opaque(`session_${bytes(33)}`, 'session_'), { code: 'invalid_request' });
  });

  it('rejects impossible backup flags while permitting both multi-device states', () => {
    for (const value of [{ deviceType: 'singleDevice', backedUp: false },
      { deviceType: 'multiDevice', backedUp: false }, { deviceType: 'multiDevice', backedUp: true }]) {
      assert.doesNotThrow(() => backupFlags(value));
    }
    for (const value of [{ deviceType: 'singleDevice', backedUp: true },
      { deviceType: 'unknown', backedUp: false }, { deviceType: 'multiDevice', backedUp: 'true' }]) {
      assert.throws(() => backupFlags(value), { code: 'verification_failed' });
    }
  });

  it('does not admit verifier records for another credential or user', () => {
    const record = { id: bytes(16), publicKey: bytes(64), userHandle: bytes(32), counter: 0,
      deviceType: 'multiDevice', backedUp: true };
    assert.deepEqual(credentialRecord(record, record.id, record.userHandle), record);
    assert.throws(() => credentialRecord(record, bytes(17), record.userHandle), { code: 'verification_failed' });
    assert.throws(() => credentialRecord(record, record.id, bytes(31)), { code: 'verification_failed' });
  });

  it('deep-copies accepted public WebAuthn data and strips no unsupported secret extensions silently', () => {
    const input = { id: bytes(16), rawId: bytes(16), type: 'public-key',
      clientExtensionResults: { credProps: { rk: true } },
      response: { clientDataJSON: bytes(8), authenticatorData: bytes(37), signature: bytes(64), userHandle: bytes(32) } };
    const result = credentialResponse(input, 'authentication');
    input.response.signature = bytes(65);
    input.clientExtensionResults.credProps.rk = false;
    assert.equal(result.response.signature, bytes(64));
    assert.equal(result.clientExtensionResults.credProps.rk, true);
    for (const extension of ['prf', 'largeBlob']) {
      assert.throws(() => credentialResponse({ ...input, clientExtensionResults: { [extension]: {} } }, 'authentication'),
        { code: 'invalid_request' });
    }
  });
});
