// @subwallet/keyring 0.1.14 keeps a pair's key material in createPair's closure. Locking replaced only the secret key
// with an empty array: the BIP-39 entropy stayed, and in a decrypted pair it is a view into the decrypted PKCS#8 buffer,
// so the whole plaintext (secret key included) stayed reachable after the wallet locked, for as long as the background
// ran. Every re-decode (each unlock, backup and export) also dropped the previous plaintext without clearing it.
//
// This rewrites the pair module, as an ES module or CommonJS, wherever it is installed, so that:
// - lock, and exportMnemonic before it decodes again, zero the secret key, the entropy and the decrypted buffer's
//   secret and entropy bytes, then drop them;
// - a decode zeroes the key material it replaces, and only after it succeeded, so a wrong password changes nothing;
// - the public key is copied out of the decrypted buffer, so nothing keeps the zeroed buffer alive;
// - haveEntropy answers as before (whether the last creation or decode had entropy), also once the pair is locked:
//   account lists and imports read it on locked pairs to tell a phrase wallet from a key wallet.
// A pair module of another shape, or another copy of the pair code (such as the package's prebuilt bundle), fails the
// build rather than ship a lock that leaves keys in memory. Like keystore-scrypt-params.mjs, this rewrites the package
// as the build and the tests load it, so the installed package and yarn.lock stay as they are.
//
// Not covered: copies made outside the pair, such as the plaintext encodePair builds while re-encrypting a key and an
// exported phrase string.
const PAIR = /\/node_modules\/(?:.+\/)?@subwallet\/keyring\/(?:cjs\/)?pair\/index\.js$/u;
const PACKAGE = /\/node_modules\/(?:.+\/)?@subwallet\/keyring\//u;
const PAIR_CODE = 'Cannot export mnemonic on a locked keypair';

const DECODE = new RegExp(
  [
    String.raw`const decodePkcs8 = \(passphrase, userEncoded\) => \{`,
    String.raw`const decoded = (decodePair|\(0, _decode\.decodePair\))\(passphrase, userEncoded \|\| encoded, encTypes\);`,
    String.raw`if \(decoded\.secretKey\.length === 64 \|\| decoded\.secretKey\.length === 96\) \{`,
    String.raw`\/\/ 96 for cardano`,
    String.raw`publicKey = decoded\.publicKey;`,
    String.raw`secretKey = decoded\.secretKey;`,
    String.raw`entropy = decoded\.entropy;`,
    String.raw`\} else \{`,
    String.raw`const pair = ((?:_utils\.)?TYPE_FROM_SEED)\[type\]\(decoded\.secretKey\);`,
    String.raw`publicKey = pair\.publicKey;`,
    String.raw`secretKey = pair\.secretKey;`,
    String.raw`entropy = decoded\.entropy;`,
    String.raw`\}`,
    String.raw`\};`,
  ].join(String.raw`\s*`),
  'gu'
);
const HAVE_ENTROPY = /get haveEntropy\(\) \{\s*return !!entropy;\s*\}/gu;
const EXPORT = /exportMnemonic: passphrase => \{\s*secretKey = new Uint8Array\(\);(\s*decodePkcs8\(passphrase\);)/gu;
const LOCK = /lock: \(\) => \{\s*secretKey = new Uint8Array\(\);\s*\}/gu;
const CLEAR = /secretKey = new Uint8Array\(\);/gu;

const decodeWithWipe = (_match, decodePair, fromSeed) => `// Fearless: zero decrypted key material on lock and re-decode (scripts/keyring-lock-wipe.mjs).
  let fearlessEntropyKnown = !!entropy;
  let fearlessDecrypted = [];
  const fearlessZero = list => {
    for (const bytes of list) {
      if (ArrayBuffer.isView(bytes) && typeof bytes.fill === 'function') bytes.fill(0);
    }
  };
  const fearlessWipe = () => {
    fearlessZero([secretKey, entropy, ...fearlessDecrypted]);
    secretKey = new Uint8Array();
    entropy = undefined;
    fearlessDecrypted = [];
  };
  const decodePkcs8 = (passphrase, userEncoded) => {
    const decoded = ${decodePair}(passphrase, userEncoded || encoded, encTypes);
    let next;
    try {
      // 96 for cardano. The public key is copied out of the decrypted buffer, which is zeroed later.
      next = decoded.secretKey.length === 64 || decoded.secretKey.length === 96
        ? { publicKey: new Uint8Array(decoded.publicKey), secretKey: decoded.secretKey }
        : ${fromSeed}[type](decoded.secretKey);
    } catch (error) {
      fearlessZero([decoded.secretKey, decoded.entropy]);
      throw error;
    }
    fearlessWipe();
    fearlessDecrypted = [decoded.secretKey, decoded.entropy];
    publicKey = next.publicKey;
    secretKey = next.secretKey;
    entropy = decoded.entropy;
    fearlessEntropyKnown = !!entropy;
  };`;

const count = (code, pattern) => code.match(pattern)?.length ?? 0;
const normalize = (id) => id.split('?')[0].replaceAll('\\', '/');

/** The pair module with the wipe; throws when it does not have exactly the shape this was written for. */
export function wipeKeyringPairOnLock(code, id) {
  const expected = [[DECODE, 1], [HAVE_ENTROPY, 1], [EXPORT, 1], [LOCK, 1], [CLEAR, 2]];
  if (expected.some(([pattern, times]) => count(code, pattern) !== times)) {
    throw new Error(`Unexpected @subwallet/keyring pair module: ${id}`);
  }
  const result = code
    .replace(DECODE, decodeWithWipe)
    .replace(HAVE_ENTROPY, 'get haveEntropy() {\n      return fearlessEntropyKnown;\n    }')
    .replace(EXPORT, 'exportMnemonic: passphrase => {\n      fearlessWipe();$1')
    .replace(LOCK, 'lock: () => {\n      fearlessWipe();\n    }');
  // Only the wipe itself may still drop a secret key without zeroing it.
  if (count(result, CLEAR) !== 1) throw new Error(`Unexpected @subwallet/keyring pair module: ${id}`);
  return result;
}

export function keyringLockWipePlugin() {
  return {
    name: 'fearless-keyring-lock-wipe',
    enforce: 'pre',
    transform(code, id) {
      const file = normalize(id);
      if (PAIR.test(file)) return { code: wipeKeyringPairOnLock(code, id), map: null };
      if (PACKAGE.test(file) && code.includes(PAIR_CODE)) {
        throw new Error(`Bundles @subwallet/keyring pair code that locking would not clear: ${id}`);
      }
      return null;
    },
  };
}
