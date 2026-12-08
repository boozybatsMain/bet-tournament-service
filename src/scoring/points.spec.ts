import { AmountOutOfRangeError } from '../common/errors.js';
import { calculatePoints } from './points.js';

describe('calculatePoints', () => {
  it('gives 1 point per whole USD won', () => {
    expect(calculatePoints('100.00', '1')).toEqual({
      rateToUsd: '1',
      winAmountUsd: '100',
      points: '100',
    });
  });

  it('drops the fraction of a dollar instead of rounding it up', () => {
    expect(calculatePoints('10.99', '1').points).toBe('10');
    expect(calculatePoints('0.99', '1').points).toBe('0');
    expect(calculatePoints('1.00', '1').points).toBe('1');
  });

  it('converts other currencies with the configured rate', () => {
    // 50 EUR * 1.08 = 54 USD
    expect(calculatePoints('50.00', '1.08')).toMatchObject({
      winAmountUsd: '54',
      points: '54',
    });
    // 19.99 GBP * 1.27 = 25.3873 USD -> 25
    expect(calculatePoints('19.99', '1.27')).toMatchObject({
      winAmountUsd: '25.3873',
      points: '25',
    });
    // 10000 JPY * 0.0064 = 64 USD
    expect(calculatePoints('10000', '0.0064').points).toBe('64');
  });

  it('is exact where binary floats are not', () => {
    // In doubles 1.1 * 3 = 3.3000000000000003 and 0.07 * 100 = 7.000000000000001;
    // more dangerously 4.35 * 100 = 434.99999999999994, which floors to 434.
    expect(calculatePoints('4.35', '100')).toMatchObject({
      winAmountUsd: '435',
      points: '435',
    });
    expect(calculatePoints('1.1', '3').winAmountUsd).toBe('3.3');
  });

  it('keeps full precision for long amounts and tiny rates', () => {
    expect(
      calculatePoints('123456789012345678.123456789012345678', '0.000001'),
    ).toEqual({
      rateToUsd: '0.000001',
      winAmountUsd: '123456789012.345678123456789012345678',
      points: '123456789012',
    });
  });

  it('gives 0 points for a lost bet', () => {
    expect(calculatePoints('0', '1.08')).toMatchObject({
      winAmountUsd: '0',
      points: '0',
    });
  });

  it('rejects a win too large to be represented as points', () => {
    expect(() => calculatePoints('999999999999999999', '97123.45')).toThrow(
      AmountOutOfRangeError,
    );
  });
});
