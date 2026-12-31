import { generateKeyPair } from '@iroha/iroha-js/crypto';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync, validateMnemonic } from 'bip39';
import { UNIVERSAL_WALLET_DERIVATION_PATHS } from '@/consts/universalWallet';
import { encodeIrohaI105Address, parseIrohaI105Address, type IrohaKeyAlgorithm, type IrohaNetworkInput } from '@/util/iroha';
import { bytesToHex, deriveSlip10Ed25519Seed, type Slip10Ed25519DerivationErrorCode } from '@/util/slip10Ed25519';

export const IROHA_DEFAULT_DERIVATION_PATH = UNIVERSAL_WALLET_DERIVATION_PATHS.irohaDefault;

type IrohaDerivationPayload = {
  mnemonic: string;
  /** The wallet password as BIP39 passphrase; '' for wallets without one and for every earlier address. */
  passphrase?: string;
  path?: string;
  algorithm?: IrohaKeyAlgorithm;
};

type IrohaAddressDerivationPayload = IrohaDerivationPayload & {
  network?: IrohaNetworkInput;
};

type IrohaDerivedAccount = {
  derivationPath: string;
  publicKeyHex: string;
};

type IrohaDerivedSigningKey = IrohaDerivedAccount & {
  /** Signing material. For ML-DSA this is the expanded private key. Wipe after use. */
  privateKeySeed: Uint8Array;
};

type IrohaDerivedAddress = IrohaDerivedAccount & {
  address: string;
  /** The account ID, whose bytes depend on the network's data model. */
  canonicalHex: string;
};

export const deriveIrohaSigningKey = ({
  mnemonic,
  passphrase = '',
  path = IROHA_DEFAULT_DERIVATION_PATH,
  algorithm = 'ed25519',
}: IrohaDerivationPayload): IrohaDerivedSigningKey => {
  const normalizedMnemonic = mnemonic.trim().replace(/\s+/g, ' ');

  if (!validateMnemonic(normalizedMnemonic)) throw new Error('Invalid Iroha mnemonic');

  const seed = mnemonicToSeedSync(normalizedMnemonic, passphrase);
  try {
    const { publicKey, privateKey } = deriveSigningMaterial(seed, path, algorithm);

    try {
      const publicKeyHex = bytesToHex(publicKey);

      return {
        derivationPath: path,
        privateKeySeed: privateKey,
        publicKeyHex,
      };
    } catch (error) {
      privateKey.fill(0);
      throw error;
    }
  } finally {
    seed.fill(0);
  }
};

function deriveSigningMaterial(seed: Uint8Array, path: string, algorithm: IrohaKeyAlgorithm) {
  if (algorithm === 'secp256k1') {
    // BIP32 uses a separate master key domain from the SLIP-0010 Ed25519 tree.
    if (!/^m(?:\/\d+')+$/u.test(path)) throw createIrohaPathError('non_hardened_derivation_path');
    const root = HDKey.fromMasterSeed(seed);
    let child: HDKey | undefined;

    try {
      child = root.derive(path);
      if (!child.publicKey || !child.privateKey) throw new Error('iroha_private_key_unavailable');

      return { publicKey: child.publicKey, privateKey: Uint8Array.from(child.privateKey) };
    } finally {
      child?.wipePrivateData();
      root.wipePrivateData();
    }
  }

  if (algorithm !== 'ed25519' && algorithm !== 'ml-dsa' && algorithm !== 'ml-dsa-87') {
    throw new Error('unsupported_iroha_key_algorithm');
  }
  // The SDK preserves the Ed25519 seed and applies Iroha's suite-specific HKDF
  // before FIPS 204 key generation. Its own default is ML-DSA, so always be explicit.
  const childSeed = deriveSlip10Ed25519Seed(seed, path, createIrohaPathError);

  try {
    return generateKeyPair({ algorithm, seed: childSeed });
  } finally {
    childSeed.fill(0);
  }
}

export const deriveIrohaAccount = (payload: IrohaDerivationPayload): IrohaDerivedAccount => {
  const signingKey = deriveIrohaSigningKey(payload);
  try {
    const { privateKeySeed: _privateKeySeed, ...account } = signingKey;

    return account;
  } finally {
    signingKey.privateKeySeed.fill(0);
  }
};

export const deriveIrohaAddress = ({
  mnemonic,
  passphrase,
  path,
  network = 'taira',
  algorithm,
}: IrohaAddressDerivationPayload): IrohaDerivedAddress => {
  const account = deriveIrohaAccount({ mnemonic, passphrase, path, algorithm });

  const address = encodeIrohaI105Address(account.publicKeyHex, network);

  return { ...account, address, canonicalHex: parseIrohaI105Address(address, network).canonicalHex };
};

function createIrohaPathError(code: Slip10Ed25519DerivationErrorCode): Error {
  if (code === 'invalid_derivation_path') return new Error('Invalid Iroha derivation path');
  if (code === 'non_hardened_derivation_path') {
    return new Error('Iroha derivation path must use hardened segments only');
  }

  return new Error('Invalid Iroha derivation path index');
}
