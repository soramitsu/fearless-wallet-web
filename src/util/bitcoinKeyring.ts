import { base58, bech32 } from '@scure/base';
import { HDKey } from '@scure/bip32';
import { ripemd160 } from '@noble/hashes/legacy';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { mnemonicToSeedSync } from 'bip39';
import type { KeypairType } from '@subwallet/keyring/types';
import { isBip49Path } from '@/util/bitcoin';

export const BITCOIN_MAINNET_FIRST_RECEIVE_PATH = "m/84'/0'/0'/0/0";
export const BITCOIN_TESTNET_FIRST_RECEIVE_PATH = "m/84'/1'/0'/0/0";
export const BITCOIN_MAINNET_KEYPAIR_TYPE = 'bitcoin-84' as KeypairType;
export const BITCOIN_TESTNET_KEYPAIR_TYPE = 'bittest-84' as KeypairType;

export type BitcoinDerivationNetwork = 'mainnet' | 'testnet';

export type BitcoinDerivedKey = {
  address: string;
  path: string;
  privateKey: Uint8Array;
  publicKey: Uint8Array;
};

const networkDefaults = {
  mainnet: {
    keypairType: BITCOIN_MAINNET_KEYPAIR_TYPE,
    path: BITCOIN_MAINNET_FIRST_RECEIVE_PATH,
  },
  testnet: {
    keypairType: BITCOIN_TESTNET_KEYPAIR_TYPE,
    path: BITCOIN_TESTNET_FIRST_RECEIVE_PATH,
  },
} satisfies Record<BitcoinDerivationNetwork, { keypairType: KeypairType; path: string }>;

const normalizeDerivationPath = (path: string): string => (path.startsWith('/') ? path : `/${path}`);
const assertBip32Index = (value: number, label: string): void => {
  if (!Number.isInteger(value) || value < 0 || value > 0x7fffffff) throw new Error(`Invalid Bitcoin ${label} index`);
};

export const getBitcoinKeypairType = (network: BitcoinDerivationNetwork = 'mainnet'): KeypairType =>
  networkDefaults[network].keypairType;

export const getBitcoinFirstReceivePath = (network: BitcoinDerivationNetwork = 'mainnet'): string =>
  networkDefaults[network].path;

export const getBitcoinReceivePath = (
  network: BitcoinDerivationNetwork = 'mainnet',
  index = 0,
  change = 0,
  purpose: 84 | 49 = 84
): string => {
  assertBip32Index(index, 'receive');
  if (change !== 0 && change !== 1) throw new Error('Invalid Bitcoin change index');

  const coinType = network === 'mainnet' ? 0 : 1;

  if (purpose !== 84 && purpose !== 49) throw new Error('Invalid Bitcoin purpose');
  return `m/${purpose}'/${coinType}'/0'/${change}/${index}`;
};

export const buildBitcoinReceiveSuri = ({
  mnemonicOrSeed,
  network = 'mainnet',
  path,
}: {
  mnemonicOrSeed: string;
  network?: BitcoinDerivationNetwork;
  path?: string;
}): string => `${mnemonicOrSeed.trim()}${normalizeDerivationPath(path ?? getBitcoinFirstReceivePath(network))}`;

const hash160 = (value: Uint8Array): Uint8Array => ripemd160(sha256(value));

// The passphrase is the wallet password (BIP39 normalises it with NFKD); '' derives the accounts of every
// earlier version.
const deriveKey = (
  mnemonicOrSeed: string,
  path: string,
  passphrase = ''
): { privateKey: Uint8Array; publicKey: Uint8Array } => {
  const seed = mnemonicToSeedSync(mnemonicOrSeed.trim(), passphrase);
  let root: HDKey | undefined;
  let child: HDKey | undefined;
  try {
    root = HDKey.fromMasterSeed(seed);
    child = root.derive(path);
    const publicKey = child.publicKey;
    if (!publicKey) throw new Error(`Unable to derive Bitcoin public key for path ${path}`);
    const privateKey = child.privateKey;
    if (!privateKey) throw new Error(`Unable to derive Bitcoin private key for path ${path}`);

    // The child owns its bytes. Hand out an independent, writable copy.
    return { privateKey: Uint8Array.from(privateKey), publicKey };
  } finally {
    seed.fill(0);
    child?.wipePrivateData();
    if (root !== child) root?.wipePrivateData();
  }
};

const encodeP2wpkhAddress = (publicKey: Uint8Array, network: BitcoinDerivationNetwork): string =>
  bech32.encode(network === 'mainnet' ? 'bc' : 'tb', [0, ...bech32.toWords(hash160(publicKey))]);

const encodeWrappedAddress = (publicKey: Uint8Array, network: BitcoinDerivationNetwork): string => {
  const redeemScript = Uint8Array.of(0, 20, ...hash160(publicKey));
  const payload = Uint8Array.of(network === 'mainnet' ? 5 : 196, ...hash160(redeemScript));
  return base58.encode(Uint8Array.of(...payload, ...sha256(sha256(payload)).slice(0, 4)));
};

/** The caller owns the returned private key and must clear it after use. */
export const deriveBitcoinKey = ({
  mnemonicOrSeed,
  network = 'mainnet',
  passphrase,
  path,
}: {
  mnemonicOrSeed: string;
  network?: BitcoinDerivationNetwork;
  passphrase?: string;
  path?: string;
}): BitcoinDerivedKey => {
  const receivePath = path ?? getBitcoinFirstReceivePath(network);
  const wrapped = isBip49Path(receivePath, network);
  if (/^m\/49(?:'|\/|$)/u.test(receivePath) && !wrapped) throw new Error('Invalid Bitcoin BIP49 path');
  const key = deriveKey(mnemonicOrSeed, receivePath, passphrase);

  try {
    return {
      ...key,
      address: (wrapped ? encodeWrappedAddress : encodeP2wpkhAddress)(key.publicKey, network),
      path: receivePath,
    };
  } catch (error) {
    key.privateKey.fill(0);
    throw error;
  }
};

/**
 * Whether the account signs with any of these public keys: it derives each key of its native and wrapped branches below
 * `limit`.
 */
export const isBitcoinAccountKey = ({
  limit,
  mnemonicOrSeed,
  network = 'mainnet',
  passphrase = '',
  publicKeys,
}: {
  limit: number;
  mnemonicOrSeed: string;
  network?: BitcoinDerivationNetwork;
  passphrase?: string;
  publicKeys: Uint8Array[];
}): boolean => {
  const wanted = new Set(publicKeys.map(bytesToHex));
  if (!wanted.size) return false;

  const seed = mnemonicToSeedSync(mnemonicOrSeed.trim(), passphrase);
  const root = HDKey.fromMasterSeed(seed);
  const branches = ([84, 49] as const).flatMap((purpose) => {
    const account = root.derive(getBitcoinReceivePath(network, 0, 0, purpose).split('/').slice(0, 4).join('/'));
    // The search needs no private key.
    const watched = HDKey.fromExtendedKey(account.publicExtendedKey);

    account.wipePrivateData();
    return [watched.deriveChild(0), watched.deriveChild(1)];
  });

  seed.fill(0);
  root.wipePrivateData();

  for (let index = 0; index < limit; index += 1) {
    if (branches.some((branch) => wanted.has(bytesToHex(branch.deriveChild(index).publicKey!)))) return true;
  }

  return false;
};

export const deriveBitcoinReceiveAddress = ({
  mnemonicOrSeed,
  network = 'mainnet',
  passphrase,
  path,
}: {
  mnemonicOrSeed: string;
  network?: BitcoinDerivationNetwork;
  passphrase?: string;
  path?: string;
}): string => {
  const key = deriveBitcoinKey({ mnemonicOrSeed, network, passphrase, path });
  key.privateKey.fill(0);
  return key.address;
};
