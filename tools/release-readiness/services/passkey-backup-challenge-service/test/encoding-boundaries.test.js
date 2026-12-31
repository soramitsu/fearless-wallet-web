import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { base64UrlDecode, base64UrlDecodeToUtf8, base64UrlEncode } from '../src/base64url.js';
import { validateClientDataJSON, validateCredentialResponse } from '../src/validation.js';

describe('canonical binary and UTF-8 decoding', () => {
  it('round-trips every byte value without accepting aliases for the same bytes', () => {
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
    assert.deepEqual(base64UrlDecode(base64UrlEncode(bytes)), bytes);
    assert.deepEqual(base64UrlDecode('_w'), Buffer.from([255]));
    // Node's permissive decoder accepts _x too; the service must reject nonzero padding bits.
    assert.throws(() => base64UrlDecode('_x'), /canonical/);
  });

  for (const value of ['', 'a', 'Zg==', 'Zg=', '+w', '/w', ' Zg', 'Zg\n', null, 123]) {
    it(`rejects invalid or noncanonical base64url ${JSON.stringify(value)}`, () => {
      assert.throws(() => base64UrlDecode(value));
    });
  }

  it('enforces the encoded length limit inclusively', () => {
    assert.deepEqual(base64UrlDecode('YWJj', 'payload', 4), Buffer.from('abc'));
    assert.throws(() => base64UrlDecode('YWJj', 'payload', 3), /payload/);
  });

  it('preserves multibyte text and refuses invalid UTF-8 instead of replacing it', () => {
    const text = 'Fearless 日本語 🔑';
    assert.equal(base64UrlDecodeToUtf8(base64UrlEncode(text)), text);
    for (const bytes of [[0xff], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0xf0, 0x9f, 0x94]]) {
      assert.throws(() => base64UrlDecodeToUtf8(base64UrlEncode(bytes)), /valid UTF-8/);
    }
  });

  it('bounds UTF-8 input before parsing it', () => {
    assert.equal(base64UrlDecodeToUtf8(base64UrlEncode('a'.repeat(6144))).length, 6144);
    assert.throws(() => base64UrlDecodeToUtf8(base64UrlEncode('a'.repeat(6145))));
  });
});

const clientData = () => ({ type: 'webauthn.get', challenge: 'issued-challenge', origin: 'https://fearlesswallet.io' });
const validateClient = (value) => validateClientDataJSON(
  base64UrlEncode(JSON.stringify(value)), 'webauthn.get', 'issued-challenge', new Set(['https://fearlesswallet.io']),
);

describe('WebAuthn ceremony binding', () => {
  it('accepts same-origin clients with omitted or false crossOrigin', () => {
    assert.deepEqual(validateClient(clientData()), clientData());
    assert.deepEqual(validateClient({ ...clientData(), crossOrigin: false }), { ...clientData(), crossOrigin: false });
  });

  for (const [override, code, status] of [
    [{ type: 'webauthn.create' }, 'credential_type_mismatch', 400],
    [{ challenge: 'another-challenge' }, 'challenge_mismatch', 400],
    [{ origin: 'https://fearlesswallet.io.attacker.invalid' }, 'origin_not_allowed', 403],
    [{ origin: 'https://fearlesswallet.io/' }, 'origin_not_allowed', 403],
    [{ crossOrigin: true }, 'cross_origin_not_allowed', 403],
    [{ crossOrigin: 'false' }, 'invalid_client_data_json', 400],
    [{ topOrigin: 'https://fearlesswallet.io' }, 'cross_origin_not_allowed', 403],
    [{ topOrigin: null }, 'cross_origin_not_allowed', 403],
  ]) {
    it(`rejects ${JSON.stringify(override)} with ${code}`, () => {
      assert.throws(() => validateClient({ ...clientData(), ...override }), { code, status });
    });
  }

  it('rejects malformed JSON, non-object JSON, and invalid UTF-8', () => {
    for (const payload of ['{', '[]', 'null', '42', Buffer.from([0xff])]) {
      assert.throws(() => validateClientDataJSON(base64UrlEncode(payload), 'webauthn.get', 'issued-challenge', new Set()),
        { code: 'invalid_client_data_json', status: 400 });
    }
  });
});

describe('public authentication response transport', () => {
  const response = () => ({
    id: base64UrlEncode('credential'), rawId: base64UrlEncode('credential'), type: 'public-key',
    clientExtensionResults: { credProps: { rk: true } },
    response: { clientDataJSON: base64UrlEncode('{}'), authenticatorData: base64UrlEncode(Buffer.alloc(37)),
      signature: base64UrlEncode('signature'), userHandle: base64UrlEncode(Buffer.alloc(32)) },
  });

  it('copies public extension properties without retaining caller-owned references', () => {
    const input = response();
    const result = validateCredentialResponse(input, 'authentication');
    input.clientExtensionResults.credProps.rk = false;
    input.response.signature = 'changed';
    assert.equal(result.clientExtensionResults.credProps.rk, true);
    assert.equal(result.response.signature, base64UrlEncode('signature'));
  });

  it('accepts null user handles only with the explicit legacy allowance', () => {
    const input = response();
    input.response.userHandle = null;
    assert.throws(() => validateCredentialResponse(input, 'authentication'), { code: 'invalid_credential' });
    assert.equal(validateCredentialResponse(input, 'authentication', { allowNullUserHandle: true }).response.userHandle, null);
    input.response.userHandle = '';
    assert.throws(() => validateCredentialResponse(input, 'authentication', { allowNullUserHandle: true }), { code: 'invalid_credential' });
  });

  it('requires exactly 32 user-handle bytes', () => {
    for (const size of [31, 33]) {
      const input = response();
      input.response.userHandle = base64UrlEncode(Buffer.alloc(size));
      assert.throws(() => validateCredentialResponse(input, 'authentication'), { code: 'invalid_credential' });
    }
  });

  for (const extension of ['prf', 'largeBlob', 'unknown']) {
    it(`rejects ${extension} output before it can be forwarded to the verifier`, () => {
      const input = response();
      input.clientExtensionResults[extension] = {};
      assert.throws(() => validateCredentialResponse(input, 'authentication'), { code: 'invalid_credential' });
    });
  }
});
