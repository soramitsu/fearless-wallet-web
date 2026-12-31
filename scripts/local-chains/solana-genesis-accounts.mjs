// Genesis accounts for the local-chain Solana send tests: a funded wallet, an
// SPL mint and the wallet's associated token account holding that mint. Loaded
// into solana-test-validator with `--account`, so no CLI tooling or faucet is
// needed and nothing touches a public cluster.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha2';
import { base58 } from '@scure/base';

import paypalUsd from '../../tests/fixtures/solana/pyusd-mint.json' with { type: 'json' };

export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const ASSOCIATED_TOKEN_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

const MINT_BYTES = 82;
const TOKEN_ACCOUNT_BYTES = 165;
const MINT_RENT_LAMPORTS = 1_461_600;
const TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280;

const u64 = (value) => {
  const bytes = Buffer.alloc(8);

  bytes.writeBigUInt64LE(BigInt(value));

  return bytes;
};

const isOnCurve = (bytes) => {
  try {
    ed25519.ExtendedPoint.fromHex(bytes);

    return true;
  } catch {
    return false;
  }
};

export function findAssociatedTokenAddress(owner, mint, program = TOKEN_PROGRAM) {
  for (let bump = 255; bump >= 0; bump -= 1) {
    const candidate = sha256(
      Buffer.concat([
        base58.decode(owner),
        base58.decode(program),
        base58.decode(mint),
        Buffer.from([bump]),
        base58.decode(ASSOCIATED_TOKEN_PROGRAM),
        Buffer.from('ProgramDerivedAddress'),
      ])
    );

    if (!isOnCurve(candidate)) return base58.encode(candidate);
  }

  throw new Error('no associated token address');
}

export const randomSolanaAddress = () => base58.encode(ed25519.getPublicKey(randomBytes(32)));

const accountJson = (pubkey, { data = Buffer.alloc(0), lamports, owner }) => ({
  account: {
    data: [data.toString('base64'), 'base64'],
    executable: false,
    lamports,
    owner,
    rentEpoch: 0,
    space: data.length,
  },
  pubkey,
});

/**
 * Writes the account files and returns the `--account` arguments plus the
 * addresses the tests need.
 */
export async function writeSolanaGenesisAccounts({ directory, wallet, walletLamports, tokenDecimals = 6, tokenAmount }) {
  const accounts = [[wallet, accountJson(wallet, { lamports: walletLamports, owner: SYSTEM_PROGRAM })]];
  const createMint = (program, amounts, associated = false) => {
    const mint = randomSolanaAddress();
    const mintData = Buffer.concat([
      Buffer.from([1, 0, 0, 0]),
      Buffer.from(base58.decode(randomSolanaAddress())),
      u64(amounts.reduce((sum, value) => sum + value, 0n)),
      Buffer.from([tokenDecimals, 1]),
      Buffer.alloc(36),
    ]);
    if (mintData.length !== MINT_BYTES) throw new Error('unexpected mint layout');
    accounts.push([mint, accountJson(mint, { data: mintData, lamports: MINT_RENT_LAMPORTS, owner: program })]);

    for (const amount of amounts) {
      const address = associated ? findAssociatedTokenAddress(wallet, mint) : randomSolanaAddress();
      const data = Buffer.concat([
        Buffer.from(base58.decode(mint)),
        Buffer.from(base58.decode(wallet)),
        u64(amount),
        Buffer.alloc(36),
        Buffer.from([1]),
        Buffer.alloc(12),
        u64(0),
        Buffer.alloc(36),
      ]);

      if (data.length !== TOKEN_ACCOUNT_BYTES) throw new Error('unexpected token account layout');
      accounts.push([address, accountJson(address, { data, lamports: TOKEN_ACCOUNT_RENT_LAMPORTS, owner: program })]);
    }
    return mint;
  };

  const mint = createMint(TOKEN_PROGRAM, [tokenAmount], true);
  const walletTokenAccount = findAssociatedTokenAddress(wallet, mint);
  const amounts = [8_000_000n, 5_500_000n, 4_000_000n];
  const splitMint = createMint(TOKEN_PROGRAM, amounts);
  const splitMint2022 = createMint(TOKEN_2022_PROGRAM, amounts);
  // PayPal USD as mainnet holds it: a zero transfer fee, a hook without a program, a permanent delegate and more. The
  // wallet's account carries what the token program gives every new account of this mint: immutable owner (7), no
  // withheld fee (2) and an idle hook flag (15).
  accounts.push([paypalUsd.address, accountJson(paypalUsd.address, {
    data: Buffer.from(paypalUsd.data, 'base64'), lamports: paypalUsd.lamports, owner: paypalUsd.owner,
  })]);
  const paypalUsdAccount = findAssociatedTokenAddress(wallet, paypalUsd.address, TOKEN_2022_PROGRAM);
  accounts.push([paypalUsdAccount, accountJson(paypalUsdAccount, {
    data: Buffer.concat([
      Buffer.from(base58.decode(paypalUsd.address)), Buffer.from(base58.decode(wallet)), u64(20_000_000n),
      Buffer.alloc(36), Buffer.from([1]), Buffer.alloc(56),
      Buffer.from([2, 7, 0, 0, 0, 2, 0, 8, 0]), u64(0), Buffer.from([15, 0, 1, 0, 0]),
    ]),
    lamports: TOKEN_ACCOUNT_RENT_LAMPORTS * 2, owner: TOKEN_2022_PROGRAM,
  })]);
  const args = [];

  await fs.mkdir(directory, { recursive: true });

  for (const [pubkey, json] of accounts) {
    const file = path.join(directory, `${pubkey}.json`);

    await fs.writeFile(file, `${JSON.stringify(json)}\n`);
    args.push('--account', pubkey, file);
  }

  return { args, mint, paypalUsdMint: paypalUsd.address, splitMint, splitMint2022, walletTokenAccount };
}
