/**
 * JSON.parse that never routes a numeric literal through an IEEE-754 double.
 *
 * Every JSON number is returned as the exact text it had on the wire
 * (`10.10` stays "10.10", `12345678901234567890.123` keeps every digit), so
 * a producer that sends amounts as JSON numbers cannot make us lose precision.
 *
 * Relies on the reviver's `context.source` argument (JSON.parse source text
 * access, available in Node.js 22+).
 */
export function parseJsonLossless(text: string): unknown {
  const reviver = (
    _key: string,
    value: unknown,
    context?: { source?: string },
  ): unknown =>
    typeof value === 'number' && typeof context?.source === 'string'
      ? context.source
      : value;

  return JSON.parse(text, reviver as (key: string, value: unknown) => unknown);
}
