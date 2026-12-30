import { base58Encode, ed25519PairFromSeed, ed25519Sign, ed25519Verify } from '@polkadot/util-crypto';
import { mnemonicToSeedSync, validateMnemonic } from 'bip39';

import { UNIVERSAL_WALLET_DERIVATION_PATHS } from '@/consts/universalWallet';
import {
  bytesToHex,
  deriveSlip10Ed25519KeyPair,
  takePublicKey,
  type Slip10Ed25519DerivationErrorCode,
} from '@/util/slip10Ed25519';

const MAX_SOLANA_SIGN_MESSAGE_BYTES = 64 * 1024;

export const SOLANA_DEFAULT_DERIVATION_PATH = UNIVERSAL_WALLET_DERIVATION_PATHS.solanaDefault;

type SolanaDerivationPayload = {
  mnemonic: string;
  /** The wallet password as BIP39 passphrase; '' for wallets without one and for every earlier address. */
  passphrase?: string;
  path?: string;
};

type SolanaSignPayload = SolanaDerivationPayload & {
  message: string | Uint8Array;
};

type SolanaDerivedAccount = {
  address: string;
  derivationPath: string;
  publicKey: Uint8Array;
  publicKeyHex: string;
};

type SolanaSignatureResult = SolanaDerivedAccount & {
  message: Uint8Array;
  signature: Uint8Array;
  signatureBase58: string;
  signatureHex: string;
};

export class SolanaKeyringError extends Error {
  constructor(
    readonly code: string,
    message: string = code,
    readonly details?: unknown
  ) {
    super(message);
    this.name = 'SolanaKeyringError';
  }
}

function deriveSolanaPair({ mnemonic, passphrase = '', path = SOLANA_DEFAULT_DERIVATION_PATH }: SolanaDerivationPayload) {
  const normalizedMnemonic = normalizeMnemonic(mnemonic);

  return deriveSlip10Ed25519KeyPair(
    mnemonicToSeedSync(normalizedMnemonic, passphrase),
    path,
    createSolanaPathError,
    ed25519PairFromSeed
  );
}

function publicAccount(publicKey: Uint8Array, path: string = SOLANA_DEFAULT_DERIVATION_PATH): SolanaDerivedAccount {
  return {
    address: base58Encode(publicKey),
    derivationPath: path,
    publicKey,
    publicKeyHex: bytesToHex(publicKey),
  };
}

export function deriveSolanaAccount(payload: SolanaDerivationPayload): SolanaDerivedAccount {
  return publicAccount(takePublicKey(deriveSolanaPair(payload)), payload.path);
}

export function deriveSolanaAddress(payload: SolanaDerivationPayload): string {
  return deriveSolanaAccount(payload).address;
}

export function signSolanaMessage({ message, ...payload }: SolanaSignPayload): SolanaSignatureResult {
  const pair = deriveSolanaPair(payload);
  let normalizedMessage: Uint8Array;
  let signature: Uint8Array;

  try {
    normalizedMessage = normalizeMessage(message);
    signature = ed25519Sign(normalizedMessage, pair);
  } finally {
    pair.secretKey.fill(0);
  }

  return {
    ...publicAccount(Uint8Array.from(pair.publicKey), payload.path),
    message: normalizedMessage,
    signature,
    signatureBase58: base58Encode(signature),
    signatureHex: bytesToHex(signature),
  };
}

export function verifySolanaMessageSignature({
  message,
  publicKey,
  signature,
}: {
  message: string | Uint8Array;
  publicKey: Uint8Array;
  signature: Uint8Array;
}): boolean {
  return ed25519Verify(normalizeMessage(message), signature, publicKey);
}

function normalizeMnemonic(mnemonic: string): string {
  const normalizedMnemonic = mnemonic.trim().replace(/\s+/g, ' ');

  if (!validateMnemonic(normalizedMnemonic)) throw new SolanaKeyringError('invalid_mnemonic');

  return normalizedMnemonic;
}

function normalizeMessage(message: string | Uint8Array): Uint8Array {
  const bytes = typeof message === 'string' ? new TextEncoder().encode(message) : new Uint8Array(message);

  if (bytes.length === 0) throw new SolanaKeyringError('empty_message');
  if (bytes.length > MAX_SOLANA_SIGN_MESSAGE_BYTES) throw new SolanaKeyringError('message_too_large');

  return bytes;
}

function createSolanaPathError(code: Slip10Ed25519DerivationErrorCode): SolanaKeyringError {
  return new SolanaKeyringError(code);
}

export {
  type SolanaDerivedAccount,
  type SolanaDerivationPayload,
  type SolanaSignatureResult,
  type SolanaSignPayload,
};
