import { createHash } from 'node:crypto';
import { browserIrohaTransferCodec } from '@extension-base/api/iroha/productionTransferCodec';
import vectors from '../../docs/universal-wallet-v2-vectors.json';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';

describe('Native wallet transfer bytes', () => {
  it.each(['taira', 'nexus'] as const)('matches the Apple XOR transfer fixture for %s', async (network) => {
    const [sender, recipient] = vectors.vectors;
    const profile = UNIVERSAL_WALLET_IROHA_NETWORKS[network];
    const source = sender.expected.iroha[network];
    const result = await browserIrohaTransferCodec.buildAndSignTransfer({
      amount: '0.5',
      authority: source.i105,
      creationTimeMs: 1797033600000,
      derivationPath: sender.expected.iroha.derivationPath,
      destinationAccountId: recipient.expected.iroha[network].i105,
      feeAssetDefinitionId: profile.nativeAsset.id,
      maxFee: '0.01',
      mnemonicOrSeed: sender.mnemonic,
      networkId: profile.networkId,
      networkPrefix: source.chainDiscriminant,
      signingPublicKeyHex: source.publicKeyHex,
      sourceAssetId: profile.nativeAsset.id + '#' + source.i105,
      ttlMs: 60000,
    });
    const sha256 = createHash('sha256').update(result.signedTransaction).digest('hex');
    const expected = network === 'taira'
      ? ['82553f5cc11e454fe7157cb4e62369c0445a687b40370dd5be09511964d0405b','b30ef0d29b10d8e0090e882a498f1fd07b808ce3edd19a4022c4289b74652efb']
      : ['5162f631cd46186c28a235dab5323c380647e64cc5753a27779eecb1d09b384c', 'da852fde6ccab6a8b39c4afade04d37d71df4e6038bb8d43964aa0bf3a1dbf93'];

    expect([sha256, result.signedTransactionHashHex]).toEqual(expected);
  });
});
