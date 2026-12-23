import { x25519 } from '@noble/curves/ed25519';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { describe, expect, it, vi } from 'vitest';

import { agreeIrohaConnectKeys } from '@extension-base/services/iroha-connect-service/wire';

// Every secret the key agreement makes on the way to the session's two direction keys.
const secrets = vi.hoisted(() => new Map<string, Uint8Array[]>());
const record = vi.hoisted(() => (name: string, bytes: Uint8Array) => {
  secrets.set(name, [...(secrets.get(name) ?? []), bytes]);

  return bytes;
});

vi.mock('@noble/hashes/hkdf', async (importOriginal) => {
  const real = await importOriginal<typeof import('@noble/hashes/hkdf')>();
  const extract: typeof real.extract = (hash, secret, salt) => record('extracted key', real.extract(hash, secret, salt));

  return {
    ...real,
    extract,
    // As in the library: the extracted key never leaves `hkdf`, and nothing wipes it there.
    hkdf: ((hash, secret, salt, info, length) => real.expand(hash, extract(hash, secret, salt), info, length)) as typeof real.hkdf,
  };
});

vi.mock('@noble/post-quantum/ml-kem.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@noble/post-quantum/ml-kem.js')>();
  const encapsulate = (publicKey: Uint8Array, entropy?: Uint8Array) => {
    const result = real.ml_kem768.encapsulate(publicKey, entropy);
    record('shared secret', result.sharedSecret);

    return result;
  };

  return { ...real, ml_kem768: { ...real.ml_kem768, encapsulate } };
});

vi.mock('@noble/curves/ed25519', async (importOriginal) => {
  const real = await importOriginal<typeof import('@noble/curves/ed25519')>();

  return {
    ...real,
    x25519: {
      ...real.x25519,
      getSharedSecret: (...input: Parameters<typeof real.x25519.getSharedSecret>) =>
        record('shared secret', real.x25519.getSharedSecret(...input)),
      utils: {
        ...real.x25519.utils,
        randomPrivateKey: () => record('private key', real.x25519.utils.randomPrivateKey()),
      },
    },
  };
});

describe('Iroha Connect pairing secrets', () => {
  it.each([
    ['x25519', x25519.getPublicKey(new Uint8Array(32).fill(1)), ['private key', 'shared secret', 'extracted key']],
    ['ml-kem-768', ml_kem768.keygen(new Uint8Array(64).fill(1)).publicKey, ['shared secret', 'extracted key']],
  ] as const)('leaves none behind after %s', (kem, appPublicKey, made) => {
    secrets.clear();
    const { keys } = agreeIrohaConnectKeys({ kem, appPublicKey, sidBytes: new Uint8Array(32).fill(2) });

    expect([...secrets.keys()].sort()).toEqual([...made].sort());
    for (const [name, values] of secrets) {
      for (const value of values) expect(Buffer.from(value).toString('hex'), name).toBe('00'.repeat(value.length));
    }
    // The session takes these two and wipes them when it ends.
    for (const key of [keys.appKey, keys.walletKey]) expect(key.some((byte) => byte !== 0)).toBe(true);
  });
});
