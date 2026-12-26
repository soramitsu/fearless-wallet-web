import { NetworkId } from '@iroha/iroha-js-legacy/browser';
import { createConnectSessionPreview } from '@iroha/iroha-js-legacy/connect-browser';
import { createConnectSessionPreview as createConnectSessionPreviewV5 } from '@iroha/iroha-js-dm5/connect-browser';
import { NetworkId as NetworkIdV5 } from '@iroha/iroha-js-dm5/browser';
import { x25519 } from '@noble/curves/ed25519';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

import {
  IROHA_CONNECT_PROFILES,
  IrohaConnectError,
  agreeIrohaConnectKeys,
  buildIrohaConnectApprovalPreimage,
  buildIrohaConnectWebSocket,
  crc64Xz,
  decodeIrohaConnectFrame,
  deriveIrohaConnectSessionId,
  encodeIrohaConnectApproveFrame,
  encodeIrohaConnectPingFrame,
  irohaConnectRelayAuthHash,
  openIrohaConnectEnvelope,
  parseIrohaConnectUri,
  sealIrohaConnectEnvelope,
  toBase64Url,
  type IrohaConnectNetwork,
} from '@extension-base/services/iroha-connect-service/wire';
import openCapture from '../fixtures/iroha-connect/taira-open-frame-20261121.json';
// hyperledger-iroha/iroha fixtures/connect, copied byte for byte: the protocol of data model 5.
import relayFrames from '../fixtures/iroha-connect/relay_frames_v1.json';
import sessionVectors from '../fixtures/iroha-connect/session_vectors.json';
import signResult from '../fixtures/iroha-connect/sign_result_ok_v1.json';

// SORA Nexus as it will be on data model 5; Taira as it is pinned.
vi.mock('@/consts/universalWallet', async (importOriginal) =>
  (await import('../helpers/irohaDataModel5')).onDataModel5(await importOriginal(), 'nexus'));

const TAIRA = IROHA_CONNECT_PROFILES.taira;
const NEXUS = IROHA_CONNECT_PROFILES.nexus;
const TOKEN = toBase64Url(new Uint8Array(32).fill(0x55));
const RELAY = toBase64Url(new Uint8Array(32).fill(0x66));
const hex = (value: string): Uint8Array => Uint8Array.from(Buffer.from(value, 'hex'));

type LinkFields = Record<string, string | null>;

const makeLink = (overrides: LinkFields = {}, scheme = 'iroha', network: IrohaConnectNetwork = 'taira') => {
  const profile = IROHA_CONNECT_PROFILES[network];
  const preview = network === 'nexus'
    ? createConnectSessionPreviewV5({ networkId: NetworkIdV5.parse(profile.networkId!), node: profile.toriiBaseUrl })
    : createConnectSessionPreview({ networkId: NetworkId.parse(profile.networkId!), node: profile.toriiBaseUrl });
  const fields: LinkFields = {
    sid: preview.sidBase64Url,
    network_id: profile.networkId,
    app_pk: toBase64Url(preview.appKeyPair.publicKey),
    nonce: toBase64Url(preview.nonce),
    node: profile.toriiBaseUrl,
    v: '1',
    role: 'wallet',
    token: TOKEN,
    relay: RELAY,
    ...overrides,
  };
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) if (value !== null) params.append(name, value);
  return { preview, uri: `${scheme}://connect?${params.toString()}` };
};

const errorCode = (action: () => unknown): string | undefined => {
  try {
    action();
  } catch (error) {
    return error instanceof IrohaConnectError ? error.code : `other: ${(error as Error).message}`;
  }
  return undefined;
};

describe('IrohaConnect current v1 wire', () => {
  it('computes the Norito CRC-64/XZ check value', () => {
    expect(crc64Xz(new TextEncoder().encode('123456789'))).toBe(0x995dc9bbdf1939fan);
    expect(crc64Xz(new Uint8Array())).toBe(0n);
  });

  it('parses a Torii-registered Taira wallet link and binds its sid', () => {
    const { preview, uri } = makeLink();
    const parsed = parseIrohaConnectUri(uri);

    expect(parsed).toMatchObject({
      network: 'taira',
      kem: 'x25519',
      networkId: TAIRA.networkId,
      networkPrefix: TAIRA.networkPrefix,
      node: 'https://taira.sora.org',
      sid: preview.sidBase64Url,
      token: TOKEN,
      relayToken: RELAY,
    });
    expect(Buffer.from(parsed.sidBytes)).toEqual(Buffer.from(preview.sidBytes));
    expect(Buffer.from(parsed.appPublicKey)).toEqual(Buffer.from(preview.appKeyPair.publicKey));
    expect(parseIrohaConnectUri(uri.replace(/^iroha:/u, 'irohaconnect:')).scheme).toBe('irohaconnect');
    expect(buildIrohaConnectWebSocket(parsed)).toEqual({
      url: `wss://taira.sora.org/v1/connect/ws?sid=${preview.sidBase64Url}&role=wallet`,
      protocols: [`iroha-connect.token.v1.${toBase64Url(new TextEncoder().encode(TOKEN))}`],
    });
  });

  it('binds Minamoto sessions to the mainnet genesis, address prefix and Torii host', () => {
    expect(parseIrohaConnectUri(makeLink({}, 'iroha', 'nexus').uri)).toMatchObject({
      network: 'nexus', kem: 'ml-kem-768', networkPrefix: 753, node: 'https://minamoto.sora.org',
    });
    expect(errorCode(() => parseIrohaConnectUri(makeLink({ node: TAIRA.toriiBaseUrl }, 'iroha', 'nexus').uri)))
      .toBe('iroha_connect_wrong_node');
  });

  it('takes the key agreement from the network, never from the link', () => {
    expect([TAIRA.kem, NEXUS.kem]).toEqual(['x25519', 'ml-kem-768']);
    const taira = makeLink();
    const nexus = makeLink({}, 'iroha', 'nexus');
    const key = ({ preview }: typeof taira) => toBase64Url(preview.appKeyPair.publicKey);

    // A key of the other agreement, with a session ID that binds it in either way.
    for (const [own, other, network] of [[taira, nexus, 'taira'], [nexus, taira, 'nexus']] as const) {
      const networkIdBytes = NetworkId.parse(IROHA_CONNECT_PROFILES[network].networkId!).toBytes();
      for (const kem of ['x25519', 'ml-kem-768'] as const) {
        const sid = deriveIrohaConnectSessionId(kem, networkIdBytes, other.preview.appKeyPair.publicKey, own.preview.nonce);
        const uri = makeLink({ app_pk: key(other), nonce: toBase64Url(own.preview.nonce), sid: toBase64Url(sid) }, 'iroha', network).uri;
        expect(errorCode(() => parseIrohaConnectUri(uri))).toBe('iroha_connect_invalid_link');
      }
    }

    // An ML-KEM key whose coefficients are not reduced is no key, although the session ID binds it.
    const noncanonical = nexus.preview.appKeyPair.publicKey.slice();
    noncanonical.set([0xff, 0xff, 0xff]);
    const sid = deriveIrohaConnectSessionId(
      'ml-kem-768', NetworkId.parse(NEXUS.networkId!).toBytes(), noncanonical, nexus.preview.nonce
    );
    const fields = { app_pk: toBase64Url(noncanonical), nonce: toBase64Url(nexus.preview.nonce), sid: toBase64Url(sid) };
    expect(errorCode(() => parseIrohaConnectUri(makeLink(fields, 'iroha', 'nexus').uri))).toBe('iroha_connect_invalid_link');
  });

  it('refuses links that are not exact current Taira wallet invitations', () => {
    const legacy = `iroha://connect?sid=${toBase64Url(new Uint8Array(32).fill(1))}&chain_id=${TAIRA.chainId}&node=${TAIRA.toriiBaseUrl}&v=1&role=wallet&token=${TOKEN}`;
    expect(errorCode(() => parseIrohaConnectUri(legacy))).toBe('iroha_connect_retired_link');
    expect(errorCode(() => parseIrohaConnectUri(makeLink({ node: 'https://evil.example' }).uri))).toBe(
      'iroha_connect_wrong_node'
    );
    expect(errorCode(() => parseIrohaConnectUri(makeLink({ node: 'https://taira.sora.org/' }).uri))).toBe(
      'iroha_connect_wrong_node'
    );

    const other = NetworkId.fromBytes(Uint8Array.from({ length: 32 }, (_, index) => (index === 31 ? 1 : 7)));
    expect(errorCode(() => parseIrohaConnectUri(makeLink({ network_id: other.literal }).uri))).toBe(
      'iroha_connect_unknown_network'
    );
    expect(
      errorCode(() =>
        parseIrohaConnectUri(makeLink({ network_id: other.literal, node: 'https://minamoto.sora.org' }).uri)
      )
    ).toBe('iroha_connect_unknown_network');

    const invalid = [
      makeLink({ role: 'app' }).uri,
      makeLink({ v: '2' }).uri,
      makeLink({ relay: null }).uri,
      makeLink({ extra: 'x' }).uri,
      makeLink({ token: `${TOKEN}=` }).uri,
      makeLink({ network_id: TAIRA.networkId!.toLowerCase() }).uri,
      makeLink({ sid: toBase64Url(new Uint8Array(32).fill(9)) }).uri,
      `${makeLink().uri}&sid=${toBase64Url(new Uint8Array(32).fill(9))}`,
      makeLink().uri.replace('connect?', 'connect/path?'),
      ` ${makeLink().uri}`,
      makeLink({}, 'https').uri,
    ];
    for (const uri of invalid) expect(errorCode(() => parseIrohaConnectUri(uri)), uri).toBe('iroha_connect_invalid_link');
  });

  it('decodes the Open frame captured from the live Taira relay', () => {
    const sidBytes = Uint8Array.from(Buffer.from(`${openCapture.sid.replace(/-/gu, '+').replace(/_/gu, '/')}=`, 'base64'));
    const { kem } = TAIRA;
    const frame = decodeIrohaConnectFrame(hex(openCapture.frameHex), { sidBytes, kem });

    expect(frame).toMatchObject({ kind: 'control', direction: 'app-to-wallet', sequence: 1 });
    if (frame.kind !== 'control' || frame.control.type !== 'open') throw new Error('expected Open');
    expect(Buffer.from(frame.control.appPublicKey).toString('hex')).toBe(openCapture.appPublicKeyHex);
    expect(Buffer.from(frame.control.networkIdBytes).toString('hex')).toBe(openCapture.networkIdHex);
    expect(openCapture.networkIdHex).toBe(Buffer.from(NetworkId.parse(TAIRA.networkId!).toBytes()).toString('hex'));
    expect(frame.control.appMeta).toEqual(openCapture.appMeta);
    expect(frame.control.permissions).toEqual(openCapture.permissions);
    expect(() => decodeIrohaConnectFrame(hex(openCapture.frameHex), { sidBytes: new Uint8Array(32).fill(1), kem })).toThrow(
      'iroha_connect_invalid_frame'
    );
    const truncated = hex(openCapture.frameHex).subarray(0, 900);
    expect(() => decodeIrohaConnectFrame(truncated, { sidBytes, kem })).toThrow('iroha_connect_invalid_frame');
    expect(() => decodeIrohaConnectFrame(hex(openCapture.frameHex), { sidBytes, kem: 'ml-kem-768' })).toThrow(
      'iroha_connect_invalid_frame'
    );
  });

  it('builds the X25519 approval preimage the app SDK verifies, and an approve frame Torii can relay', () => {
    const sidBytes = new Uint8Array(32).fill(0x11);
    const permissionsField = Uint8Array.of(0);
    const approval = {
      kem: 'x25519' as const,
      sidBytes,
      walletShare: new Uint8Array(32).fill(0x44),
      accountId: 'account',
      accountKey: { algorithm: 'ed25519' as const, publicKey: new Uint8Array(32).fill(0x55) },
      permissionsField,
    };
    const preimage = buildIrohaConnectApprovalPreimage({
      ...approval,
      networkIdBytes: NetworkId.parse(NEXUS.networkId!).toBytes(),
      appPublicKey: new Uint8Array(32).fill(0x22),
      relayToken: RELAY,
    });
    const text = new TextDecoder('latin1').decode(preimage);
    expect(text).toContain('iroha-connect|approve|v1');
    expect(text.indexOf('network_id')).toBeLessThan(text.indexOf('relay_auth'));
    for (const absent of ['permissions', 'kem', 'wallet_ct', 'account_public_key']) expect(text).not.toContain(absent);

    const frame = { ...approval, sequence: 1, signature: { algorithm: 'ed25519' as const, bytes: new Uint8Array(64).fill(7) } };
    // sid and wallet key are element-framed `[u8; 32]`; the signature is a u32 algorithm plus 64 framed bytes.
    // frame 296+12+16+8+973: kind 12+control(12+body), body 296+23+9+9+8+signature(12+592).
    expect(encodeIrohaConnectApproveFrame(frame).length).toBe(1305);
    for (const wrong of [
      { permissionsField: Uint8Array.of(7) },
      { walletShare: new Uint8Array(1088).fill(1) },
      { signature: { algorithm: 'ed25519' as const, bytes: new Uint8Array(65) } },
      { signature: { algorithm: 'secp256k1' as const, bytes: new Uint8Array(64) } },
      {
        accountKey: { algorithm: 'secp256k1' as const, publicKey: new Uint8Array(33) },
        signature: { algorithm: 'secp256k1' as const, bytes: new Uint8Array(64) },
      },
    ]) expect(() => encodeIrohaConnectApproveFrame({ ...frame, ...wrong })).toThrow();
  });

  describe.each(['x25519', 'ml-kem-768'] as const)('a session over %s', (kem) => {
    const sidBytes = new Uint8Array(32).fill(0x11);
    const appPublicKey = kem === 'x25519'
      ? x25519.getPublicKey(new Uint8Array(32).fill(0x01))
      : ml_kem768.keygen(new Uint8Array(64).fill(0x01)).publicKey;

    it('seals and opens envelopes with direction-separated keys', () => {
      const { keys } = agreeIrohaConnectKeys({ kem, appPublicKey, sidBytes });
      expect(Buffer.from(keys.appKey)).not.toEqual(Buffer.from(keys.walletKey));

      const sealed = sealIrohaConnectEnvelope({
        kem,
        walletKey: keys.walletKey,
        sidBytes,
        sequence: 3,
        payload: { type: 'sign_result_err', code: 'USER_REJECTED', message: 'no' },
      });
      const decoded = decodeIrohaConnectFrame(sealed, { sidBytes, kem });
      expect(decoded).toMatchObject({ kind: 'ciphertext', direction: 'wallet-to-app', sequence: 3 });
      // The wallet only opens app ciphertext, and the wallet key never opens it.
      if (decoded.kind !== 'ciphertext') throw new Error('expected ciphertext');
      expect(() => openIrohaConnectEnvelope(keys.walletKey, sidBytes, decoded)).toThrow('iroha_connect_invalid_frame');
      expect(() =>
        openIrohaConnectEnvelope(keys.appKey, sidBytes, { ...decoded, direction: 'app-to-wallet' })
      ).toThrow('iroha_connect_invalid_frame');
    });

    it('has fresh keys every time', () => {
      const [first, second] = [0, 1].map(() => agreeIrohaConnectKeys({ kem, appPublicKey, sidBytes }));
      expect(toBase64Url(first.walletShare)).not.toBe(toBase64Url(second.walletShare));
      expect(toBase64Url(first.keys.walletKey)).not.toBe(toBase64Url(second.keys.walletKey));
    });
  });

  describe('the published vectors of data model 5', () => {
    const v = sessionVectors;
    const kem = 'ml-kem-768' as const;
    const sidBytes = hex(v.sid_hex);
    const networkIdBytes = hex(v.network_id_hex);
    const appPublicKey = hex(v.app_pk_hex);
    const accountKey = { algorithm: 'ml-dsa' as const, publicKey: hex(v.approval.account_public_key_hex) };
    const asHex = (value: Uint8Array) => Buffer.from(value).toString('hex');

    it('binds the session ID and agrees the direction keys', () => {
      expect(v.kem).toBe(kem);
      expect(NetworkId.parse(v.network_id).toBytes()).toEqual(networkIdBytes);
      expect(asHex(deriveIrohaConnectSessionId(kem, networkIdBytes, appPublicKey, hex(v.nonce_hex)))).toBe(v.sid_hex);

      const agreement = agreeIrohaConnectKeys({ kem, appPublicKey, sidBytes }, hex(v.wallet_encapsulation_coins_hex));
      expect(asHex(agreement.walletShare)).toBe(v.approval.wallet_ct_hex);
      expect(asHex(agreement.keys.appKey)).toBe(v.k_app_hex);
      expect(asHex(agreement.keys.walletKey)).toBe(v.k_wallet_hex);
      expect(asHex(ml_kem768.decapsulate(agreement.walletShare, hex(v.app_sk_hex)))).toBe(v.shared_secret_hex);
      expect(asHex(irohaConnectRelayAuthHash(sidBytes, v.tokens.relay))).toBe(v.relay_auth_hash_hex);
    });

    it('signs and sends the approval byte for byte', () => {
      const approval = {
        kem, sidBytes, walletShare: hex(v.approval.wallet_ct_hex), accountId: v.approval.account_id, accountKey,
        permissionsField: Uint8Array.of(0),
      };
      const preimage = buildIrohaConnectApprovalPreimage({ ...approval, networkIdBytes, appPublicKey, relayToken: v.tokens.relay });
      expect(asHex(preimage)).toBe(v.approval.approve_preimage_hex);
      expect(asHex(preimage)).toContain(v.approval.account_public_key_frame_hex);
      const bytes = hex(v.approval.signature_hex);
      expect(ml_dsa65.verify(bytes, preimage, accountKey.publicKey)).toBe(true);

      const signature = { algorithm: 'ml-dsa' as const, bytes };
      expect(asHex(encodeIrohaConnectApproveFrame({ ...approval, sequence: relayFrames.approve.seq, signature })))
        .toBe(relayFrames.approve.hex);
    });

    it('reads the Open and Close frames of the app', () => {
      const open = decodeIrohaConnectFrame(hex(relayFrames.open.hex), { sidBytes, kem });
      expect(open).toMatchObject({ kind: 'control', direction: 'app-to-wallet', sequence: relayFrames.open.seq });
      if (open.kind !== 'control' || open.control.type !== 'open') throw new Error('expected Open');
      expect(asHex(open.control.appPublicKey)).toBe(relayFrames.open.app_pk_hex);
      expect(asHex(open.control.networkIdBytes)).toBe(v.network_id_hex);
      expect(() => decodeIrohaConnectFrame(hex(relayFrames.open.hex), { sidBytes, kem: 'x25519' })).toThrow('iroha_connect_invalid_frame');

      const { code, reason, retryable, who } = relayFrames.close;
      expect(decodeIrohaConnectFrame(hex(relayFrames.close.hex), { sidBytes, kem })).toMatchObject({
        control: { type: 'close', code, reason, retryable, who },
      });
    });

    it('answers a signature request with the relayed form of a signature', () => {
      const walletKey = hex(v.k_wallet_hex);
      const sealed = sealIrohaConnectEnvelope({
        kem, walletKey, sidBytes, sequence: signResult.seq,
        payload: { type: 'sign_result_ok', signature: { algorithm: 'ml-dsa', bytes: hex(signResult.signature_hex) } },
      });
      expect(Buffer.from(sealed).toString('base64')).toBe(signResult.frame_base64);
    });
  });

  it('encodes heartbeats as binary control frames', () => {
    const sidBytes = new Uint8Array(32).fill(0x11);
    const ping = encodeIrohaConnectPingFrame({ sidBytes, sequence: 2, nonce: 0xffff_ffff_ffff_fffen });
    expect(ping).toBeInstanceOf(Uint8Array);
    // A wallet-originated ping decodes with the wallet direction and keeps the full u64 nonce.
    expect(decodeIrohaConnectFrame(ping, { sidBytes, kem: 'ml-kem-768' })).toEqual({
      kind: 'control',
      direction: 'wallet-to-app',
      sequence: 2,
      control: { type: 'ping', nonce: 0xffff_ffff_ffff_fffen },
    });
  });
});
