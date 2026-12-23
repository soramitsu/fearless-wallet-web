import {
  decodeIrohaSingleKey,
  encodeIrohaI105CanonicalHex,
  IrohaAddressError,
  irohaKeyAlgorithm,
  irohaKeyCurves,
  parseIrohaAccountId,
  parseIrohaI105Address,
  type IrohaDataModel,
} from '@/util/iroha';

// Browser replacement for the `dist/native.js` of the vendored SDKs, wired in by the Vite
// `fearless-iroha-sdk-browser-binding` plugin. Each SDK writes one data model and gets the binding of that data model:
// this module is the one of `@iroha/iroha-js` (4), `irohaSdkBrowserBindingV5.ts` the one of `@iroha/iroha-js-dm5` (5).
//
// The SDK transaction codec is plain JavaScript except for I105 account parsing and
// rendering, which it delegates to its Rust binding; browsers do not have that binding.
// This module supplies only those operations, backed by the wallet's I105 codec
// (checked against the cross-client address vectors). The SDK still re-renders every
// parsed literal and rejects any mismatch. All other native operations stay unavailable.

type NativeAddressParseResult = {
  canonicalBytes: Uint8Array;
  networkPrefix: number;
};

type NativeAddressRenderResult = {
  canonicalHex: string;
  i105: string;
};

function hexToBytes(hex: string): Uint8Array {
  const digits = hex.startsWith('0x') ? hex.slice(2) : hex;

  return Uint8Array.from(digits.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));
}

function bytesToHex(bytes: Uint8Array): string {
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

// The SDK maps `CODE: message` native errors onto its own address error codes.
function toNativeError(error: unknown): Error {
  if (error instanceof IrohaAddressError) {
    return new Error(`${error.code.replace(/^ERR_/u, '')}: ${error.message}`);
  }

  return error instanceof Error ? error : new Error(String(error));
}

function guarded<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    throw toNativeError(error);
  }
}

export const createIrohaSdkBinding = (dataModel: IrohaDataModel) =>
  Object.freeze({
    accountAddressParseEncoded: (encoded: string, expectedPrefix?: number): NativeAddressParseResult =>
      guarded(() => {
        const details = parseIrohaI105Address(encoded, expectedPrefix, dataModel);

        return { canonicalBytes: hexToBytes(details.canonicalHex), networkPrefix: details.chainDiscriminant };
      }),
    accountAddressRender: (canonical: Uint8Array, prefix: number): NativeAddressRenderResult =>
      guarded(() => {
        const canonicalHex = bytesToHex(canonical);

        // The SDK also uses render to admit the account when decoding signed bytes.
        if (dataModel === 5) parseIrohaAccountId(canonical);
        else decodeIrohaSingleKey(canonical);

        return { canonicalHex, i105: encodeIrohaI105CanonicalHex(canonicalHex, prefix) };
      }),
    accountPublicKeyAdmit: (curveId: number, key: Uint8Array): void =>
      guarded(() => {
        if (irohaKeyCurves[irohaKeyAlgorithm(bytesToHex(key))].curve !== curveId) {
          throw new IrohaAddressError('ERR_INVALID_PUBLIC_KEY');
        }
      }),
  });

const binding = createIrohaSdkBinding(4);

export function getNativeBinding(): typeof binding {
  return binding;
}
