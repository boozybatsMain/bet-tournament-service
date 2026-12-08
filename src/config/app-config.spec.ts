import { loadConfig } from './app-config.js';

const required = {
  DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
  RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
};

describe('loadConfig', () => {
  it('applies defaults and loads the FX rates file', () => {
    const config = loadConfig(required);

    expect(config).toMatchObject({
      port: 3000,
      database: { poolSize: 20, migrateOnStart: true },
      rabbitmq: { prefetch: 10, retryDelayMs: 5000, maxAttempts: 5 },
      tournament: { startsAt: null, endsAt: null },
    });
    expect(config.fxRates.get('USD')).toBe('1');
    expect(config.fxRates.get('EUR')).toBe('1.08');
  });

  it('reads the tournament window', () => {
    const config = loadConfig({
      ...required,
      TOURNAMENT_STARTS_AT: '2026-01-01T00:00:00Z',
      TOURNAMENT_ENDS_AT: '2026-02-01T00:00:00+03:00',
    });

    expect(config.tournament).toEqual({
      startsAt: new Date('2026-01-01T00:00:00Z'),
      endsAt: new Date('2026-01-31T21:00:00Z'),
    });
  });

  it('treats an empty window bound as "not set"', () => {
    const config = loadConfig({
      ...required,
      TOURNAMENT_STARTS_AT: '',
      TOURNAMENT_ENDS_AT: '',
    });

    expect(config.tournament).toEqual({ startsAt: null, endsAt: null });
  });

  it.each([
    ['DATABASE_URL is missing', { RABBITMQ_URL: required.RABBITMQ_URL }],
    ['RABBITMQ_URL is missing', { DATABASE_URL: required.DATABASE_URL }],
    ['PORT is not a number', { ...required, PORT: 'http' }],
    ['the prefetch is zero', { ...required, RABBITMQ_PREFETCH: '0' }],
    ['max attempts is zero', { ...required, RABBITMQ_MAX_ATTEMPTS: '0' }],
    [
      'the window has no time zone',
      { ...required, TOURNAMENT_STARTS_AT: '2026-01-01 00:00' },
    ],
    [
      'the window ends before it starts',
      {
        ...required,
        TOURNAMENT_STARTS_AT: '2026-02-01T00:00:00Z',
        TOURNAMENT_ENDS_AT: '2026-01-01T00:00:00Z',
      },
    ],
    [
      'the FX rates file does not exist',
      { ...required, FX_RATES_PATH: 'config/no-such-file.json' },
    ],
  ])('refuses to start when %s', (_name, env) => {
    expect(() => loadConfig(env)).toThrow();
  });
});
