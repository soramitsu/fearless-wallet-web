import { irohaKeyCurves, parseIrohaI105Address, type IrohaKeyAlgorithm } from '@/util/iroha';

// Curve IDs are from the I105 registry. Torii uses the unqualified "ml-dsa" for ML-DSA-65.
export const nexusKeys = {
  ed25519: { name: 'Ed25519', signatureBytes: 64, postQuantum: false },
  secp256k1: { name: 'secp256k1', signatureBytes: 64, postQuantum: false },
  'ml-dsa': { name: 'ML-DSA-65', signatureBytes: 3309, postQuantum: true },
  'ml-dsa-87': { name: 'ML-DSA-87', signatureBytes: 4627, postQuantum: true },
} as const satisfies Record<IrohaKeyAlgorithm, { name: string; signatureBytes: number; postQuantum: boolean }>;

/** The key suite of a single-key address. Undefined for a shared account, a suite the wallet lacks, and other text. */
export function nexusAddressAlgorithm(address: string): IrohaKeyAlgorithm | undefined {
  try {
    return parseIrohaI105Address(address).algorithm;
  } catch {
    return undefined;
  }
}

// Both the signature suite and its address curve must be admitted by this particular deployment.
export function allowsNexusKey(capabilities: unknown, algorithm: IrohaKeyAlgorithm): boolean {
  const { crypto } = (capabilities ?? {}) as {
    crypto?: { sm?: { allowed_signing?: unknown }; curves?: { allowed_curve_ids?: unknown } };
  };
  const suites = crypto?.sm?.allowed_signing;
  const curves = crypto?.curves?.allowed_curve_ids;

  return Array.isArray(suites) && suites.includes(algorithm) &&
    Array.isArray(curves) && curves.includes(irohaKeyCurves[algorithm].curve);
}
