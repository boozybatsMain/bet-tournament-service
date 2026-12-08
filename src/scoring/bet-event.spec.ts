import { InvalidMessageError } from '../common/errors.js';
import { parseBetEvent } from './bet-event.js';

const valid = {
  betId: 'bet-1',
  playerId: 'player-1',
  currency: 'EUR',
  stake: '10.00',
  winAmount: '25.50',
  settledAt: '2026-01-15T12:00:00Z',
};

const parse = (body: unknown) =>
  parseBetEvent(Buffer.from(JSON.stringify(body)));

describe('parseBetEvent', () => {
  it('parses a valid event', () => {
    expect(parse(valid)).toEqual({
      ...valid,
      settledAt: new Date('2026-01-15T12:00:00Z'),
    });
  });

  it('accepts amounts sent as JSON numbers without losing a digit', () => {
    const body =
      '{"betId":"bet-1","playerId":"player-1","currency":"USD",' +
      '"stake":10.10,"winAmount":123456789012345678.123456789012345678,' +
      '"settledAt":"2026-01-15T12:00:00Z"}';
    expect(parseBetEvent(body)).toMatchObject({
      stake: '10.10',
      winAmount: '123456789012345678.123456789012345678',
    });
  });

  it('accepts numeric ids', () => {
    const event = parseBetEvent(
      '{"betId":9007199254740993,"playerId":42,"currency":"USD",' +
        '"stake":"1","winAmount":"2","settledAt":"2026-01-15T12:00:00Z"}',
    );
    // 9007199254740993 is not representable as a double; it must survive as is.
    expect(event.betId).toBe('9007199254740993');
    expect(event.playerId).toBe('42');
  });

  it('upper-cases the currency code', () => {
    expect(parse({ ...valid, currency: 'eur' }).currency).toBe('EUR');
  });

  it('understands time zone offsets', () => {
    expect(
      parse({ ...valid, settledAt: '2026-01-15T15:00:00+03:00' }).settledAt,
    ).toEqual(new Date('2026-01-15T12:00:00Z'));
  });

  it('ignores unknown fields', () => {
    expect(parse({ ...valid, market: 'football' })).not.toHaveProperty(
      'market',
    );
  });

  it.each([
    ['broken JSON', '{"betId": '],
    ['a non-object', '"just a string"'],
    ['an array', '[]'],
    ['null', 'null'],
  ])('rejects %s', (_name, body) => {
    expect(() => parseBetEvent(body)).toThrow(InvalidMessageError);
  });

  it.each([
    ['missing betId', { ...valid, betId: undefined }],
    ['empty betId', { ...valid, betId: '' }],
    ['betId with whitespace', { ...valid, betId: 'bet 1' }],
    ['betId longer than 128 characters', { ...valid, betId: 'x'.repeat(129) }],
    ['missing playerId', { ...valid, playerId: undefined }],
    ['null playerId', { ...valid, playerId: null }],
    ['negative winAmount', { ...valid, winAmount: '-1' }],
    ['winAmount in exponent notation', { ...valid, winAmount: '1e3' }],
    ['winAmount with a comma', { ...valid, winAmount: '10,50' }],
    ['winAmount that is not a number', { ...valid, winAmount: 'NaN' }],
    [
      'winAmount with more than 18 decimals',
      { ...valid, winAmount: '1.0000000000000000001' },
    ],
    [
      'winAmount with more than 18 integer digits',
      { ...valid, winAmount: '1'.repeat(19) },
    ],
    ['negative stake', { ...valid, stake: '-0.01' }],
    ['missing stake', { ...valid, stake: undefined }],
    ['boolean amount', { ...valid, winAmount: true }],
    ['currency with punctuation', { ...valid, currency: 'U$D' }],
    ['empty currency', { ...valid, currency: '' }],
    [
      'settledAt without a time zone',
      { ...valid, settledAt: '2026-01-15T12:00:00' },
    ],
    ['settledAt as a date only', { ...valid, settledAt: '2026-01-15' }],
    ['settledAt as an epoch number', { ...valid, settledAt: 1768478400 }],
    ['impossible date', { ...valid, settledAt: '2026-13-45T12:00:00Z' }],
  ])('rejects %s', (_name, body) => {
    expect(() => parse(body)).toThrow(InvalidMessageError);
  });

  it('names the offending fields in the error', () => {
    expect(() => parse({ ...valid, winAmount: '-1', currency: '' })).toThrow(
      /currency: .*winAmount: /,
    );
  });
});
