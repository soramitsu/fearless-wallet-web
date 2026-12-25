import { Address } from '@ton/core';

import { concatBytes, crc64Xz } from './wire';

// `RecordSccpMessage` locks the sender's XOR on Taira, and the bridge pays it out on another network. The SDK has no
// browser builder for it, so this module writes the instruction itself, in the one canonical form: the reviewed values,
// written again, must give the exact bytes the dApp sent. The layout is the one test.tonswap.org's own encoder writes
// (its services/sccp/tairaTransaction.ts, checked there against Iroha's Rust codec).

export const WIRE_ID_BRIDGE = 'iroha.instruction.v1::sccp::RecordSccpMessage';
/** `SccpNetworkV1::TonTestnet`. Every other route differs in its currency, its network and the form of its addresses. */
export const BRIDGE_TON_TESTNET = 69;
/** The bridge counts in 10^-9 XOR. */
const BRIDGE_DECIMALS = 9;
const SCHEMA_HASH = 'f126bbb2dfdc572548752e32de11607f';
const TON_ACCOUNT_BYTES = 36;
const textEncoder = new TextEncoder();

export interface BridgeMessage {
  networkTag: number;
  routeRevision: number;
  /** A positive decimal amount of XOR. */
  quantity: string;
  /** The recipient in the form of the target network. */
  account: Uint8Array;
}

const u32 = (value: number): Uint8Array => {
  const output = new Uint8Array(4);
  new DataView(output.buffer).setUint32(0, value, true);
  return output;
};

const u64 = (value: bigint): Uint8Array => {
  const output = new Uint8Array(8);
  new DataView(output.buffer).setBigUint64(0, value, true);
  return output;
};

/** Transaction payload fields carry a canonical LEB128 length. */
export const encodeField = (payload: Uint8Array): Uint8Array => {
  const length: number[] = [];
  let rest = payload.length;
  do {
    length.push((rest & 0x7f) | (rest > 0x7f ? 0x80 : 0));
    rest >>>= 7;
  } while (rest > 0);
  return concatBytes(Uint8Array.from(length), payload);
};

const struct = (...fields: Uint8Array[]): Uint8Array => concatBytes(...fields.map(encodeField));
const byteVector = (bytes: Uint8Array): Uint8Array => concatBytes(u64(BigInt(bytes.length)), bytes);

/** `Numeric` has one spelling: no trailing zeros after the point, and the shortest two's complement mantissa. */
const numeric = (quantity: string): Uint8Array => {
  const [whole, fraction = ''] = quantity.split('.');
  const digits = fraction.replace(/0+$/u, '');
  const mantissa: number[] = [];
  for (let rest = BigInt(whole + digits); rest > 0n; rest >>= 8n) mantissa.push(Number(rest & 0xffn));
  if (((mantissa[mantissa.length - 1] ?? 0) & 0x80) !== 0) mantissa.push(0);
  return struct(concatBytes(u32(mantissa.length), Uint8Array.from(mantissa)), u32(digits.length));
};

/** `Executable::Instructions` with this message as its only instruction. */
export const encodeBridgeExecutable = ({ networkTag, routeRevision, quantity, account }: BridgeMessage): Uint8Array => {
  const message = struct(u32(networkTag), u32(routeRevision), numeric(quantity), byteVector(account));
  const frame = concatBytes(
    textEncoder.encode('NRT0'),
    new Uint8Array(2),
    Uint8Array.from(SCHEMA_HASH.match(/../gu)!, (pair) => Number.parseInt(pair, 16)),
    new Uint8Array(1),
    u64(BigInt(message.length)),
    u64(crc64Xz(message)),
    Uint8Array.of(2), // compact lengths
    message
  );
  const instruction = struct(encodeField(textEncoder.encode(WIRE_ID_BRIDGE)), byteVector(frame));

  return concatBytes(u32(0), encodeField(concatBytes(u64(1n), encodeField(instruction))));
};

/** Why the bridge cannot pay this message out, or undefined when it can. */
export const bridgeMessageError = ({ quantity, routeRevision, account }: BridgeMessage): string | undefined => {
  if (routeRevision === 0) return 'bridge route revision must be positive';
  if (!/[1-9]/u.test(quantity)) return 'bridge amount must be positive';
  if ((quantity.split('.')[1]?.length ?? 0) > BRIDGE_DECIMALS) return 'bridge amount has too many decimals';
  if (account.length !== TON_ACCOUNT_BYTES) return 'bridge recipient must be 36 bytes';
  // Four bytes of workchain, then the account. The bridge pays only accounts of workchain 0.
  if (account.subarray(0, 4).some((byte) => byte !== 0)) return 'bridge recipient is not in workchain 0';
  if (account.subarray(4).every((byte) => byte === 0)) return 'bridge recipient is empty';
  return undefined;
};

/** The recipient as TON wallets on the testnet show it. */
export const bridgeRecipient = ({ account }: BridgeMessage): string =>
  new Address(0, Buffer.from(account.subarray(4))).toString({ bounceable: false, testOnly: true, urlSafe: true });
