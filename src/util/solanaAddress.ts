import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha2';
import { base58Decode, base58Encode } from '@polkadot/util-crypto';

const SOLANA_PUBKEY_BYTES = 32;
const SPL_TOKEN_PROGRAM_ADDRESS = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM_ADDRESS = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const ASSOCIATED_TOKEN_PROGRAM_ADDRESS = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const PDA_MARKER = new TextEncoder().encode('ProgramDerivedAddress');

function deriveAssociatedTokenAddress({
  mint,
  owner,
  tokenProgramId = SPL_TOKEN_PROGRAM_ADDRESS,
}: {
  mint: string;
  owner: string;
  tokenProgramId?: string;
}): string {
  const address = findSolanaProgramAddress(
    [
      decodeSolanaPubkey(owner, 'invalid_solana_recipient'),
      decodeSolanaPubkey(tokenProgramId, 'unsupported_solana_asset'),
      decodeSolanaPubkey(mint, 'unsupported_solana_asset'),
    ],
    decodeSolanaPubkey(ASSOCIATED_TOKEN_PROGRAM_ADDRESS, 'unsupported_solana_asset')
  );

  return base58Encode(address);
}

function findSolanaProgramAddress(seeds: Uint8Array[], programId: Uint8Array): Uint8Array {
  for (let bump = 255; bump >= 0; bump -= 1) {
    const candidate = sha256(concatBytes(...seeds, new Uint8Array([bump]), programId, PDA_MARKER));

    if (!isOnEd25519Curve(candidate)) return candidate;
  }

  throw new Error('invalid_solana_pda');
}

function isOnEd25519Curve(publicKey: Uint8Array): boolean {
  try {
    ed25519.ExtendedPoint.fromHex(publicKey);

    return true;
  } catch {
    return false;
  }
}

function decodeSolanaPubkey(address: string, errorCode: string): Uint8Array {
  try {
    const bytes = base58Decode(address);

    if (bytes.length !== SOLANA_PUBKEY_BYTES) throw new Error(errorCode);

    return bytes;
  } catch {
    throw new Error(errorCode);
  }
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;

  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }

  return result;
}

export {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  SPL_TOKEN_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
  concatBytes,
  decodeSolanaPubkey,
  deriveAssociatedTokenAddress,
  isOnEd25519Curve,
};
