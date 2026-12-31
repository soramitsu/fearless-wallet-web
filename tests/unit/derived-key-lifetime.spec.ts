import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveCompatibleTonKeyPair, deriveTonAccount, deriveTonImportCandidates, deriveTonImportChoice } from '@/util/tonKeyring';
import { deriveSolanaAccount, signSolanaMessage } from '@/util/solanaKeyring';

// Retain references at SDK boundaries so a test can inspect the actual buffers after every exit.
const trace = vi.hoisted(() => ({
  seeds: [] as Uint8Array[],
  secrets: [] as Uint8Array[],
  fail: '',
  nativeCalls: 0,
}));

vi.mock('bip39', () => ({
  validateMnemonic: () => true,
  mnemonicToSeedSync: () => {
    const seed = Buffer.alloc(64, 31);
    trace.seeds.push(seed);
    return seed;
  },
}));

function makePair(id: number) {
  const secretKey = new Uint8Array(64).fill(id + 10);
  trace.secrets.push(secretKey);
  return { secretKey, publicKey: new Uint8Array(32).fill(id) };
}

function derive(seed: Uint8Array) {
  trace.seeds.push(seed);
  if (trace.fail === 'pair') throw new Error('pair');
  return makePair(1);
}

vi.mock('@ton/crypto', async (load) => ({
  ...(await load<typeof import('@ton/crypto')>()),
  keyPairFromSeed: (seed: Uint8Array) => derive(seed),
}));

vi.mock('@polkadot/util-crypto', async (load) => ({
  ...(await load<typeof import('@polkadot/util-crypto')>()),
  ed25519PairFromSeed: (seed: Uint8Array) => derive(seed),
  ed25519Sign: () => {
    if (trace.fail === 'sign') throw new Error('sign');
    return new Uint8Array(64).fill(21);
  },
}));

vi.mock('tonweb-mnemonic', () => ({
  validateMnemonic: async () => true,
  mnemonicToKeyPair: async () => {
    trace.nativeCalls++;
    if (trace.fail === 'typed' && trace.nativeCalls === 2) throw new Error('typed');
    return makePair(trace.fail === 'duplicate' ? 1 : trace.nativeCalls + 1);
  },
}));

const mnemonic = 'Fixture Phrase';
const cleared = (bytes: Uint8Array) => bytes.every((b) => b === 0);
function expectCleanup() {
  expect(trace.seeds.length).toBeGreaterThan(0);
  expect(trace.seeds.every(cleared)).toBe(true);
  expect(trace.secrets.every(cleared)).toBe(true);
}

describe('lifetime of derived keys', () => {
  beforeEach(() => {
    trace.seeds = [];
    trace.secrets = [];
    trace.nativeCalls = 0;
    trace.fail = '';
  });

  it.each([deriveTonAccount, deriveSolanaAccount])('returns public account fields only with %s', (deriveAccount) => {
    const account = deriveAccount({ mnemonic });
    for (const key of ['secretKey', 'privateSeedHex', 'secretKeyHex']) expect(account).not.toHaveProperty(key);
    expect(account.publicKey).toEqual(new Uint8Array(32).fill(1));
    expectCleanup();
  });

  it.each([deriveTonAccount, deriveSolanaAccount])('cleans failed derivations with %s', (deriveAccount) => {
    expect(() => deriveAccount({ mnemonic, path: 'bad' })).toThrow();
    expectCleanup();
    trace.fail = 'pair';
    expect(() => deriveAccount({ mnemonic })).toThrow('pair');
    expectCleanup();
  });

  it('passes only a mutable signing pair to the TON signer', async () => {
    const pair = await deriveCompatibleTonKeyPair(mnemonic.split(' '));
    try {
      expect(Reflect.ownKeys(pair).sort()).toEqual(['publicKey', 'secretKey']);
      expect(pair.secretKey).toEqual(new Uint8Array(64).fill(11));
      expect(trace.seeds.every(cleared)).toBe(true);
    } finally {
      pair.secretKey.fill(0);
    }
    expectCleanup();
  });

  it('clears the native pair if reading the expected public key throws', async () => {
    const expected = new Proxy(new Uint8Array(32), { get() { throw new Error('comparison'); } });
    await expect(deriveCompatibleTonKeyPair(mnemonic.split(' '), expected, 'native')).rejects.toThrow('comparison');
    expect(trace.secrets).toHaveLength(1);
    expect(trace.secrets.every(cleared)).toBe(true);
  });

  it('keeps the original text only for the verified as-typed choice', async () => {
    const candidates = await deriveTonImportCandidates(mnemonic);
    expect(candidates.map((item) => item.derivation)).toEqual(['universal', 'native', 'as-typed']);
    for (const row of candidates) expect(Reflect.ownKeys(row).sort()).toEqual(['address', 'derivation', 'publicKey']);
    expectCleanup();
    trace.nativeCalls = 0;
    const chosen = await deriveTonImportChoice(mnemonic, candidates[2]);
    expect(chosen.phrase).toBe(mnemonic);
    expect(chosen).not.toHaveProperty('secretKey');
    expectCleanup();
  });

  it('clears duplicated and abandoned import pairs', async () => {
    trace.fail = 'duplicate';
    expect(await deriveTonImportCandidates(mnemonic)).toHaveLength(1);
    expectCleanup();
    trace.nativeCalls = 0;
    trace.fail = 'typed';
    await expect(deriveTonImportCandidates(mnemonic)).rejects.toThrow('typed');
    expectCleanup();
  });

  it('clears the Solana pair after signing, validation failure and signing failure', () => {
    const signature = signSolanaMessage({ mnemonic, message: 'sample' });
    expect(signature.signature).toEqual(new Uint8Array(64).fill(21));
    expectCleanup();
    expect(() => signSolanaMessage({ mnemonic, message: '' })).toThrow();
    expectCleanup();
    trace.fail = 'sign';
    expect(() => signSolanaMessage({ mnemonic, message: 'sample' })).toThrow('sign');
    expectCleanup();
  });
});
