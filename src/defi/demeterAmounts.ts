import BigNumber from 'bignumber.js';

const U128_LIMIT = (1n << 128n).toString();

export function validDemeterAmount(text: string | undefined, precision: number): text is string {
  if (typeof text !== 'string' || !Number.isInteger(precision) || precision < 0 || precision > 255) return false;
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(text)) return false;
  const value = new BigNumber(text);
  return value.gt(0) && value.decimalPlaces() <= precision && value.shiftedBy(precision).lt(U128_LIMIT);
}

export function validDepositFee(fee?: string): fee is string {
  return typeof fee === 'string' && /^0(?:\.\d{1,18})?$/u.test(fee);
}
