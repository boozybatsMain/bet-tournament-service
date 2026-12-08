import { parseJsonLossless } from './lossless-json.js';

describe('parseJsonLossless', () => {
  it('returns numbers as their exact source text', () => {
    expect(parseJsonLossless('{"amount": 10.10}')).toEqual({ amount: '10.10' });
  });

  it('keeps digits a double cannot hold', () => {
    const text = '{"amount": 12345678901234567890.123456789012345678}';
    // Plain JSON.parse silently rounds this value...
    expect(String((JSON.parse(text) as { amount: number }).amount)).not.toBe(
      '12345678901234567890.123456789012345678',
    );
    // ...the lossless parser does not.
    expect(parseJsonLossless(text)).toEqual({
      amount: '12345678901234567890.123456789012345678',
    });
  });

  it('does not turn 0.1 + 0.2 style literals into float noise', () => {
    expect(parseJsonLossless('[0.1, 0.2, 0.30000000000000004]')).toEqual([
      '0.1',
      '0.2',
      '0.30000000000000004',
    ]);
  });

  it('leaves strings, booleans, null and nesting untouched', () => {
    expect(
      parseJsonLossless('{"a": "1.5", "b": true, "c": null, "d": {"e": [1]}}'),
    ).toEqual({ a: '1.5', b: true, c: null, d: { e: ['1'] } });
  });

  it('throws on malformed JSON', () => {
    expect(() => parseJsonLossless('{"a": ')).toThrow(SyntaxError);
  });
});
