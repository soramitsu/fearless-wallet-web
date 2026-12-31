import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  encodeIrohaI105Address,
  encodeIrohaI105CanonicalHex,
  getIrohaCanonicalHex,
  irohaAccountHasKey,
  irohaAccountIdDigest,
  irohaAddressFormat,
  irohaAddressPublicKey,
  IrohaAddressError,
  isIrohaI105Address,
  parseIrohaAccountId,
  parseIrohaAccountIdHex,
  parseIrohaI105Address,
  resolveIrohaAddress,
  retiredIrohaAddress,
} from '@/util/iroha';

type Controller = { kind: string; algorithm: string; curve_id: number; public_key_hex: string };
type Positive = {
  case_id: string;
  class: 'single' | 'multisig' | 'protocol';
  controller?: Controller;
  canonical_hex: string;
  id_hex: string;
  i105: { sora: string; test: string };
  i105_chars: number;
  preimage_hex: string;
};
type Negative = {
  case_id: string;
  layer: 'id_bytes' | 'i105' | 'hex' | 'admission';
  outcome?: 'error' | 'parses';
  expected_error?: string;
  input?: string;
  input_hex?: string;
  chain_discriminant?: number;
  forbidden_id_hex?: string;
  parsed?: { class: string; curve_id: number };
};

// Taira as it will be on data model 5, as the ledger of 22 December 2026 was; SORA Nexus as it is pinned.
vi.mock('@/consts/universalWallet', async (importOriginal) =>
  (await import('../helpers/irohaDataModel5')).onDataModel5(await importOriginal(), 'taira'));

// hyperledger-iroha/iroha fixtures/account/id_commitment_vectors.json, copied byte for byte.
const vectors = JSON.parse(
  readFileSync(resolve(__dirname, '../fixtures/iroha/account-id-commitment-vectors.json'), 'utf8')
) as {
  commitment: { check_values: Array<{ digest_hex: string; digest_len: number; input_hex: string }> };
  positive: Positive[];
  negative: Negative[];
};

// An account of the Taira ledger of 22 December 2026 and its recorded key, read from GET /v1/accounts the next day.
const LIVE_TAIRA_ACCOUNT = {
  address: 'testQﾏｽjｺaｲヰ3ﾘYJzySdｴｺﾇﾒｸKjｱﾐﾄｼfkｴﾃcMSuiVヰ3jAAｼﾑﾀﾊｦDPﾀmykﾏNｳｸusLCCHMY',
  publicKeyHex: '28d8e89aedb292a7e5e4b5494122653600f27e9fe8d7ed9eb8800c5b9259b7d2',
};

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
const hexOf = (value: Uint8Array) => Buffer.from(value).toString('hex');
const errorOf = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    if (error instanceof IrohaAddressError) return error.code;
    throw error;
  }

  return 'no error';
};
const WALLET_SUITES = ['ed25519', 'secp256k1', 'ml-dsa', 'ml-dsa-87'];

describe('Iroha account IDs of data model 5', () => {
  it('has every case of the specification', () => {
    expect(vectors.positive.map(({ case_id }) => case_id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `V${index + 1}`)
    );
    expect(vectors.negative).toHaveLength(22);
  });

  it('computes the digest with the protocol personalization', () => {
    const [check] = vectors.commitment.check_values;

    expect(hexOf(irohaAccountIdDigest(bytes(check.input_hex)))).toBe(check.digest_hex);
  });

  it.each(vectors.positive.map((vector) => [vector.case_id, vector] as const))('reproduces %s', (_, vector) => {
    const header = vector.preimage_hex.slice(0, 2);
    const curve = vector.class === 'single' ? vector.id_hex.slice(2, 4) : '00';

    expect(header + curve + hexOf(irohaAccountIdDigest(bytes(vector.preimage_hex)))).toBe(vector.id_hex);
    expect(vector.canonical_hex).toBe(`0x${vector.id_hex}`);
    expect(parseIrohaAccountIdHex(vector.canonical_hex).accountClass).toBe(vector.class);

    for (const [sentinel, network] of [['sora', 753], ['test', 369]] as const) {
      const address = vector.i105[sentinel];

      expect(Array.from(address)).toHaveLength(vector.i105_chars);
      expect(encodeIrohaI105CanonicalHex(vector.canonical_hex, network)).toBe(address);

      const parsed = parseIrohaI105Address(address, network, 5);

      expect(parsed).toMatchObject({ dataModel: 5, accountClass: vector.class, canonicalHex: vector.canonical_hex });
      // Nothing can read a key from the address.
      expect(parsed.publicKeyHex).toBeUndefined();
    }

    const { controller } = vector;

    if (controller?.kind === 'single' && WALLET_SUITES.includes(controller.algorithm)) {
      expect(getIrohaCanonicalHex(controller.public_key_hex, 5)).toBe(vector.canonical_hex);
      expect(encodeIrohaI105Address(controller.public_key_hex, 'taira')).toBe(vector.i105.test);
      expect(encodeIrohaI105Address(controller.public_key_hex, 'nexus', 5)).toBe(vector.i105.sora);
      expect(parseIrohaI105Address(vector.i105.test, 'taira').algorithm).toBe(controller.algorithm);
      expect(irohaAccountHasKey(vector.i105.test, controller.public_key_hex, 'taira')).toBe(true);
    }
  });

  it.each(vectors.negative.map((vector) => [vector.case_id, vector] as const))('handles %s', (id, vector) => {
    const parse = () => {
      if (vector.layer === 'i105') return parseIrohaI105Address(vector.input!, vector.chain_discriminant, 5);
      if (vector.layer === 'hex') return parseIrohaAccountIdHex(vector.input!);

      return parseIrohaAccountId(bytes(vector.input_hex!));
    };

    if (vector.outcome === 'error') return expect(errorOf(parse)).toBe(vector.expected_error);
    if (vector.outcome === 'parses') {
      const parsed = parseIrohaAccountId(bytes(vector.input_hex!));

      expect(parsed.accountClass).toBe(vector.parsed!.class);
      expect(vector.input_hex!.slice(2, 4)).toBe(vector.parsed!.curve_id.toString(16).padStart(2, '0'));
      // N13 and N14 hash a key under another suite's curve: the key does not control the account they name.
      for (const { controller } of vectors.positive) {
        if (controller?.kind !== 'single' || !WALLET_SUITES.includes(controller.algorithm)) continue;
        expect(
          irohaAccountHasKey(encodeIrohaI105CanonicalHex(`0x${vector.input_hex}`, 'taira'), controller.public_key_hex, 'taira')
        ).toBe(false);
      }

      return undefined;
    }

    // The rest are refusals of a node about a transaction's witness; iroha-transaction-witness.spec.ts holds them
    // against what the wallet signs. The wallet never makes the ID that N15 forbids.
    expect(vector.layer).toBe('admission');
    if (vector.forbidden_id_hex) {
      expect(vectors.positive.map(({ id_hex }) => id_hex)).not.toContain(vector.forbidden_id_hex);
    }

    return expect(['N15', 'N16', 'N17', 'N18', 'N19', 'N20']).toContain(id);
  });

  it('reproduces the address of a live Taira account from its key', () => {
    const { address, publicKeyHex } = LIVE_TAIRA_ACCOUNT;

    expect(encodeIrohaI105Address(publicKeyHex, 'taira')).toBe(address);
    expect(parseIrohaI105Address(address, 'taira')).toEqual({
      chainDiscriminant: 369,
      network: 'taira',
      dataModel: 5,
      accountClass: 'single',
      algorithm: 'ed25519',
      canonicalHex: '0x040104a9d5bd5e83192809348457835fdd1381bb36c813f1e3682102e3351217c1766b3f82263ecd0e0cc4e6439fd554a85d',
      i105: address,
    });
    expect(irohaAccountHasKey(address, publicKeyHex, 'taira')).toBe(true);
  });

  it('refuses text the reference decoder refuses before doing work on it', () => {
    expect(errorOf(() => parseIrohaI105Address(`test${'1'.repeat(16_385)}`, 'taira'))).toBe('ERR_DECODE_RESOURCE_LIMIT');
    expect(errorOf(() => parseIrohaI105Address(`test${'1'.repeat(16_384)}`, 'taira'))).toBe('ERR_INVALID_LENGTH');
  });
});

describe('Iroha addresses while the networks use different data models', () => {
  const { publicKeyHex } = LIVE_TAIRA_ACCOUNT;
  const taira = encodeIrohaI105Address(publicKeyHex, 'taira');
  const retiredTaira = encodeIrohaI105Address(publicKeyHex, 'taira', 4);
  const nexus = encodeIrohaI105Address(publicKeyHex, 'nexus');
  const newerNexus = encodeIrohaI105Address(publicKeyHex, 'nexus', 5);

  it('writes and reads each network only in its own format', () => {
    expect(taira).toMatch(/^testQ/u);
    expect(nexus).toMatch(/^sorauﾛ1/u);
    expect(isIrohaI105Address(taira, 'taira')).toBe(true);
    expect(isIrohaI105Address(nexus, 'nexus')).toBe(true);
    expect(errorOf(() => parseIrohaI105Address(retiredTaira, 'taira'))).toBe('ERR_INVALID_NORM_VERSION');
    expect(errorOf(() => parseIrohaI105Address(newerNexus, 'nexus'))).toBe('ERR_INVALID_NORM_VERSION');
    expect(errorOf(() => parseIrohaI105Address(nexus, 'taira'))).toBe('ERR_UNEXPECTED_NETWORK_PREFIX');
    expect(errorOf(() => parseIrohaI105Address(newerNexus, 'taira'))).toBe('ERR_UNEXPECTED_NETWORK_PREFIX');
  });

  it('says how an address relates to the present format of its network', () => {
    expect(irohaAddressFormat(taira, 'taira')).toBe('current');
    expect(irohaAddressFormat(retiredTaira, 'taira')).toBe('retired');
    expect(irohaAddressFormat(nexus, 'nexus')).toBe('current');
    expect(irohaAddressFormat(newerNexus, 'nexus')).toBe('newer');
    expect(irohaAddressFormat(nexus, 'taira')).toBeUndefined();
    expect(irohaAddressFormat(`${retiredTaira.slice(0, -1)}1`, 'taira')).toBeUndefined();
    expect(irohaAddressFormat('not an address', 'taira')).toBeUndefined();
  });

  it('gives a stored wallet its present address and never trusts an old one', () => {
    expect(retiredIrohaAddress(publicKeyHex, 'taira')).toBe(retiredTaira);
    expect(retiredIrohaAddress(publicKeyHex, 'nexus')).toBeUndefined();
    expect(resolveIrohaAddress({ publicKeyHex }, 'taira')).toBe(taira);
    // Wallets saved before the restart hold only the old address. It names their key, so the wallet can move.
    expect(irohaAddressPublicKey(retiredTaira)).toBe(publicKeyHex);
    expect(resolveIrohaAddress({ addresses: [undefined, retiredTaira] }, 'taira')).toBe(taira);
    // An address of one network is never turned into an account of another.
    expect(resolveIrohaAddress({ addresses: [retiredTaira] }, 'nexus')).toBeUndefined();
    expect(resolveIrohaAddress({ addresses: [nexus] }, 'nexus')).toBe(nexus);
    // A new address names no key: it is good for its own network and for no other.
    expect(irohaAddressPublicKey(taira)).toBeUndefined();
    expect(resolveIrohaAddress({ addresses: [taira] }, 'taira')).toBe(taira);
    expect(resolveIrohaAddress({ addresses: [taira] }, 'nexus')).toBeUndefined();
    expect(resolveIrohaAddress({ addresses: ['broken'] }, 'taira')).toBeUndefined();
  });

  it('asks for the data model of a network the wallet does not pin', () => {
    expect(errorOf(() => encodeIrohaI105Address(publicKeyHex, 'dev'))).toBe('ERR_UNKNOWN_DATA_MODEL');
    const dev = encodeIrohaI105Address(publicKeyHex, 'dev', 5);

    expect(errorOf(() => parseIrohaI105Address(dev))).toBe('ERR_UNKNOWN_DATA_MODEL');
    expect(parseIrohaI105Address(dev, 'dev', 5).dataModel).toBe(5);
    expect(irohaAddressFormat(dev, 'dev')).toBeUndefined();
  });
});
