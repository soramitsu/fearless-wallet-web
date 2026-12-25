import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519';
import { blake2b } from '@noble/hashes/blake2b';

import { browserIrohaTransferCodec, getIrohaTransferFrameBytes } from '@extension-base/api/iroha/productionTransferCodec';
import vectors from '../../docs/universal-wallet-v2-vectors.json';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { encodeIrohaI105Address, encodeIrohaI105CanonicalHex, getIrohaCanonicalHex } from '@/util/iroha';
import { deriveIrohaAddress } from '@/util/irohaKeyring';
import { irohaSdk } from '@/util/irohaSdk';

// Taira as it will be on data model 5, as the ledger of 22 December 2026 was; SORA Nexus as it is pinned.
vi.mock('@/consts/universalWallet', async (importOriginal) =>
  (await import('../helpers/irohaDataModel5')).onDataModel5(await importOriginal(), 'taira'));

// The transaction format of data model 5: specs/account_id_commitment.md, section 5.2.
type Admission = {
  case_id: string;
  authority: string;
  expected_error: string;
  multisig_signatures: 'absent' | 'one_entry' | 'present';
  witness: { kind: 'single' | 'multisig'; public_key_hex?: string };
};
const spec = JSON.parse(
  readFileSync(resolve(__dirname, '../fixtures/iroha/account-id-commitment-vectors.json'), 'utf8')
) as {
  positive: Array<{ case_id: string; id_hex: string; controller?: { kind: string; public_key_hex: string } }>;
  negative: Array<Admission & { layer: string }>;
};
const admission = spec.negative.filter(({ layer }) => layer === 'admission');
const accountOf = (id: string) => spec.positive.find(({ case_id }) => case_id === id)!;

const taira = UNIVERSAL_WALLET_IROHA_NETWORKS.taira;
const [sender, recipient] = vectors.vectors;
const key = sender.expected.iroha.taira.publicKeyHex;
const addressOf = ({ expected }: typeof sender, network: 'taira' | 'nexus') =>
  encodeIrohaI105Address(expected.iroha.taira.publicKeyHex, network);
const hex = (value: Uint8Array) => Buffer.from(value).toString('hex');

function transfer(network: 'taira' | 'nexus' = 'taira', overrides: { authority?: string; signingPublicKeyHex?: string } = {}) {
  const profile = UNIVERSAL_WALLET_IROHA_NETWORKS[network];
  const authority = overrides.authority ?? addressOf(sender, network);

  return {
    amount: '0.5',
    authority,
    creationTimeMs: 1797033600000,
    derivationPath: sender.expected.iroha.derivationPath,
    destinationAccountId: addressOf(recipient, network),
    feeAssetDefinitionId: profile.nativeAsset.id,
    maxFee: '0.01',
    mnemonicOrSeed: sender.mnemonic,
    networkId: profile.networkId,
    networkPrefix: profile.chainDiscriminant,
    signingPublicKeyHex: overrides.signingPublicKeyHex ?? key,
    sourceAssetId: `${profile.nativeAsset.id}#${authority}`,
    ttlMs: 60_000,
  };
}

/** Reads the fields of a signed transaction without the SDK: `version`, then each field after its LEB128 length. */
function fields(transaction: Uint8Array): Uint8Array[] {
  const read: Uint8Array[] = [];
  let offset = 1;

  expect(transaction[0]).toBe(1);
  while (offset < transaction.length) {
    let length = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = transaction[offset++];
      length += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) break;
    }
    read.push(transaction.slice(offset, offset + length));
    offset += length;
  }
  expect(offset).toBe(transaction.length);

  return read;
}

describe('the authority witness of a signed transaction', () => {
  it('is the last field on Taira, names the signing key and is not under the signature', async () => {
    const { signedTransaction, signedTransactionHashHex } = await browserIrohaTransferCodec.buildAndSignTransfer(transfer());
    const [signature, payload, multisig, witness, ...rest] = fields(signedTransaction);

    expect(rest).toEqual([]);
    // Variant 0 (one key), the algorithm's wire tag, the byte count and the key.
    expect(hex(witness)).toBe(`0000000004000000002820${'00'.repeat(7)}${key}`);
    expect(hex(multisig)).toBe('00');
    // The payload holds the account ID, which commits to the key, and not the key.
    expect(hex(payload)).toContain(getIrohaCanonicalHex(key, 5).slice(2));
    expect(hex(payload)).not.toContain(key);

    const digest = blake2b(payload, { dkLen: 32 });
    digest[31] |= 1;
    // An element-framed constant vector: every byte of the signature follows its own length, 1.
    const signed = Uint8Array.from({ length: 64 }, (_, index) => signature[signature.length - 2 * (64 - index) + 1]);
    expect(ed25519.verify(signed, digest, Buffer.from(key, 'hex'))).toBe(true);
    // The hash names the payload, so another copy with another witness is the same transaction.
    expect(irohaSdk(369).browserTransactionPayloadHashHex(payload, 369)).toBe(hex(digest));
    expect(signedTransactionHashHex).toMatch(/^[0-9a-f]{63}[13579bdf]$/u);
  });

  it('gives the bytes of the native wallets on the ledger of 22 December 2026', async () => {
    const { signedTransaction, signedTransactionHashHex } = await browserIrohaTransferCodec.buildAndSignTransfer({
      ...transfer(), networkId: 'hash:2536F59628AD89451C8B54A43AD37D59C7A002381D38041A682624624FFAEE5B#21F5',
    });

    expect([createHash('sha256').update(signedTransaction).digest('hex'), signedTransactionHashHex]).toEqual([
      '82553f5cc11e454fe7157cb4e62369c0445a687b40370dd5be09511964d0405b', 'b30ef0d29b10d8e0090e882a498f1fd07b808ce3edd19a4022c4289b74652efb',
    ]);
  });

  it('is absent on SORA Nexus, whose accounts hold their key', async () => {
    const { signedTransaction } = await browserIrohaTransferCodec.buildAndSignTransfer(transfer('nexus'));

    expect(fields(signedTransaction)).toHaveLength(3);
  });

  it('is counted in the bytes that a per-byte fee is charged for', () => {
    const { NetworkId, buildBrowserTransferPayload } = irohaSdk(369);
    const input = transfer();
    const payload = buildBrowserTransferPayload({
      networkId: NetworkId.parse(input.networkId), networkPrefix: 369, authority: input.authority,
      sourceAssetHoldingId: input.sourceAssetId, quantity: input.amount, destinationAccountId: input.destinationAccountId,
      feePayment: {
        payer: 'authority',
        chargeLimits: [{ kind: 'nexus', assetDefinitionId: input.feeAssetDefinitionId, maxAmount: input.maxFee }],
        gasLimit: null,
      },
      creationTimeMs: input.creationTimeMs, ttlMs: input.ttlMs,
    });

    // The canonical frame is a 40-byte header and the payload; the witness of an ed25519 key is 50 bytes.
    expect(getIrohaTransferFrameBytes(input)).toBe(40 + payload.byteLength + 50);
  });

  it('covers every admission vector', () => {
    expect(admission.map(({ case_id }) => case_id)).toEqual(['N15', 'N16', 'N17', 'N18', 'N19', 'N20']);
  });

  // The wallet signs for one key only, so of these it can send neither the authority nor the witness that a node refuses.
  it.each(admission.map((vector) => [vector.case_id, vector.expected_error, vector] as const))(
    'never sends a transaction that a node refuses as %s (%s)',
    async (_id, _error, vector) => {
      const account = accountOf(vector.authority);

      if (account.controller?.kind !== 'single') {
        // N15 and N19 name a multisig account, N16 an account of the protocol.
        const authority = encodeIrohaI105CanonicalHex(`0x${account.id_hex}`, 'taira');
        await expect(browserIrohaTransferCodec.buildAndSignTransfer(transfer('taira', { authority }))).rejects.toThrow();
        return;
      }

      // N17, N18 and N20 name the account of one key. The wallet's own transaction has the witness of that kind, for that
      // key, without a multisig bundle...
      const input = transfer();
      const [, payloadBytes, multisig, witness] = fields((await browserIrohaTransferCodec.buildAndSignTransfer(input)).signedTransaction);
      expect(hex(witness).startsWith('00000000')).toBe(true);
      expect(hex(multisig)).toBe('00');

      // ...and no other key can be put into it, even with a signature of that key.
      const sdk = irohaSdk(369);
      const wrongKey = Uint8Array.from(Buffer.from(vector.witness.public_key_hex ?? account.controller.public_key_hex, 'hex'));
      const otherSeed = new Uint8Array(32).fill(7);
      const payloadHashHex = sdk.browserTransactionPayloadHashHex(payloadBytes, 369);
      const signature = ed25519.sign(Buffer.from(payloadHashHex, 'hex'), otherSeed);
      for (const publicKey of [wrongKey, ed25519.getPublicKey(otherSeed)]) {
        expect(() => sdk.finalizeBrowserSignedTransaction({
          networkId: sdk.NetworkId.parse(input.networkId), networkPrefix: 369, payloadBytes, payloadHashHex,
          authority: input.authority, signingPublicKey: publicKey, signatureAlgorithm: 'ed25519',
        }, signature, publicKey)).toThrow();
      }
      await expect(browserIrohaTransferCodec.buildAndSignTransfer(transfer('taira', { signingPublicKeyHex: hex(wrongKey) })))
        .rejects.toThrow('iroha_signing_key_mismatch');
    }
  );

  it('is refused for an account of another key', async () => {
    const authority = deriveIrohaAddress({ mnemonic: recipient.mnemonic, network: 'taira' }).address;

    await expect(browserIrohaTransferCodec.buildAndSignTransfer(transfer('taira', { authority }))).rejects.toThrow();
    expect(taira.transactionWire.dataModelVersion).toBe(5);
  });
});
