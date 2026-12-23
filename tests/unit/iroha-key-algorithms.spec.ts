import { createHash } from 'node:crypto';
import { browserSignedTransactionHashHex } from '@iroha/iroha-js-dm5/transaction-codec';
import { browserIrohaTransferCodec } from '@extension-base/api/iroha/productionTransferCodec';
import { deriveIrohaAddress } from '@/util/irohaKeyring';
import {
  encodeIrohaI105Address, getIrohaCanonicalHex, irohaAccountHasKey, irohaKeyAlgorithm, parseIrohaI105Address, type IrohaKeyAlgorithm,
} from '@/util/iroha';
import { getNativeBinding } from '@/util/irohaSdkBrowserBinding';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';

const mnemonic = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const taira = UNIVERSAL_WALLET_IROHA_NETWORKS.taira;

// From a standalone BIP39 + BIP32 / SLIP-0010 derivation and the upstream SDK at 0326eeb006.
const vectors = [
  ['ed25519', '02000120', '029dd94ebe582974c333651340fc3979dde8acfc693893b54a5d7634b91de2e0'],
  ['secp256k1', '02000421', 'b704d877b6fbd82aa359b8c8a475415c3dbd97b5f9cd202cb97b795554fb5073'],
  ['ml-dsa', '02020207a0', 'fed18e26c4466d2c0a967cffa4bac592b2c44f50608687f708c872c19ea48ffb'],
  ['ml-dsa-87', '0202100a20', '3ff576586bed51cba27091afa7d999ab5a9a7f1160a34031a22a4e3b124b0e0d'],
] as const;

describe('Nexus signing keys', () => {
  it.each(vectors)('restores %s on both networks and signs a transfer offline', async (algorithm, prefix, expected) => {
    const key = deriveIrohaAddress({ mnemonic, algorithm });
    const nexus = encodeIrohaI105Address(key.publicKeyHex, 'nexus');
    const digest = createHash('sha256').update(Buffer.from(key.publicKeyHex, 'hex')).digest('hex');

    expect(digest).toBe(expected);
    expect(getIrohaCanonicalHex(key.publicKeyHex, 4)).toBe('0x' + prefix + key.publicKeyHex);
    expect(key.canonicalHex).toBe(getIrohaCanonicalHex(key.publicKeyHex, 5));
    expect(irohaKeyAlgorithm(key.publicKeyHex)).toBe(algorithm);
    expect(parseIrohaI105Address(nexus, 'nexus').publicKeyHex).toBe(key.publicKeyHex);
    expect(parseIrohaI105Address(key.address, 'taira').algorithm).toBe(algorithm);
    expect(parseIrohaI105Address(key.address, 'taira').publicKeyHex).toBeUndefined();
    expect(irohaAccountHasKey(key.address, key.publicKeyHex, 'taira')).toBe(true);
    expect(() => parseIrohaI105Address(nexus, 'taira')).toThrow('ERR_UNEXPECTED_NETWORK_PREFIX');
    expect(deriveIrohaAddress({ mnemonic, algorithm, passphrase: 'different' }).address).not.toBe(key.address);

    const transfer = {
      amount: '0.5',
      authority: key.address,
      creationTimeMs: 1797033600000,
      derivationPath: key.derivationPath,
      destinationAccountId: deriveIrohaAddress({ mnemonic, passphrase: 'recipient' }).address,
      feeAssetDefinitionId: taira.nativeAsset.id,
      maxFee: '0.01',
      mnemonicOrSeed: mnemonic,
      networkId: taira.networkId,
      networkPrefix: taira.chainDiscriminant,
      signingPublicKeyHex: key.publicKeyHex,
      sourceAssetId: taira.nativeAsset.id + '#' + key.address,
      ttlMs: 60_000,
    };
    const result = await browserIrohaTransferCodec.buildAndSignTransfer(transfer);

    expect(browserSignedTransactionHashHex(result.signedTransaction, transfer.networkPrefix)).toBe(result.signedTransactionHashHex);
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
