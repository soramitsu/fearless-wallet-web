import { browserSignedTransactionHashHex } from '@iroha/iroha-js/transaction-codec';
import { ed25519 } from '@noble/curves/ed25519';

import vectors from '../../docs/universal-wallet-v2-vectors.json';
import {
  makeIrohaWalletSmokeTransfer,
  normalizeIrohaWalletSmokeMetadata,
} from '../../tools/release-readiness/irohaWalletSmoke';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { deriveIrohaSigningKey } from '@/util/irohaKeyring';

const nexus = UNIVERSAL_WALLET_IROHA_NETWORKS.nexus;
const [sender, recipient] = vectors.vectors;
const metadata = {
  evidence_role: 'wallet-smoke',
  route_governance_action_hash: 'sha256:' + 'a'.repeat(64),
  wallet_platform: 'web',
  wallet_commit: 'b'.repeat(40),
} as const;
const request = {
  chainId: nexus.chainId,
  networkId: nexus.networkId,
  networkPrefix: nexus.chainDiscriminant,
  toriiBaseUrl: nexus.toriiBaseUrl,
  authority: sender.expected.iroha.nexus.i105,
  destinationAccountId: recipient.expected.iroha.nexus.i105,
  assetDefinitionId: nexus.nativeAsset.id,
  amount: '0.5',
  maxFee: '0.01',
  creationTimeMs: 1_792_674_000_000,
  metadata,
};

// Public test vector, expired creation time, in-memory transport. No live client.
function operator() {
  return {
    approveAndSign: vi.fn(async (_review: Parameters<typeof makeIrohaWalletSmokeTransfer>[0], digest: Uint8Array) => {
      const key = deriveIrohaSigningKey({ mnemonic: sender.mnemonic, path: sender.expected.iroha.derivationPath });

      try {
        return ed25519.sign(digest, key.privateKeySeed);
      } finally {
        key.privateKeySeed.fill(0);
      }
    }),
    submit: vi.fn(async (_origin: string, tx: Uint8Array) => browserSignedTransactionHashHex(tx, nexus.chainDiscriminant)),
  };
}

describe('Minamoto operator evidence', () => {
  it('forwards only a snapshotted exact web wallet-smoke metadata object on Nexus', async () => {
    const route = operator();
    const input = { ...request, metadata: { ...metadata } };
    const pending = makeIrohaWalletSmokeTransfer(input, route);

    input.metadata.wallet_commit = 'c'.repeat(40);
    input.amount = '5';
    await pending;
    const review = route.approveAndSign.mock.calls[0][0];

    expect(Object.isFrozen(review)).toBe(true);
    expect(Object.isFrozen(review.metadata)).toBe(true);
    expect(review).toEqual(request);
    expect(review.metadata).not.toBe(input.metadata);
  });

  it('submits an operator-only Nexus wallet smoke with exact bound metadata', async () => {
    const route = operator();
    const first = await makeIrohaWalletSmokeTransfer(request, route);
    const second = await makeIrohaWalletSmokeTransfer({
      ...request, metadata: { ...metadata, wallet_commit: 'd'.repeat(40) },
    }, route);
    const [origin, bytes] = route.submit.mock.calls[0];

    expect(origin).toBe('https://minamoto.sora.org');
    expect(browserSignedTransactionHashHex(bytes, 753)).toEqual(first);
    expect(first).not.toEqual(second);
    expect(route.approveAndSign.mock.calls[0][1]).not.toEqual(route.approveAndSign.mock.calls[1][1]);
    const encoded = new TextDecoder().decode(bytes);

    for (const [name, value] of Object.entries(metadata)) {
      expect(encoded).toContain(name);
      expect(encoded).toContain(value);
    }
  });

  it('rejects malformed and adversarial wallet-smoke metadata before signing', async () => {
    const route = operator();
    const getter = vi.fn(() => 'web');

    for (const invalid of [
      null, [], {}, Object.create(metadata), { ...metadata, extra: true }, { ...metadata, [Symbol()]: '' },
      Object.defineProperty({ ...metadata }, 'wallet_platform', { get: getter }),
      Object.defineProperty({ ...metadata }, 'wallet_commit', { enumerable: false }),
      { ...metadata, evidence_role: 'canary' }, { ...metadata, wallet_platform: 'ios' },
      { ...metadata, route_governance_action_hash: 'sha256:' + '0'.repeat(64) },
      { ...metadata, route_governance_action_hash: 'a'.repeat(64) },
      { ...metadata, wallet_commit: '0'.repeat(40) }, { ...metadata, wallet_commit: 'A'.repeat(40) },
      { ...metadata, wallet_commit: undefined },
    ]) {
      expect(() => normalizeIrohaWalletSmokeMetadata(invalid)).toThrow('invalid_iroha_wallet_smoke_metadata');
      await expect(makeIrohaWalletSmokeTransfer({ ...request, metadata: invalid }, route)).rejects.toThrow();
    }
    expect(getter).not.toHaveBeenCalled();
    expect(route.approveAndSign).not.toHaveBeenCalled();
    expect(route.submit).not.toHaveBeenCalled();
  });

  it('rejects unsafe wallet-smoke requests before codec or Torii access', async () => {
    const route = operator();
    const taira = UNIVERSAL_WALLET_IROHA_NETWORKS.taira;

    for (const invalid of [
      { chainId: taira.chainId }, { networkId: taira.networkId }, { networkPrefix: taira.chainDiscriminant },
      { toriiBaseUrl: taira.toriiBaseUrl }, { toriiBaseUrl: 'https://minamoto.sora.org@invalid.test' },
      { toriiBaseUrl: nexus.toriiBaseUrl + '/path' }, { assetDefinitionId: taira.nativeAsset.id },
      { authority: sender.expected.iroha.taira.i105 }, { destinationAccountId: request.authority },
      { destinationAccountId: recipient.expected.iroha.taira.i105 }, { amount: '0' }, { amount: '1.0000000001' },
      { maxFee: '0' }, { maxFee: 'NaN' }, { creationTimeMs: -1 },
    ]) {
      await expect(makeIrohaWalletSmokeTransfer({ ...request, ...invalid }, route)).rejects.toThrow();
    }
    expect(route.approveAndSign).not.toHaveBeenCalled();
    expect(route.submit).not.toHaveBeenCalled();
  });

  it('rejects a bad signature before submission and refuses an unrelated receipt hash', async () => {
    const route = operator();

    route.approveAndSign.mockResolvedValueOnce(new Uint8Array(64));
    await expect(makeIrohaWalletSmokeTransfer(request, route)).rejects.toThrow();
    expect(route.submit).not.toHaveBeenCalled();
    route.submit.mockResolvedValueOnce('f'.repeat(64));
    await expect(makeIrohaWalletSmokeTransfer(request, route)).rejects.toThrow('iroha_wallet_smoke_hash_mismatch');
  });
});
