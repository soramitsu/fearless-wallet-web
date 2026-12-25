import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { getNativeBinding } from '@/util/irohaSdkBrowserBinding';
import { getNativeBinding as getNativeBindingV5 } from '@/util/irohaSdkBrowserBindingV5';
import { encodeIrohaI105Address, getIrohaCanonicalHex } from '@/util/iroha';
import { irohaSdk } from '@/util/irohaSdk';
import {
  addIrohaQuantities,
  canonicalizeIrohaQuantity,
  compareIrohaQuantities,
  getIrohaQuantityScale,
  multiplyIrohaQuantity,
} from '@/util/irohaQuantity';
import { IROHA_TRANSACTION_WIRES, UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';

// SORA Nexus as it will be on data model 5; Taira as it is pinned.
vi.mock('@/consts/universalWallet', async (importOriginal) =>
  (await import('../helpers/irohaDataModel5')).onDataModel5(await importOriginal(), 'nexus'));

type Address = { i105: string; canonicalHex: string };
type Account = Address & { publicKeyHex: string; retired?: Address };
const fixture = JSON.parse(readFileSync(resolve(__dirname, '../../docs/universal-wallet-v2-vectors.json'), 'utf8')) as {
  vectors: Array<{ expected: { iroha: Record<'nexus' | 'taira', Account> } }>;
};

const [SENDER, RECIPIENT] = fixture.vectors.map(({ expected: { iroha: { nexus, taira } } }): Record<'nexus' | 'taira', Account> => ({
  taira,
  nexus: {
    publicKeyHex: nexus.publicKeyHex,
    canonicalHex: getIrohaCanonicalHex(nexus.publicKeyHex, 5),
    i105: encodeIrohaI105Address(nexus.publicKeyHex, 'nexus', 5),
    retired: nexus,
  },
}));
const NETWORKS = [
  { network: 'taira', other: 'nexus', binding: getNativeBinding() },
  { network: 'nexus', other: 'taira', binding: getNativeBindingV5() },
] as const;
const hex = (value: Uint8Array) => `0x${Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;

describe.each(NETWORKS)('Iroha SDK browser address binding of $network', ({ network, other, binding }) => {
  const profile = UNIVERSAL_WALLET_IROHA_NETWORKS[network];
  const { chainDiscriminant: prefix, transactionWire } = profile;
  const account = SENDER[network];

  it('parses and renders the cross-client I105 vectors byte-for-byte', () => {
    const parsed = binding.accountAddressParseEncoded(account.i105, prefix);

    expect(parsed.networkPrefix).toBe(prefix);
    expect(hex(parsed.canonicalBytes)).toBe(account.canonicalHex);
    expect(getIrohaCanonicalHex(account.publicKeyHex, transactionWire.dataModelVersion)).toBe(account.canonicalHex);
    expect(binding.accountAddressRender(parsed.canonicalBytes, prefix)).toEqual({ canonicalHex: account.canonicalHex, i105: account.i105 });
  });

  it('reports SDK-style error codes for foreign prefixes and malformed literals', () => {
    expect(() => binding.accountAddressParseEncoded(SENDER[other].i105, prefix)).toThrow(/^UNEXPECTED_NETWORK_PREFIX: /u);
    expect(() => binding.accountAddressParseEncoded(`${account.i105}x`)).toThrow(/^[A-Z_]+: /u);
    expect(Object.isFrozen(binding)).toBe(true);
  });

  it('refuses an account of the other data model, whatever its prefix', () => {
    const foreign = Uint8Array.from(SENDER[other].canonicalHex.slice(2).match(/../gu)!, (byte) => Number.parseInt(byte, 16));

    expect(() => binding.accountAddressRender(foreign, prefix)).toThrow(/^[A-Z_]+: /u);
    if (account.retired) expect(() => binding.accountAddressParseEncoded(account.retired!.i105, prefix)).toThrow(/^INVALID_NORM_VERSION: /u);
  });

  it('lets the SDK of the network encode only accounts of the network', () => {
    const sdk = irohaSdk(prefix);
    const asset = profile.nativeAsset.id;
    const transfer = (authority: string, destination = RECIPIENT[network].i105) =>
      sdk.buildBrowserTransferPayload({
        networkId: sdk.NetworkId.parse(profile.networkId),
        networkPrefix: prefix,
        authority,
        sourceAssetHoldingId: `${asset}#${authority}`,
        quantity: '1',
        destinationAccountId: destination,
        feePayment: {
          payer: 'authority',
          chargeLimits: [{ kind: 'nexus', assetDefinitionId: asset, maxAmount: '0.01' }],
          gasLimit: null,
        },
        creationTimeMs: 1,
        ttlMs: 60_000,
      });

    expect(transfer(account.i105).byteLength).toBeGreaterThan(0);
    expect(() => transfer(SENDER[other].i105)).toThrow();
    expect(() => transfer(account.i105, RECIPIENT[other].i105)).toThrow();
    if (account.retired) {
      expect(() => transfer(account.retired!.i105)).toThrow();
      expect(() => transfer(account.i105, RECIPIENT[network].retired!.i105)).toThrow();
    }
  });

  it('pins the wire constants to the vendored SDK release', () => {
    const { dataModelVersion, signedTransactionSchemaHash } = transactionWire;
    const sdk = dataModelVersion === 5 ? 'iroha-js-dm5' : 'iroha-js';
    const sdkSource = readFileSync(resolve(__dirname, `../../node_modules/@iroha/${sdk}/dist/smartContractDeployment.js`), 'utf8');

    expect(transactionWire).toBe(IROHA_TRANSACTION_WIRES[dataModelVersion]);
    expect(sdkSource).toContain(`CURRENT_DATA_MODEL_VERSION = ${dataModelVersion};`);
    expect(sdkSource).toContain(`"${signedTransactionSchemaHash}"`);
  });
});

it('has no SDK for an unknown network', () => {
  for (const prefix of [0, 42, 370]) expect(() => irohaSdk(prefix)).toThrow('unsupported_iroha_network');
});

describe('Iroha exact quantities', () => {
  it('adds, multiplies and compares without floating point', () => {
    expect(addIrohaQuantities('0.1', '0.2')).toBe('0.3');
    expect(addIrohaQuantities('0', '0.001', '0.009')).toBe('0.01');
    expect(multiplyIrohaQuantity('0.00005', 180)).toBe('0.009');
    expect(multiplyIrohaQuantity('0.000001', 0)).toBe('0');
    expect(compareIrohaQuantities('12.34', '12.35')).toBe(-1);
    expect(compareIrohaQuantities('1.50', '1.5')).toBe(0);
    expect(canonicalizeIrohaQuantity('12.3400')).toBe('12.34');
    expect(canonicalizeIrohaQuantity('5.000')).toBe('5');
    expect(getIrohaQuantityScale('1.2300')).toBe(2);
  });

  it.each(['', '-1', '1.', '.1', '01', '1e3', ' 1', `1.${'1'.repeat(29)}`])('rejects %j', (value) => {
    expect(() => canonicalizeIrohaQuantity(value)).toThrow('invalid_iroha_quantity');
  });
});
