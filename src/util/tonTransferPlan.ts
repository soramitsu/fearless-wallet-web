/** Normalize an SDK address or its JSON storage representation without trusting methods on the input. */
export function tonWalletRaw(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const { workChain, hash } = value as { workChain?: unknown; hash?: unknown };
  if (typeof workChain !== 'number' || !Number.isInteger(workChain) || workChain < -128 || workChain > 127) return null;

  let bytes: Uint8Array | unknown[];
  if (hash instanceof Uint8Array) {
    bytes = hash;
  } else {
    if (!hash || typeof hash !== 'object' || !('type' in hash) || hash.type !== 'Buffer' ||
      !('data' in hash) || !Array.isArray(hash.data)) return null;

    bytes = hash.data;
  }
  if (bytes.length !== 32) return null;

  let hex = '';
  for (let i = 0; i < 32; i++) {
    const b = bytes[i];
    if (typeof b !== 'number' || !Number.isInteger(b) || b < 0 || b > 255) return null;
    hex += b.toString(16).padStart(2, '0');
  }

  return `${workChain}:${hex}`;
}

export function jettonUnits(amount: string, precision: number): bigint {
  if (!Number.isInteger(precision) || precision < 0 || precision > 255) {
    throw new Error('ton_jetton_decimals_unknown');
  }
  if (!/^\d+(?:\.\d+)?$/.test(amount)) throw new Error('Invalid jetton amount');

  const [whole, fraction = ''] = amount.split('.');
  const significantFraction = fraction.replace(/0+$/, '');
  if (significantFraction.length > precision) throw new Error('Jetton amount exceeds token precision');

  return BigInt(whole) * 10n ** BigInt(precision) + BigInt(significantFraction.padEnd(precision, '0') || '0');
}
