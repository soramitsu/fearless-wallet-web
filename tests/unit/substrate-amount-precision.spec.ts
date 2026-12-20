import { describe, expect, it } from 'vitest';
import { getPrecisionValue } from '@extension-base/api/substrate';

describe('Substrate payment amount units', () => {
  it.each([
    ['1', 6, '1000000'],
    ['0.000001', 6, '1'],
    ['1.500000', 6, '1500000'],
    ['12.345678901234567891', 18, '12345678901234567891'],
    ['', 10, '0'],
    [undefined, 10, '0'],
  ])('encodes %s at precision %i exactly', (amount, precision, units) => {
    expect(getPrecisionValue(amount, precision)).toBe(units);
  });

  // Rounding these down would sign zero or a smaller transfer than the one reviewed, and still pay its fee.
  it.each([
    ['0.0000009', 6],
    ['1.0000001', 6],
    ['0.1', 0],
    ['1.0000000000000000001', 18],
  ])('refuses %s, which has more decimals than precision %i', (amount, precision) => {
    expect(() => getPrecisionValue(amount, precision)).toThrow('amount_exceeds_asset_precision');
  });

  it('refuses an amount that is not a number', () => {
    expect(() => getPrecisionValue('abc', 6)).toThrow();
  });
});
