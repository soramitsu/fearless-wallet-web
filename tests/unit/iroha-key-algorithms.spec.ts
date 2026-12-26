import { createHash } from 'node:crypto';
import { browserSignedTransactionHashHex as hashV4 } from '@iroha/iroha-js/transaction-codec';
import { browserSignedTransactionHashHex as hashV5 } from '@iroha/iroha-js-dm5/transaction-codec';
import { browserIrohaTransferCodec } from '@extension-base/api/iroha/productionTransferCodec';
import { deriveIrohaAddress } from '@/util/irohaKeyring';
import {
  encodeIrohaI105Address, getIrohaCanonicalHex, irohaAccountHasKey, irohaKeyAlgorithm, parseIrohaI105Address, type IrohaKeyAlgorithm,
} from '@/util/iroha';
import { getNativeBinding } from '@/util/irohaSdkBrowserBinding';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';

// SORA Nexus as it will be on data model 5; Taira as it is pinned.
vi.mock('@/consts/universalWallet', async (importOriginal) =>
  (await import('../helpers/irohaDataModel5')).onDataModel5(await importOriginal(), 'nexus'));

const mnemonic = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

// From a standalone BIP39 + BIP32 / SLIP-0010 derivation and the upstream SDK at 0326eeb006.
const vectors = [
  ['ed25519', '02000120', '029dd94ebe582974c333651340fc3979dde8acfc693893b54a5d7634b91de2e0'],
  ['secp256k1', '02000421', 'b704d877b6fbd82aa359b8c8a475415c3dbd97b5f9cd202cb97b795554fb5073'],
  ['ml-dsa', '02020207a0', 'fed18e26c4466d2c0a967cffa4bac592b2c44f50608687f708c872c19ea48ffb'],
  ['ml-dsa-87', '0202100a20', '3ff576586bed51cba27091afa7d999ab5a9a7f1160a34031a22a4e3b124b0e0d'],
] as const;

describe('Nexus signing keys', () => {
  const cases = (['taira', 'nexus'] as const).flatMap((network) => vectors.map((vector) => [network, ...vector] as const));

  it.each(cases)('restores on %s a key of %s and signs a transfer offline', async (network, algorithm, prefix, expected) => {
    const profile = UNIVERSAL_WALLET_IROHA_NETWORKS[network];
    const other = network === 'taira' ? 'nexus' : 'taira';
    const { dataModelVersion } = profile.transactionWire;
    const key = deriveIrohaAddress({ mnemonic, algorithm, network });
    const digest = createHash('sha256').update(Buffer.from(key.publicKeyHex, 'hex')).digest('hex');

    expect(digest).toBe(expected);
    expect(getIrohaCanonicalHex(key.publicKeyHex, 4)).toBe('0x' + prefix + key.publicKeyHex);
    expect(dataModelVersion).toBe(network === 'taira' ? 4 : 5);
    expect(key.canonicalHex).toBe(getIrohaCanonicalHex(key.publicKeyHex, dataModelVersion));
    expect(irohaKeyAlgorithm(key.publicKeyHex)).toBe(algorithm);
    expect(parseIrohaI105Address(key.address, network).algorithm).toBe(algorithm);
    // Only an address of data model 4 holds the key.
    expect(parseIrohaI105Address(key.address, network).publicKeyHex).toBe(dataModelVersion === 4 ? key.publicKeyHex : undefined);
    expect(irohaAccountHasKey(key.address, key.publicKeyHex, network)).toBe(true);
    expect(() => parseIrohaI105Address(key.address, other)).toThrow('ERR_UNEXPECTED_NETWORK_PREFIX');
    expect(deriveIrohaAddress({ mnemonic, algorithm, network, passphrase: 'different' }).address).not.toBe(key.address);

    const transfer = {
      amount: '0.5',
      authority: key.address,
      creationTimeMs: 1797033600000,
      derivationPath: key.derivationPath,
      destinationAccountId: deriveIrohaAddress({ mnemonic, network, passphrase: 'recipient' }).address,
      feeAssetDefinitionId: profile.nativeAsset.id,
      maxFee: '0.01',
      mnemonicOrSeed: mnemonic,
      networkId: profile.networkId,
      networkPrefix: profile.chainDiscriminant,
      signingPublicKeyHex: key.publicKeyHex,
      sourceAssetId: profile.nativeAsset.id + '#' + key.address,
      ttlMs: 60_000,
    };
    const result = await browserIrohaTransferCodec.buildAndSignTransfer(transfer);

    const hash = dataModelVersion === 5 ? hashV5 : hashV4;
    expect(hash(result.signedTransaction, transfer.networkPrefix)).toBe(result.signedTransactionHashHex);
    await expect(browserIrohaTransferCodec.buildAndSignTransfer({ ...transfer, passphrase: 'wrong' })).rejects.toThrow(
      'iroha_signing_key_mismatch'
    );
  });

  it('rejects ambiguous keys and invalid curve points before using an address', () => {
    const binding = getNativeBinding();

    for (const key of ['ff'.repeat(31), '02' + 'ff'.repeat(32), '00'.repeat(1952), '00'.repeat(2592)]) {
      expect(() => irohaKeyAlgorithm(key)).toThrow();
      expect(() => encodeIrohaI105Address(key, 'taira')).toThrow();
    }
    const malformed = Buffer.from('0202020a20' + '01'.repeat(2592), 'hex');

    expect(() => binding.accountAddressRender(malformed, 369)).toThrow(/INVALID_LENGTH/);
    expect(() => deriveIrohaAddress({ mnemonic, algorithm: 'invalid' as IrohaKeyAlgorithm })).toThrow();
    expect(() => deriveIrohaAddress({ mnemonic, algorithm: 'secp256k1', path: "m/44'/617'/0'/0" })).toThrow();
  });
});
