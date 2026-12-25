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
      ? ['dc851263d6f0b45626b82aa40475ca01a2e30beb455c72e78bd8410c3bf7ae38', '0d13b33099738791e497d16c64d90115d3ddab50abffff887821ffd3c6d4ccd5']
      : ['5162f631cd46186c28a235dab5323c380647e64cc5753a27779eecb1d09b384c', 'da852fde6ccab6a8b39c4afade04d37d71df4e6038bb8d43964aa0bf3a1dbf93'];

    expect([sha256, result.signedTransactionHashHex]).toEqual(expected);
  });
});
