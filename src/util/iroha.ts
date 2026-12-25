import { secp256k1 } from '@noble/curves/secp256k1';
import { blake2b } from '@noble/hashes/blake2b';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';

export type IrohaNetworkKind = 'taira' | 'nexus' | 'dev' | 'custom';
export type IrohaNetworkInput = 'taira' | 'nexus' | 'dev' | number;
export type CanonicalIrohaNetwork = Extract<IrohaNetworkInput, 'taira' | 'nexus'>;
/** The data model that decides an account ID's bytes: 4 holds the public key, 5 commits to it. */
export type IrohaDataModel = 4 | 5;
export type IrohaAccountClass = 'single' | 'multisig' | 'protocol';

export type IrohaAddressErrorCode =
  | 'ERR_INVALID_LENGTH'
  | 'ERR_CHECKSUM_MISMATCH'
  | 'ERR_INVALID_HEX_ADDRESS'
  | 'ERR_MISSING_I105_SENTINEL'
  | 'ERR_I105_TOO_SHORT'
  | 'ERR_INVALID_I105_BASE'
  | 'ERR_INVALID_I105_CHAR'
  | 'ERR_INVALID_I105_DIGIT'
  | 'ERR_UNSUPPORTED_ADDRESS_FORMAT'
  | 'ERR_UNEXPECTED_NETWORK_PREFIX'
  | 'ERR_INVALID_I105_PREFIX'
  | 'ERR_INVALID_HEADER_VERSION'
  | 'ERR_INVALID_NORM_VERSION'
  | 'ERR_UNKNOWN_ADDRESS_CLASS'
  | 'ERR_UNEXPECTED_EXTENSION_FLAG'
  | 'ERR_UNKNOWN_CONTROLLER_TAG'
  | 'ERR_UNKNOWN_CURVE'
  | 'ERR_INVALID_PUBLIC_KEY'
  | 'ERR_UNEXPECTED_TRAILING_BYTES'
  | 'ERR_INVALID_CURVE_BYTE'
  | 'ERR_DECODE_RESOURCE_LIMIT'
  | 'ERR_UNKNOWN_DATA_MODEL';

type IrohaAddressBase = {
  chainDiscriminant: number;
  network: IrohaNetworkKind;
  canonicalHex: string;
  i105: string;
};

export type IrohaAddressDetails = IrohaAddressBase &
  (
    | { dataModel: 4; accountClass: 'single'; algorithm: IrohaKeyAlgorithm; publicKeyHex: string }
    | {
        dataModel: 5;
        accountClass: IrohaAccountClass;
        /** The suite named by the ID's curve byte. Absent for a shared account and for a suite the wallet cannot use. */
        algorithm?: IrohaKeyAlgorithm;
        /** An ID of data model 5 is a digest: its key cannot be read, only checked with `irohaAccountHasKey`. */
        publicKeyHex?: undefined;
      }
  );

const CHAIN_DISCRIMINANT_TAIRA = UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainDiscriminant;
const CHAIN_DISCRIMINANT_NEXUS = UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.chainDiscriminant;
const CHAIN_DISCRIMINANT_DEV = 0;
const I105_DISCRIMINANT_MAX = 0x3fff;
const I105_SENTINEL_SORA = 'sora';
const I105_SENTINEL_TEST = 'test';
const I105_SENTINEL_DEV = 'dev';
const I105_SENTINEL_FALLBACK_PREFIX = 'n';
const I105_CHECKSUM_LEN = 6;
const I105_BASE = 105;
const BECH32M_CONST = 0x2bc830a3;
const I105_HRP = 'snx';
const CONTROLLER_SINGLE_KEY_TAG = 0x00;
const CONTROLLER_EXTENDED_KEY_TAG = 0x02;
// I105 curve identifiers differ from the algorithm tags used on the transaction wire.
// These four key widths are distinct, so older wallets need no metadata migration.
export const irohaKeyCurves = {
  ed25519: { curve: 1, length: 32 },
  secp256k1: { curve: 4, length: 33 },
  'ml-dsa': { curve: 2, length: 1952 },
  'ml-dsa-87': { curve: 16, length: 2592 },
} as const;
export type IrohaKeyAlgorithm = keyof typeof irohaKeyCurves;
const KEY_SUITES = (Object.keys(irohaKeyCurves) as IrohaKeyAlgorithm[]).map((algorithm) => ({
  algorithm, ...irohaKeyCurves[algorithm],
}));
type KeySuite = (typeof KEY_SUITES)[number];

const MAX_KEY_LENGTH = Math.max(...KEY_SUITES.map(({ length }) => length));
const MAX_CANONICAL_LENGTH = MAX_KEY_LENGTH + 5;
const MAX_I105_PAYLOAD_LENGTH = Math.ceil((8 * MAX_CANONICAL_LENGTH) / Math.log2(I105_BASE)) + I105_CHECKSUM_LEN;
// The bound of the reference decoder. Longer text is refused before any work is done on it.
const MAX_I105_PAYLOAD_SYMBOLS = 16_384;

// Data model 5: `header · curve · BLAKE2b-384(preimage)` (hyperledger-iroha specs/account_id_commitment.md, section 2).
const ACCOUNT_ID_LENGTH = 50;
const ACCOUNT_ID_DIGEST_LENGTH = 48;
const ACCOUNT_ID_PERSONALIZATION = 'iroha:acct:id:v1';
const ACCOUNT_ID_SINGLE_HEADER = 0x04;
const ACCOUNT_CLASSES: readonly IrohaAccountClass[] = ['single', 'multisig', 'protocol'];
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const IROHA_POEM_KANA_HALFWIDTH = [
  '\uff72',
  '\uff9b',
  '\uff8a',
  '\uff86',
  '\uff8e',
  '\uff8d',
  '\uff84',
  '\uff81',
  '\uff98',
  '\uff87',
  '\uff99',
  '\uff66',
  '\uff9c',
  '\uff76',
  '\uff96',
  '\uff80',
  '\uff9a',
  '\uff7f',
  '\uff82',
  '\uff88',
  '\uff85',
  '\uff97',
  '\uff91',
  '\uff73',
  '\u30f0',
  '\uff89',
  '\uff75',
  '\uff78',
  '\uff94',
  '\uff8f',
  '\uff79',
  '\uff8c',
  '\uff7a',
  '\uff74',
  '\uff83',
  '\uff71',
  '\uff7b',
  '\uff77',
  '\uff95',
  '\uff92',
  '\uff90',
  '\uff7c',
  '\u30f1',
  '\uff8b',
  '\uff93',
  '\uff7e',
  '\uff7d',
] as const;
const I105_ALPHABET = [...BASE58_ALPHABET, ...IROHA_POEM_KANA_HALFWIDTH];
const I105_DIGIT_TABLE = new Map(I105_ALPHABET.map((symbol, index) => [symbol, index]));
const BECH32_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

export class IrohaAddressError extends Error {
  constructor(
    public readonly code: IrohaAddressErrorCode,
    message: string = code,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'IrohaAddressError';
  }
}

export const irohaKeyAlgorithm = (publicKeyHex: string): IrohaKeyAlgorithm =>
  keySuiteForBytes(normalizeHexBytes(publicKeyHex)).algorithm;

/** The data model of a network the wallet pins. Any other network has none, and its caller must name one. */
export const irohaDataModel = (network: IrohaNetworkInput): IrohaDataModel | undefined => {
  const discriminant = resolveNetworkDiscriminant(network);

  return Object.values(UNIVERSAL_WALLET_IROHA_NETWORKS).find(
    ({ chainDiscriminant }) => chainDiscriminant === discriminant
  )?.transactionWire.dataModelVersion;
};

const requireIrohaDataModel = (network: IrohaNetworkInput): IrohaDataModel => {
  const dataModel = irohaDataModel(network);

  if (dataModel === undefined) throw new IrohaAddressError('ERR_UNKNOWN_DATA_MODEL');

  return dataModel;
};

/** The account ID of a single key, as `0x` and lowercase hex. */
export const getIrohaCanonicalHex = (publicKeyHex: string, dataModel: IrohaDataModel): string =>
  bytesToHex(dataModel === 5 ? publicKeyToAccountId(publicKeyHex) : publicKeyToCanonicalBytes(publicKeyHex));

export const resolveCanonicalIrohaAddressNetwork = (chainId: unknown): CanonicalIrohaNetwork => {
  if (chainId === UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainId) return 'taira';
  if (chainId === UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.chainId) return 'nexus';

  throw new Error('unsupported_iroha_chain_id');
};

export const encodeIrohaI105Address = (
  publicKeyHex: string,
  network: IrohaNetworkInput,
  dataModel: IrohaDataModel = requireIrohaDataModel(network)
): string => encodeIrohaI105CanonicalHex(getIrohaCanonicalHex(publicKeyHex, dataModel), network);

export const encodeIrohaI105CanonicalHex = (canonicalHex: string, network: IrohaNetworkInput): string =>
  encodeI105Literal(resolveNetworkDiscriminant(network), normalizeHexBytes(canonicalHex));

/**
 * Reads an I105 address in the format of its network: of `expectedNetwork`, else of the network its prefix names. An
 * address in the other format is refused with `ERR_INVALID_NORM_VERSION`; see `irohaAddressFormat`. A network the
 * wallet does not pin needs an explicit `dataModel`.
 */
export const parseIrohaI105Address = (
  address: string,
  expectedNetwork?: IrohaNetworkInput,
  dataModel?: IrohaDataModel
): IrohaAddressDetails => {
  if (!address || address !== address.trim()) throw new IrohaAddressError('ERR_UNSUPPORTED_ADDRESS_FORMAT');
  if (address.startsWith('0x') || address.startsWith('0X')) throw new IrohaAddressError('ERR_UNSUPPORTED_ADDRESS_FORMAT');

  const { chainDiscriminant, canonicalBytes } = decodeI105Literal(address);
  const expectedDiscriminant =
    expectedNetwork === undefined ? undefined : resolveNetworkDiscriminant(expectedNetwork);

  if (expectedDiscriminant !== undefined && chainDiscriminant !== expectedDiscriminant) {
    throw new IrohaAddressError('ERR_UNEXPECTED_NETWORK_PREFIX', 'ERR_UNEXPECTED_NETWORK_PREFIX', {
      expected: expectedDiscriminant,
      found: chainDiscriminant,
    });
  }

  const account = parseCanonicalAccount(canonicalBytes, dataModel ?? requireIrohaDataModel(chainDiscriminant));
  const i105 = encodeI105Literal(chainDiscriminant, canonicalBytes);

  if (i105 !== address) throw new IrohaAddressError('ERR_UNSUPPORTED_ADDRESS_FORMAT');

  return {
    chainDiscriminant,
    network: networkFromDiscriminant(chainDiscriminant),
    canonicalHex: bytesToHex(canonicalBytes),
    ...account,
    i105,
  };
};

const parseCanonicalAccount = (canonicalBytes: Uint8Array, dataModel: IrohaDataModel) => {
  if (dataModel === 5) return { dataModel, ...parseIrohaAccountId(canonicalBytes) } as const;

  const publicKeyHex = decodeIrohaSingleKey(canonicalBytes);

  return { dataModel, accountClass: 'single', algorithm: irohaKeyAlgorithm(publicKeyHex), publicKeyHex } as const;
};

/** Reads an account ID of data model 5. Everything the ID says is its class and, for a single key, its suite. */
export const parseIrohaAccountId = (
  id: Uint8Array
): { accountClass: IrohaAccountClass; algorithm?: IrohaKeyAlgorithm } => {
  if (id.length === 0) throw new IrohaAddressError('ERR_INVALID_LENGTH');

  const [header, curve] = id;
  const accountClass = ACCOUNT_CLASSES[(header >> 3) & 0b11];

  if ((header & 1) === 1) throw new IrohaAddressError('ERR_UNEXPECTED_EXTENSION_FLAG');
  if (!accountClass) throw new IrohaAddressError('ERR_UNKNOWN_ADDRESS_CLASS');
  if (header >> 5 !== 0) throw new IrohaAddressError('ERR_INVALID_HEADER_VERSION');
  if (((header >> 1) & 0b11) !== 2) throw new IrohaAddressError('ERR_INVALID_NORM_VERSION');
  if (id.length !== ACCOUNT_ID_LENGTH) throw new IrohaAddressError('ERR_INVALID_LENGTH');
  // Only a single key names its curve. A curve the wallet does not know is still an account that can be shown.
  if ((accountClass === 'single') === (curve === 0)) throw new IrohaAddressError('ERR_INVALID_CURVE_BYTE');

  const algorithm = KEY_SUITES.find((suite) => suite.curve === curve)?.algorithm;

  return algorithm ? { accountClass, algorithm } : { accountClass };
};

/** Reads the canonical hex form of an account ID of data model 5: `0x` and lowercase digits, nothing else. */
export const parseIrohaAccountIdHex = (hex: string): ReturnType<typeof parseIrohaAccountId> => {
  if (!/^0x(?:[0-9a-f]{2})*$/u.test(hex)) throw new IrohaAddressError('ERR_INVALID_HEX_ADDRESS');

  return parseIrohaAccountId(hex.length === 2 ? new Uint8Array() : normalizeHexBytes(hex));
};

/** Whether this key controls the account. In data model 5 the ID is computed again from the key and compared. */
export const irohaAccountHasKey = (address: string, publicKeyHex: string, network: IrohaNetworkInput): boolean => {
  try {
    return encodeIrohaI105Address(publicKeyHex, network) === parseIrohaI105Address(address, network).i105;
  } catch {
    return false;
  }
};

/**
 * How a well-formed address of this network relates to the network's present format: `retired` when it was written
 * before the ledger moved to a newer data model, `newer` when the ledger does not run that model. Undefined for text
 * that is no address of this network in either format.
 */
export const irohaAddressFormat = (
  address: string,
  network: IrohaNetworkInput
): 'current' | 'retired' | 'newer' | undefined => {
  const current = irohaDataModel(network);

  if (current === undefined) return undefined;
  if (isIrohaI105Address(address, network)) return 'current';
  try {
    parseIrohaI105Address(address, network, current === 5 ? 4 : 5);

    return current === 5 ? 'retired' : 'newer';
  } catch {
    return undefined;
  }
};

/** The key written in an address of data model 4 of this network, or of any network. No other address has one. */
export const irohaAddressPublicKey = (address: string | undefined, network?: IrohaNetworkInput): string | undefined => {
  if (!address) return undefined;
  try {
    return parseIrohaI105Address(address, network, 4).publicKeyHex;
  } catch {
    return undefined;
  }
};

/** Whether the address, in either format and on the network its prefix names, is this key's account. */
export const irohaAddressBelongsTo = (address: string, publicKeyHex: string): boolean => {
  try {
    const key = irohaAddressPublicKey(address);

    if (key) return key === normalizeIrohaPublicKeyHex(publicKeyHex);

    return parseIrohaI105Address(address, undefined, 5).canonicalHex === getIrohaCanonicalHex(publicKeyHex, 5);
  } catch {
    return false;
  }
};

type StoredIrohaAccount = { publicKeyHex?: string; addresses?: readonly (string | undefined)[] };

/** The key of a stored account: the stored one, else the one written in a stored address of this network. */
export const storedIrohaPublicKey = (
  { publicKeyHex, addresses = [] }: StoredIrohaAccount,
  network: IrohaNetworkInput
): string | undefined =>
  publicKeyHex
    ? normalizeIrohaPublicKeyHex(publicKeyHex)
    : addresses.map((address) => irohaAddressPublicKey(address, network)).find(Boolean);

/**
 * A stored account's address on a network. It is computed from the account's key, because the same key has another
 * address after a ledger moves to a newer data model: a stored address is used only when it is in the present format
 * and no key is known. An address of data model 4 supplies its own key.
 */
export const resolveIrohaAddress = (account: StoredIrohaAccount, network: IrohaNetworkInput): string | undefined => {
  try {
    const key = storedIrohaPublicKey(account, network);

    if (key) return encodeIrohaI105Address(key, network);

    return account.addresses?.find((address) => address && isIrohaI105Address(address, network));
  } catch {
    return undefined;
  }
};

/**
 * The present address of a stored account descriptor. Undefined when the stored address is not its key's in either
 * format: then nothing says which of the two is the account. A ledger can also go back to its earlier format, as Taira
 * did in December 2026; an address saved in between holds no key, so it needs the stored one.
 */
export const presentIrohaAddress = (
  { publicKeyHex, address }: { publicKeyHex?: string; address: string },
  network: IrohaNetworkInput
): string | undefined => {
  if (!irohaAddressFormat(address, network)) return undefined;
  if (publicKeyHex && !irohaAddressBelongsTo(address, publicKeyHex)) return undefined;

  return resolveIrohaAddress({ publicKeyHex, addresses: [address] }, network);
};

/** The address the same key had on this network before it moved to data model 5. */
export const retiredIrohaAddress = (publicKeyHex: string, network: IrohaNetworkInput): string | undefined =>
  irohaDataModel(network) === 5 ? encodeIrohaI105Address(publicKeyHex, network, 4) : undefined;

export const getIrohaAddressNetwork = (address: string): IrohaNetworkKind | null => {
  try {
    return parseIrohaI105Address(address).network;
  } catch {
    return null;
  }
};

export const isIrohaI105Address = (address: string, expectedNetwork?: IrohaNetworkInput): boolean => {
  try {
    parseIrohaI105Address(address, expectedNetwork);

    return true;
  } catch {
    return false;
  }
};

const resolveNetworkDiscriminant = (network: IrohaNetworkInput): number => {
  if (network === 'taira') return CHAIN_DISCRIMINANT_TAIRA;
  if (network === 'nexus') return CHAIN_DISCRIMINANT_NEXUS;
  if (network === 'dev') return CHAIN_DISCRIMINANT_DEV;
  if (!Number.isInteger(network) || network < 0 || network > I105_DISCRIMINANT_MAX) {
    throw new IrohaAddressError('ERR_INVALID_I105_PREFIX');
  }

  return network;
};

const networkFromDiscriminant = (discriminant: number): IrohaNetworkKind => {
  if (discriminant === CHAIN_DISCRIMINANT_TAIRA) return 'taira';
  if (discriminant === CHAIN_DISCRIMINANT_NEXUS) return 'nexus';
  if (discriminant === CHAIN_DISCRIMINANT_DEV) return 'dev';

  return 'custom';
};

const sentinelForDiscriminant = (discriminant: number): string => {
  if (discriminant === CHAIN_DISCRIMINANT_NEXUS) return I105_SENTINEL_SORA;
  if (discriminant === CHAIN_DISCRIMINANT_TAIRA) return I105_SENTINEL_TEST;
  if (discriminant === CHAIN_DISCRIMINANT_DEV) return I105_SENTINEL_DEV;

  return `${I105_SENTINEL_FALLBACK_PREFIX}${discriminant}`;
};

const discriminantFromSentinel = (input: string): number | null => {
  if (input.startsWith(I105_SENTINEL_SORA)) return CHAIN_DISCRIMINANT_NEXUS;
  if (input.startsWith(I105_SENTINEL_TEST)) return CHAIN_DISCRIMINANT_TAIRA;
  if (input.startsWith(I105_SENTINEL_DEV)) return CHAIN_DISCRIMINANT_DEV;
  if (!input.startsWith(I105_SENTINEL_FALLBACK_PREFIX)) return null;

  const digits = Array.from(input.slice(1))
    .slice(0, 5)
    .filter((char, index, chars) => {
      if (!/^\d$/.test(char)) return false;

      return chars.slice(0, index).every((previous) => /^\d$/.test(previous));
    })
    .join('');

  if (!digits) return null;

  const discriminant = Number(digits);

  return Number.isInteger(discriminant) && discriminant <= I105_DISCRIMINANT_MAX ? discriminant : null;
};

const encodeI105Literal = (chainDiscriminant: number, canonicalBytes: Uint8Array): string => {
  const digits = encodeBaseN(canonicalBytes, I105_BASE);
  const checksum = i105ChecksumDigits(canonicalBytes);

  return `${sentinelForDiscriminant(chainDiscriminant)}${[...digits, ...checksum].map(i105DigitSymbol).join('')}`;
};

const decodeI105Literal = (input: string): { chainDiscriminant: number; canonicalBytes: Uint8Array } => {
  const chainDiscriminant = discriminantFromSentinel(input);

  if (chainDiscriminant === null) throw new IrohaAddressError('ERR_MISSING_I105_SENTINEL');

  const sentinel = sentinelForDiscriminant(chainDiscriminant);

  if (!input.startsWith(sentinel)) throw new IrohaAddressError('ERR_UNSUPPORTED_ADDRESS_FORMAT');

  return {
    chainDiscriminant,
    canonicalBytes: decodeI105Payload(input.slice(sentinel.length)),
  };
};

const decodeI105Payload = (payload: string): Uint8Array => {
  if (payload.length > MAX_I105_PAYLOAD_SYMBOLS) throw new IrohaAddressError('ERR_DECODE_RESOURCE_LIMIT');
  if (payload.length > MAX_I105_PAYLOAD_LENGTH) throw new IrohaAddressError('ERR_INVALID_LENGTH');
  const digits = i105PayloadDigits(payload);

  if (digits.length <= I105_CHECKSUM_LEN) throw new IrohaAddressError('ERR_I105_TOO_SHORT');

  const splitAt = digits.length - I105_CHECKSUM_LEN;
  const canonicalBytes = decodeBaseN(digits.slice(0, splitAt), I105_BASE);
  const expected = i105ChecksumDigits(canonicalBytes);

  if (!arraysEqual(digits.slice(splitAt), expected)) throw new IrohaAddressError('ERR_CHECKSUM_MISMATCH');

  return canonicalBytes;
};

const i105PayloadDigits = (payload: string): number[] => {
  const digits: number[] = [];

  for (const char of Array.from(payload)) {
    const digit = I105_DIGIT_TABLE.get(char);

    if (digit === undefined) throw new IrohaAddressError('ERR_INVALID_I105_CHAR', 'ERR_INVALID_I105_CHAR', char);

    digits.push(digit);
  }

  return digits;
};

const i105DigitSymbol = (digit: number): string => {
  const symbol = I105_ALPHABET[digit];

  if (symbol === undefined) throw new IrohaAddressError('ERR_INVALID_I105_DIGIT', 'ERR_INVALID_I105_DIGIT', digit);

  return symbol;
};

// A post-quantum I105 literal can be over 3,000 symbols. Use native big-integer
// operations for the public address conversion to avoid millions of JS loop iterations.
const encodeBaseN = (bytes: Uint8Array, base: number): number[] => {
  if (!bytes.length || bytes.length > MAX_CANONICAL_LENGTH) throw new IrohaAddressError('ERR_INVALID_LENGTH');
  const radix = BigInt(base);
  const digits: number[] = [];

  for (let value = BigInt(bytesToHex(bytes)); value > 0n; value /= radix) {
    digits.push(Number(value % radix));
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    digits.push(0);
  }

  return digits.reverse();
};

const decodeBaseN = (digits: number[], base: number): Uint8Array => {
  const radix = BigInt(base);
  let value = 0n;
  let zeroes = 0;

  // Each digit has already been validated against the fixed I105 alphabet.
  for (const digit of digits) {
    if (value === 0n && digit === 0) zeroes += 1;
    value = value * radix + BigInt(digit);
  }
  if (value === 0n) return new Uint8Array(zeroes);

  const hex = value.toString(16);

  return normalizeHexBytes('00'.repeat(zeroes) + (hex.length % 2 ? '0' : '') + hex);
};

const i105ChecksumDigits = (canonicalBytes: Uint8Array): number[] => {
  const data = convertToBase32(canonicalBytes);
  const values = [...expandHrp(I105_HRP), ...data, ...Array(I105_CHECKSUM_LEN).fill(0)];
  const polymod = bech32Polymod(values) ^ BECH32M_CONST;

  return Array.from({ length: I105_CHECKSUM_LEN }, (_, index) => (polymod >>> (5 * (I105_CHECKSUM_LEN - 1 - index))) & 0x1f);
};

const convertToBase32 = (bytes: Uint8Array): number[] => {
  let accumulator = 0;
  let bits = 0;
  const result: number[] = [];

  for (const byte of bytes) {
    accumulator = (accumulator << 8) | byte;
    bits += 8;

    while (bits >= 5) {
      bits -= 5;
      result.push((accumulator >> bits) & 0x1f);
    }
  }

  if (bits > 0) result.push((accumulator << (5 - bits)) & 0x1f);

  return result;
};

const bech32Polymod = (values: number[]): number => {
  let checksum = 1;

  for (const value of values) {
    const top = checksum >>> 25;

    checksum = (((checksum & 0x1ffffff) << 5) ^ value) >>> 0;

    for (let index = 0; index < BECH32_GENERATORS.length; index += 1) {
      if (((top >>> index) & 1) === 1) checksum = (checksum ^ BECH32_GENERATORS[index]) >>> 0;
    }
  }

  return checksum >>> 0;
};

const expandHrp = (hrp: string): number[] => [
  ...Array.from(hrp, (char) => char.charCodeAt(0) >> 5),
  0,
  ...Array.from(hrp, (char) => char.charCodeAt(0) & 31),
];

export const decodeIrohaSingleKey = (canonicalBytes: Uint8Array): string => {
  if (canonicalBytes.length === 0) throw new IrohaAddressError('ERR_INVALID_LENGTH');

  const header = canonicalBytes[0];
  const version = header >> 5;
  const classBits = (header >> 3) & 0b11;
  const normVersion = (header >> 1) & 0b11;
  const extFlag = (header & 1) === 1;

  if (extFlag) throw new IrohaAddressError('ERR_UNEXPECTED_EXTENSION_FLAG');
  if (version !== 0) throw new IrohaAddressError('ERR_INVALID_HEADER_VERSION', 'ERR_INVALID_HEADER_VERSION', version);
  if (normVersion !== 1) throw new IrohaAddressError('ERR_INVALID_NORM_VERSION', 'ERR_INVALID_NORM_VERSION', normVersion);
  if (classBits !== 0) throw new IrohaAddressError('ERR_UNKNOWN_ADDRESS_CLASS', 'ERR_UNKNOWN_ADDRESS_CLASS', classBits);

  const tag = canonicalBytes[1];
  const curve = canonicalBytes[2];
  const extended = tag === CONTROLLER_EXTENDED_KEY_TAG;
  const offset = extended ? 5 : 4;

  if (canonicalBytes.length < offset) throw new IrohaAddressError('ERR_INVALID_LENGTH');
  if (tag !== CONTROLLER_SINGLE_KEY_TAG && !extended) {
    throw new IrohaAddressError('ERR_UNKNOWN_CONTROLLER_TAG', 'ERR_UNKNOWN_CONTROLLER_TAG', tag);
  }
  const suite = KEY_SUITES.find((entry) => entry.curve === curve && (entry.length > 255) === extended);

  if (!suite) throw new IrohaAddressError('ERR_UNKNOWN_CURVE', 'ERR_UNKNOWN_CURVE', curve);
  const length = extended ? (canonicalBytes[3] << 8) | canonicalBytes[4] : canonicalBytes[3];

  if (length !== suite.length || canonicalBytes.length < offset + length) throw new IrohaAddressError('ERR_INVALID_LENGTH');
  if (canonicalBytes.length !== offset + length) throw new IrohaAddressError('ERR_UNEXPECTED_TRAILING_BYTES');

  const publicKey = canonicalBytes.subarray(offset);

  validateIrohaKey(suite, publicKey);
  return bytesToHex(publicKey).slice(2);
};

function validateIrohaKey(suite: KeySuite, key: Uint8Array): void {
  if (suite.algorithm === 'secp256k1' && !secp256k1.utils.isValidPublicKey(key, true)) {
    throw new IrohaAddressError('ERR_INVALID_PUBLIC_KEY');
  }
  if ((suite.algorithm === 'ml-dsa' || suite.algorithm === 'ml-dsa-87') && key.every((byte) => byte === 0)) {
    throw new IrohaAddressError('ERR_INVALID_PUBLIC_KEY');
  }
}

function keySuiteForBytes(key: Uint8Array): KeySuite {
  const suite = KEY_SUITES.find(({ length }) => length === key.length);

  if (!suite) throw new IrohaAddressError('ERR_INVALID_LENGTH');
  validateIrohaKey(suite, key);
  return suite;
}

const publicKeyToCanonicalBytes = (publicKeyHex: string): Uint8Array => {
  const publicKey = normalizeHexBytes(publicKeyHex);
  const { length, curve } = keySuiteForBytes(publicKey);
  const prefix = length > 255
    ? [0x02, CONTROLLER_EXTENDED_KEY_TAG, curve, length >> 8, length & 0xff]
    : [0x02, CONTROLLER_SINGLE_KEY_TAG, curve, length];
  const canonical = new Uint8Array(prefix.length + length);

  canonical.set(prefix);
  canonical.set(publicKey, prefix.length);

  return canonical;
};

/** The digest of an account ID: unkeyed BLAKE2b-384 with the protocol's personalization and no salt. */
export const irohaAccountIdDigest = (preimage: Uint8Array): Uint8Array =>
  blake2b(preimage, { dkLen: ACCOUNT_ID_DIGEST_LENGTH, personalization: ACCOUNT_ID_PERSONALIZATION });

const publicKeyToAccountId = (publicKeyHex: string): Uint8Array => {
  // The preimage is the ID of data model 4 with this data model's header.
  const preimage = publicKeyToCanonicalBytes(publicKeyHex);

  preimage[0] = ACCOUNT_ID_SINGLE_HEADER;
  const id = new Uint8Array(ACCOUNT_ID_LENGTH);

  id.set([ACCOUNT_ID_SINGLE_HEADER, preimage[2]]);
  id.set(irohaAccountIdDigest(preimage), 2);

  return id;
};

const normalizeIrohaPublicKeyHex = (publicKeyHex: string): string =>
  bytesToHex(normalizeHexBytes(publicKeyHex)).slice(2);

const normalizeHexBytes = (value: string): Uint8Array => {
  const hex = value.startsWith('0x') || value.startsWith('0X') ? value.slice(2) : value;

  if (hex.length > MAX_CANONICAL_LENGTH * 2) throw new IrohaAddressError('ERR_INVALID_LENGTH');
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    throw new IrohaAddressError('ERR_INVALID_HEX_ADDRESS');
  }

  return new Uint8Array(hex.match(/.{2}/g)!.map((byte) => Number.parseInt(byte, 16)));
};

const bytesToHex = (bytes: Uint8Array): string =>
  `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;

const arraysEqual = (left: number[] | Uint8Array, right: number[] | Uint8Array): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);
