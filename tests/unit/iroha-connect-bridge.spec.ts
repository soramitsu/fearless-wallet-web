import {
  IrohaConnectTransactionError,
  reviewIrohaConnectTransaction,
} from '@extension-base/services/iroha-connect-service/transactionReview';
import { crc64Xz } from '@extension-base/services/iroha-connect-service/wire';
import vector from '../fixtures/iroha-connect/bridge-transfer.json';
import type { IrohaConnectTransactionExpectation } from '@extension-base/services/iroha-connect-service/transactionReview';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';

// Transactions of test.tonswap.org's own encoder: XOR locked on Taira and paid out on TON Testnet.
const { taira, nexus } = UNIVERSAL_WALLET_IROHA_NETWORKS;
const bytes = (base64: string) => Uint8Array.from(Buffer.from(base64, 'base64'));
const payload = bytes(vector.payload);
const expected: IrohaConnectTransactionExpectation = {
  networkId: vector.networkID,
  networkPrefix: taira.chainDiscriminant,
  authority: vector.accountID,
  signingPublicKeyHex: Buffer.from(vector.publicKey, 'base64').toString('hex'),
  now: vector.created + 1_000,
};
const review = (transaction: Uint8Array, overrides: Partial<IrohaConnectTransactionExpectation> = {}) =>
  reviewIrohaConnectTransaction(transaction, { ...expected, ...overrides });
const refusal = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    if (error instanceof IrohaConnectTransactionError) return `${error.code}: ${error.detail}`;
    throw error;
  }

  return 'reviewed';
};

const HEADER_BYTES = 40;
const frame = Buffer.from(payload).indexOf('NRT0');
const messageLength = Number(new DataView(payload.buffer).getBigUint64(frame + 23, true));
/** The message with these bytes changed and its checksum made right again, as a hostile site could send it. */
const forge = (...changes: [from: number[], to: number[]][]): Uint8Array => {
  const forged = Buffer.from(payload);
  const message = forged.subarray(frame + HEADER_BYTES, frame + HEADER_BYTES + messageLength);
  for (const [from, to] of changes) {
    const at = message.indexOf(Buffer.from(from));
    expect(at).toBeGreaterThanOrEqual(0);
    message.set(to, at);
  }
  forged.writeBigUInt64LE(crc64Xz(message), frame + 31);

  return Uint8Array.from(forged);
};
const u32 = (value: number) => [value & 0xff, (value >> 8) & 0xff, 0, 0];
// Each field follows its length: the route revision 3, then 12.375 as the mantissa 12375 and the scale 3.
const REVISION = [4, ...u32(3), 12];
const AMOUNT = [6, 2, 0, 0, 0, 0x57, 0x30, 4, ...u32(3)];

describe('Iroha Connect review of a bridge transfer from Taira to TON Testnet', () => {
  it('shows what the site asks for and signs the hash of its exact bytes', () => {
    const { payloadHash, review: shown } = review(payload);

    expect(vector.networkID).toBe(taira.networkId);
    expect(shown).toEqual({
      kind: 'bridge',
      authority: vector.accountID,
      networkId: taira.networkId,
      payloadBytes: payload.length,
      payloadHashHex: vector.signingHash,
      creationTimeMs: String(vector.created),
      ttlMs: '120000',
      nonce: '7',
      fee: {
        payer: 'authority',
        chargeLimits: [{ kind: 'nexus', asset: { definitionId: taira.nativeAsset.id, symbol: 'XOR' }, maxAmount: '0.25' }],
        gasLimit: null,
      },
      metadata: null,
      bridge: {
        network: 'ton-testnet',
        asset: { definitionId: taira.nativeAsset.id, symbol: 'XOR' },
        quantity: vector.amount,
        recipient: vector.recipient,
        routeRevision: String(vector.routeRevision),
      },
    });
    expect(Buffer.from(payloadHash).toString('hex')).toBe(vector.signingHash);
  });

  it.each([
    ['another route', vector.otherRoute, /^unsupported_transaction: bridge route \d+ is not reviewable$/u],
    ['a masterchain recipient', vector.masterchain, /^invalid_transaction: bridge recipient is not in workchain 0$/u],
    ['no recipient', vector.emptyAccount, /^invalid_transaction: bridge recipient is empty$/u],
    ['a recipient of another length', vector.shortRecipient, /^invalid_transaction: bridge recipient must be 36 bytes$/u],
  ])('refuses %s', (_case, transaction, reason) => {
    expect(refusal(() => review(bytes(transaction)))).toMatch(reason);
  });

  it('refuses any changed byte of the bridge instruction', () => {
    const instruction = Buffer.from(payload).indexOf('iroha.instruction.v1::sccp::RecordSccpMessage');
    const end = frame + HEADER_BYTES + messageLength;

    expect(end - instruction).toBeGreaterThan(messageLength);
    for (let offset = instruction; offset < end; offset += 1) {
      const altered = payload.slice();
      altered[offset] ^= 1;
      expect(refusal(() => review(altered)), `byte ${offset}`).not.toBe('reviewed');
    }
  });

  it('shows the values of the bytes, and refuses those the bridge cannot pay out, whatever the checksum says', () => {
    expect(review(forge([REVISION, [4, ...u32(4), 12]])).review.bridge).toMatchObject({ routeRevision: '4', quantity: '12.375' });
    expect(review(forge([AMOUNT, [6, 2, 0, 0, 0, 0x58, 0x30, 4, ...u32(9)]])).review.bridge).toMatchObject({ quantity: '0.000012376' });

    for (const [change, reason] of [
      [[REVISION, [4, ...u32(0), 12]], 'bridge route revision must be positive'],
      [[AMOUNT, [6, 2, 0, 0, 0, 0, 0, 4, ...u32(3)]], 'bridge amount must be positive'],
      [[AMOUNT, [6, 2, 0, 0, 0, 0x57, 0x30, 4, ...u32(10)]], 'bridge amount has too many decimals'],
      [[AMOUNT, [6, 2, 0, 0, 0, 0x57, 0xb0, 4, ...u32(3)]], 'bridge.amount must be positive'],
      // 12.370 has a shorter spelling, so its transaction has two hashes for one meaning.
      [[AMOUNT, [6, 2, 0, 0, 0, 0x52, 0x30, 4, ...u32(3)]], 'payload is not the canonical encoding of its fields'],
    ] as [[number[], number[]], string][]) {
      expect(refusal(() => review(forge(change)))).toBe(`invalid_transaction: ${reason}`);
    }
  });

  it('refuses the transfer on another network, for another account and after its time', () => {
    expect(refusal(() => review(payload, { networkId: nexus.networkId, networkPrefix: nexus.chainDiscriminant }))).toMatch(/^wrong_network/u);
    // Even with Taira's genesis, the bridge is known for Taira's own prefix only.
    expect(refusal(() => review(payload, { networkPrefix: nexus.chainDiscriminant }))).not.toBe('reviewed');
    expect(refusal(() => review(payload, { authority: `${vector.accountID}x` }))).toMatch(/^wrong_authority/u);
    expect(refusal(() => review(payload, { signingPublicKeyHex: '11'.repeat(32) }))).toMatch(/^invalid_transaction/u);

    expect(refusal(() => review(payload, { now: vector.created - 30_000 }))).toBe('reviewed');
    expect(refusal(() => review(payload, { now: vector.created - 30_001 }))).toBe('invalid_transaction: bridge transfer was created in the future');
    expect(refusal(() => review(payload, { now: vector.created + 119_999 }))).toBe('reviewed');
    expect(refusal(() => review(payload, { now: vector.created + 120_000 }))).toBe('invalid_transaction: bridge transfer has expired');
  });
});
