import { z } from 'zod';
import { Decimal, isPlainDecimal } from '../common/decimal.js';
import { parseJsonLossless } from '../common/lossless-json.js';

/** currency code -> how many USD one unit of that currency is worth (decimal string). */
export type FxRateTable = ReadonlyMap<string, string>;

export const BASE_CURRENCY = 'USD';

const rateTableSchema = z.record(
  z.string().regex(/^[A-Z0-9]{2,10}$/, 'currency code must be upper-case'),
  z
    .string()
    .refine(isPlainDecimal, 'rate must be a plain decimal')
    .refine((rate) => isPlainDecimal(rate) && new Decimal(rate).gt('0'), {
      message: 'rate must be greater than zero',
    }),
);

/**
 * Parses the rates file: `{ "EUR": "1.08", ... }`.
 * Rates are kept as strings end to end; JSON numbers are accepted too, read
 * losslessly from their source text.
 */
export function parseFxRates(json: string): FxRateTable {
  let raw: unknown;
  try {
    raw = parseJsonLossless(json);
  } catch (error) {
    throw new Error(`FX rates: invalid JSON (${(error as Error).message})`, {
      cause: error,
    });
  }

  const parsed = rateTableSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`FX rates: ${z.prettifyError(parsed.error)}`);
  }

  const rates = new Map(Object.entries(parsed.data));
  const base = rates.get(BASE_CURRENCY);
  if (base !== undefined && !new Decimal(base).eq('1')) {
    throw new Error(`FX rates: ${BASE_CURRENCY} rate must be 1, got ${base}`);
  }
  rates.set(BASE_CURRENCY, '1');
  return rates;
}
