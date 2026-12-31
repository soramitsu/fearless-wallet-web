// History API amounts are decimal strings in base units.
export function evmQuantity(value: string): bigint {
  if (typeof value !== 'string' || !/^\d{1,78}$/.test(value)) throw new Error('invalid_explorer_amount');
  const units = BigInt(value);
  if (units >= 1n << 256n) throw new Error('invalid_explorer_amount');
  return units;
}

// Token logs describe completed transfers. Native calls need an explicit outcome.
export function etherscanStatus(token: boolean, error?: string, receipt?: string): boolean | null {
  if (error !== undefined && error !== '0' && error !== '1') throw new Error('invalid_explorer_status');
  if (receipt !== undefined && receipt !== '' && receipt !== '0' && receipt !== '1') {
    throw new Error('invalid_explorer_status');
  }
  if (error === '1' || receipt === '0') return false;
  if (token || error === '0' || receipt === '1') return true;
  return null;
}

// Signed balance change for one transfer record. The detail view keeps the attempted amount.
export function evmBalanceChange(
  outgoing: boolean,
  incoming: boolean,
  native: boolean,
  success: boolean | null,
  amount: bigint,
  fee: bigint | null
): bigint | null {
  if ((!outgoing && !incoming) || success === null) return null;
  const moved = success && !(outgoing && incoming) ? amount : 0n;
  const cost = outgoing && native ? fee : 0n;
  return cost === null ? null : (outgoing ? -moved : moved) - cost;
}
