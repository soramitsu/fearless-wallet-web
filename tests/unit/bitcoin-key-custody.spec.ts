import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deriveBitcoinKey, deriveBitcoinReceiveAddress, getBitcoinReceivePath } from '@/util/bitcoinKeyring';
import { buildBitcoinP2wpkhTransaction, type BitcoinUtxo } from '@/util/bitcoinTransaction';

// Keep references to synthetic buffers so an exception before signing is observable.
function fixture() {
  return {
    fault: '',
    seeds: [] as Uint8Array[],
    nodes: [] as { secret: Uint8Array; publicKey: Uint8Array; wipes: number }[],
    paths: [] as string[],
    encodings: 0,
    signed: [] as Uint8Array[],
  };
}

let trace: ReturnType<typeof fixture>;
const cleared = (bytes: Uint8Array) => bytes.every((byte) => byte === 0);
const params = { mnemonicOrSeed: 'synthetic test input', passphrase: 'fixture' };
const native = getBitcoinReceivePath();
const wrapped = getBitcoinReceivePath('mainnet', 0, 0, 49);

vi.mock('bip39', () => ({
  mnemonicToSeedSync() {
    const seed = Buffer.alloc(64, 7);
    trace.seeds.push(seed);
    return seed;
  },
}));

function hdNode() {
  const node = { secret: new Uint8Array(32).fill(17), publicKey: new Uint8Array(33).fill(2), wipes: 0 };
  trace.nodes.push(node);
  return {
    publicKey: trace.fault === 'missing public' ? null : node.publicKey,
    privateKey: trace.fault === 'missing private' ? null : node.secret,
    wipePrivateData() {
      node.wipes++;
      node.secret.fill(0);
      return this;
    },
  };
}

vi.mock('@scure/bip32', () => ({
  HDKey: {
    fromMasterSeed(seed: Uint8Array) {
      if (seed !== trace.seeds.at(-1) || cleared(seed)) throw new Error('unexpected seed');
      if (trace.fault === 'root') throw new Error('root');
      const root = hdNode();
      return Object.assign(root, {
        derive(path: string) {
          trace.paths.push(path);
          if (trace.fault === 'derive' && trace.paths.length === 2) throw new Error('derive');
          return path === 'm' ? root : hdNode();
        },
      });
    },
  },
}));

function encode(address: string) {
  trace.encodings++;
  if (trace.fault === 'encode' || (trace.fault === 'second encode' && trace.encodings === 2)) {
    throw new Error('encode');
  }
  return address;
}

vi.mock('@scure/base', () => ({
  bech32: { toWords: () => [], encode: () => encode('bc1synthetic') },
  base58: { encode: () => encode('3Synthetic') },
}));

vi.mock('@noble/hashes/sha2', async (load) => {
  const { sha256 } = await load<typeof import('@noble/hashes/sha2')>();
  return {
    sha256(data: Uint8Array) {
      if (trace.fault === 'witness' && trace.encodings === 2) throw new Error('witness');
      if (trace.fault === 'sighash' && trace.signed.length === 1) throw new Error('sighash');
      if (trace.fault === 'txid' && trace.signed.length === 3) throw new Error('txid');
      return sha256(data);
    },
  };
});

vi.mock('tiny-secp256k1', () => ({
  sign(_digest: Uint8Array, key: Uint8Array) {
    if (key.length !== 32 || !key.every((byte) => byte === 17)) throw new Error('unavailable signing key');
    trace.signed.push(key);
    if (trace.signed.length === 2) {
      if (trace.fault === 'sign') throw new Error('sign');
      if (trace.fault === 'malformed') return new Uint8Array(63);
    }
    return new Uint8Array(64).fill(1);
  },
}));

// Observe only copies of HD private buffers, including those never returned by
// deriveBitcoinKey or passed to the signer. Leave the native copy operation intact.
const observeCopies = () => vi.spyOn(Uint8Array, 'from');
let from: ReturnType<typeof observeCopies>;
function copies(): Uint8Array[] {
  return from.mock.calls.flatMap(([source], i) => {
    const result = from.mock.results[i];
    return result.type === 'return' && trace.nodes.some(({ secret }) => source === secret) ? [result.value] : [];
  });
}

beforeEach(() => {
  trace = fixture();
  from = observeCopies();
});

afterEach(() => {
  for (const bytes of copies()) bytes.fill(0);
  from.mockRestore();
});

function expectReleased(seeds: number, nodes: number, owned: number, signs = 0) {
  const keys = copies();
  expect(trace.seeds.length).toBe(seeds);
  expect(trace.seeds.every(cleared)).toBe(true);
  expect(trace.nodes.length).toBe(nodes);
  expect(trace.nodes.every((n) => n.wipes === 1 && cleared(n.secret))).toBe(true);
  expect(trace.nodes.every((n) => n.publicKey.every((byte) => byte === 2))).toBe(true);
  expect(keys.length).toBe(owned);
  expect(new Set(keys).size).toBe(owned);
  expect(keys.every(cleared)).toBe(true);
  expect(trace.signed.length).toBe(signs);
  expect(trace.signed.every((key, i) => key === keys[i])).toBe(true);
}

describe('Bitcoin key custody', () => {
  it.each([native, wrapped, 'm'])('hands off one independent key and wipes each HD node once for %s', (path) => {
    const key = deriveBitcoinKey({ ...params, path });
    try {
      expect(key.privateKey === copies()[0]).toBe(true);
      expect(key.privateKey.length).toBe(32);
      expect(key.privateKey.every((byte) => byte === 17)).toBe(true);
      expect(key.publicKey.every((byte) => byte === 2)).toBe(true);
      expect(trace.nodes.every((n) => n.secret.buffer !== key.privateKey.buffer)).toBe(true);
      expect(trace.nodes.every((n) => cleared(n.secret))).toBe(true);
    } finally {
      key.privateKey.fill(0);
    }
    expectReleased(1, path === 'm' ? 1 : 2, 1);
  });

  it.each([
    ['root', 'root', 0],
    ['missing public', 'Unable to derive Bitcoin public key', 2],
    ['missing private', 'Unable to derive Bitcoin private key', 2],
  ] as const)('releases the seed and any nodes on %s failure', (fault, message, nodes) => {
    trace.fault = fault;
    expect(() => deriveBitcoinKey(params)).toThrow(message);
    expectReleased(1, nodes, 0);
  });

  it.each([native, wrapped])('releases the receive key on success and encoding failure for %s', (path) => {
    expect(deriveBitcoinReceiveAddress({ ...params, path })).toBe(path === native ? 'bc1synthetic' : '3Synthetic');
    expectReleased(1, 2, 1);
    trace.fault = 'encode';
    expect(() => deriveBitcoinReceiveAddress({ ...params, path })).toThrow('encode');
    expectReleased(2, 4, 2);
  });
});

function build(second: Partial<BitcoinUtxo> = {}) {
  const inputs = [native, native, wrapped].map((derivationPath, vout) => ({
    address: derivationPath === native ? 'bc1synthetic' : '3Synthetic',
    derivationPath,
    txid: '11'.repeat(32),
    vout,
    value: 1000,
    ...(vout === 1 ? second : {}),
  }));
  return buildBitcoinP2wpkhTransaction({
    ...params,
    inputs,
    feeSat: 500,
    // Synthetic zero witness program.
    outputs: [{ address: 'bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq9e75rs', value: 2500 }],
  });
}

describe('Bitcoin transaction signing keys', () => {
  it('signs repeated paths with separate copies and clears all inputs on return', () => {
    const result = build();
    expect(result.txid).toMatch(/^[0-9a-f]{64}$/u);
    expect(result.fee).toBe(500);
    expect(trace.paths).toEqual([native, native, wrapped]);
    expectReleased(3, 6, 3, 3);
  });

  it('rejects duplicate inputs before acquiring any key', () => {
    expect(() => build({ vout: 0 })).toThrow('duplicate_utxo');
    expectReleased(0, 0, 0);
  });

  it.each([
    [{ address: 'mismatch' }, 'utxo_address_mismatch'],
    [{ scriptPubKey: '00' }, 'utxo_script_mismatch'],
  ] as const)('releases both keys when input binding fails with %s', (second, message) => {
    expect(() => build(second)).toThrow(message);
    expectReleased(2, 4, 2);
  });

  it.each([
    ['derive', 'derive', 2, 3, 1, 0],
    ['second encode', 'encode', 2, 4, 2, 0],
    ['witness', 'witness', 2, 4, 2, 0],
    ['sighash', 'sighash', 3, 6, 3, 1],
    ['sign', 'sign', 3, 6, 3, 2],
    ['malformed', 'invalid_signature', 3, 6, 3, 2],
    ['txid', 'txid', 3, 6, 3, 3],
  ] as const)('releases all acquired keys on %s failure', (fault, message, seeds, nodes, keys, signs) => {
    trace.fault = fault;
    expect(() => build()).toThrow(message);
    expectReleased(seeds, nodes, keys, signs);
  });
});
