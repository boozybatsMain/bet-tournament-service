import Big from 'big.js';

/**
 * Isolated big.js constructor in strict mode: constructing a value from a
 * JS `number` throws, so a float can never sneak into money arithmetic.
 * `plus`, `minus` and `times` are exact in big.js (only division rounds).
 */
export const Decimal = Big();
Decimal.strict = true;

export type Decimal = InstanceType<typeof Decimal>;

/** Plain non-negative decimal: digits with an optional fraction, no sign, no exponent. */
const DECIMAL_PATTERN = /^\d+(\.\d+)?$/;

export function isPlainDecimal(value: string): boolean {
  return DECIMAL_PATTERN.test(value);
}
