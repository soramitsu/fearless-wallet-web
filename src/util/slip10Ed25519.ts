import { hmac } from '@noble/hashes/hmac';
import { sha512 } from '@noble/hashes/sha2';

const HARDENED_OFFSET = 0x80000000;
const ED25519_CURVE = new TextEncoder().encode('ed25519 seed');

type Slip10Ed25519DerivationErrorCode =
  | 'invalid_derivation_path'
  | 'non_hardened_derivation_path'
  | 'invalid_derivation_path_index';

type Slip10Ed25519ErrorFactory = (code: Slip10Ed25519DerivationErrorCode) => Error;

function deriveSlip10Ed25519Seed(
  seed: Uint8Array,
  path: string,
  createError: Slip10Ed25519ErrorFactory = (code) => new Error(code)
): Uint8Array {
  const indices = parseHardenedPath(path, createError);
  const data = new Uint8Array(37);
  let state = hmac(sha512, ED25519_CURVE, seed);

  try {
    for (const index of indices) {
      // 0x00 || parent key || hardened index, big endian. The chain code is a view.
      data.set(state.subarray(0, 32), 1);
      new DataView(data.buffer).setUint32(33, index + HARDENED_OFFSET);
      const child = hmac(sha512, state.subarray(32), data);
      state.fill(0);
      state = child;
    }

    return Uint8Array.from(state.subarray(0, 32));
  } finally {
    data.fill(0);
    state.fill(0);
  }
}

type Ed25519Pair = { publicKey: Uint8Array; secretKey: Uint8Array };

// This helper takes ownership of the BIP39 seed. Only the synchronous SDK call borrows the child.
function deriveSlip10Ed25519KeyPair(
  seed: Uint8Array,
  path: string,
  createError: Slip10Ed25519ErrorFactory,
  derive: (child: Uint8Array) => Ed25519Pair
): Ed25519Pair {
  let child: Uint8Array;
  try {
    child = deriveSlip10Ed25519Seed(seed, path, createError);
  } finally {
    seed.fill(0);
  }

  try {
    return derive(child);
  } finally {
    child.fill(0);
  }
}

// Consume a fresh pair before returning public data or starting another asynchronous operation.
function takePublicKey(pair: Ed25519Pair): Uint8Array {
  try {
    return Uint8Array.from(pair.publicKey);
  } finally {
    pair.secretKey.fill(0);
  }
}

function parseHardenedPath(path: string, createError: Slip10Ed25519ErrorFactory): number[] {
  const parts = path.split('/');

  if (parts[0] !== 'm' || parts.length < 2) throw createError('invalid_derivation_path');

  return parts.slice(1).map((part) => {
    if (!/^\d+'$/.test(part)) throw createError('non_hardened_derivation_path');

    const index = Number(part.slice(0, -1));

    if (!Number.isSafeInteger(index) || index < 0 || index >= HARDENED_OFFSET) {
      throw createError('invalid_derivation_path_index');
    }

    return index;
  });
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);

  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }

  return bytes;
}

export { bytesToHex, deriveSlip10Ed25519Seed, deriveSlip10Ed25519KeyPair, hexToBytes, takePublicKey };
export type { Slip10Ed25519DerivationErrorCode, Slip10Ed25519ErrorFactory };
