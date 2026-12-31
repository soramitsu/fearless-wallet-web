import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { cryptoWaitReady } from '@polkadot/util-crypto';
import { Keyring } from '@subwallet/keyring/keyring';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { keyringLockWipePlugin, wipeKeyringPairOnLock } from '../../scripts/keyring-lock-wipe.mjs';
import type { KeypairType } from '@subwallet/keyring/types';

// Every secret key and entropy array a pair decrypts, to check what its lock leaves in memory.
const decrypted = vi.hoisted(() => ({ arrays: [] as Uint8Array[] }));
vi.mock('@subwallet/keyring/pair/decode', async (original) => {
  const actual = await original<typeof import('@subwallet/keyring/pair/decode')>();
  return { ...actual, decodePair: (...args: Parameters<typeof actual.decodePair>) => {
    const decoded = actual.decodePair(...args);
    for (const bytes of [decoded.secretKey, decoded.entropy]) if (bytes?.length) decrypted.arrays.push(bytes);
    return decoded;
  } };
});

const PASSWORD = 'Public lock wipe fixture password';
const PHRASE = 'bottom drive obey lake curtain smoke basket hold race lonely fit walk';
const nodeModules = path.resolve(__dirname, '../../node_modules');
const INSTALLED_PAIRS = globSync('**/@subwallet/keyring/{pair,cjs/pair}/index.js', { cwd: nodeModules }).sort();
const zero = (arrays: Uint8Array[]) => arrays.every((bytes) => bytes.every((byte) => byte === 0));

beforeAll(async () => {
  await cryptoWaitReady();
});

describe('keyring pair lock wipe', () => {
  it('rewrites every installed pair module, as an ES module and as CommonJS', () => {
    expect(INSTALLED_PAIRS).toEqual(expect.arrayContaining(['@subwallet/keyring/pair/index.js', '@subwallet/keyring/cjs/pair/index.js']));
    const plugin = keyringLockWipePlugin();
    for (const file of INSTALLED_PAIRS) {
      const id = path.join(nodeModules, file);
      const code = plugin.transform(readFileSync(id, 'utf8'), id)?.code ?? '';
      expect(code).toContain('lock: () => {\n      fearlessWipe();\n    }');
      expect(code).toContain('return fearlessEntropyKnown;');
      expect(code.match(/secretKey = new Uint8Array\(\);/gu)).toHaveLength(1);
      // The CommonJS module still compiles (the ES module is the one the tests and builds load).
      if (file.includes('/cjs/')) expect(() => new Function('exports', 'require', 'module', code)).not.toThrow();
    }
  });

  it('fails the build on a pair module of another shape or another copy of the pair code', () => {
    const plugin = keyringLockWipePlugin();
    const pair = path.join(nodeModules, '@subwallet/keyring/pair/index.js');
    const original = readFileSync(pair, 'utf8');
    expect(() => plugin.transform('export const changed = true;', pair)).toThrow('Unexpected @subwallet/keyring pair module');
    expect(() => wipeKeyringPairOnLock(original.replace('return !!entropy;', 'return entropy;'), pair)).toThrow();
    expect(() => wipeKeyringPairOnLock(`${original}\nconst clear = () => { secretKey = new Uint8Array(); };`, pair)).toThrow();
    const bundle = path.join(nodeModules, '@subwallet/keyring/bundle-subwallet-keyring.js');
    expect(() => plugin.transform(readFileSync(bundle, 'utf8'), bundle)).toThrow('locking would not clear');
    expect(plugin.transform(original, path.join(nodeModules, '@polkadot/keyring/pair/index.js'))).toBeNull();
    expect(plugin.transform('export {};', path.join(nodeModules, '@subwallet/keyring/keyring.js'))).toBeNull();
  });

  // The wallet keeps these key types in keyring pairs: 64-byte Substrate secrets kept as decrypted, and 32-byte ECDSA
  // and Ethereum secrets expanded from the decrypted seed.
  it.each<KeypairType>(['sr25519', 'ed25519', 'ecdsa', 'ethereum'])(
    'zeroes an %s key when it locks and opens it again', (type) => {
      const keyring = new Keyring({ type: 'sr25519' });
      const created = keyring.createFromUri(PHRASE, {}, type);
      const json = created.toJson(PASSWORD);
      created.lock();
      const pair = keyring.createFromJson(json);
      const message = new TextEncoder().encode('Public lock wipe fixture message');

      decrypted.arrays = [];
      pair.decodePkcs8(PASSWORD);
      const address = pair.address;
      expect(pair.isLocked).toBe(false);
      expect(pair.haveEntropy).toBe(true);
      expect(decrypted.arrays.length).toBeGreaterThan(0);
      expect(zero(decrypted.arrays)).toBe(false);

      pair.lock();
      expect(pair.isLocked).toBe(true);
      expect(zero(decrypted.arrays)).toBe(true);
      expect(pair.haveEntropy).toBe(true);
      expect(pair.address).toBe(address);

      decrypted.arrays = [];
      expect(pair.exportMnemonic(PASSWORD)).toBe(PHRASE);
      if (type !== 'ethereum') expect(pair.verify(message, pair.sign(message), pair.publicKey)).toBe(true);
      pair.lock();
      expect(zero(decrypted.arrays)).toBe(true);
    }
  );
});
