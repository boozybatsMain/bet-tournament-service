import { parseFxRates } from './fx-rates.js';

describe('parseFxRates', () => {
  it('reads rates as decimal strings', () => {
    const rates = parseFxRates('{"EUR": "1.08", "JPY": "0.0064"}');
    expect(rates.get('EUR')).toBe('1.08');
    expect(rates.get('JPY')).toBe('0.0064');
  });

  it('always knows USD as 1', () => {
    expect(parseFxRates('{"EUR": "1.08"}').get('USD')).toBe('1');
    expect(parseFxRates('{"USD": "1.00"}').get('USD')).toBe('1');
  });

  it('accepts JSON numbers without going through a float', () => {
    expect(parseFxRates('{"BTC": 97123.456789012345678}').get('BTC')).toBe(
      '97123.456789012345678',
    );
  });

  it.each([
    ['broken JSON', '{"EUR": '],
    ['a zero rate', '{"EUR": "0"}'],
    ['a negative rate', '{"EUR": "-1.08"}'],
    ['a non-numeric rate', '{"EUR": "abc"}'],
    ['a lower-case currency code', '{"eur": "1.08"}'],
    ['a USD rate other than 1', '{"USD": "1.01"}'],
    ['an array', '[]'],
  ])('rejects %s', (_name, json) => {
    expect(() => parseFxRates(json)).toThrow(/FX rates/);
  });
});
