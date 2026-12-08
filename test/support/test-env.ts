import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { inject } from 'vitest';
import type { AppConfig } from '../../src/config/app-config.js';
import type { BetEvent } from '../../src/scoring/bet-event.js';

export const TEST_RATES: ReadonlyMap<string, string> = new Map([
  ['USD', '1'],
  ['EUR', '1.08'],
  ['JPY', '0.0064'],
  ['BTC', '97123.456789'],
]);

/** Creates an empty database for one test file and returns its URL. */
export async function createTestDatabase(): Promise<string> {
  const serverUrl = inject('postgresUrl');
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: serverUrl, max: 1 });
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

export function buildTestConfig(overrides: {
  databaseUrl: string;
  rabbitmqUrl?: string;
  rabbitmq?: Partial<AppConfig['rabbitmq']>;
  tournament?: Partial<AppConfig['tournament']>;
}): AppConfig {
  return {
    port: 0,
    database: {
      url: overrides.databaseUrl,
      poolSize: 20,
      migrateOnStart: true,
    },
    rabbitmq: {
      url: overrides.rabbitmqUrl ?? 'amqp://unused',
      prefetch: 10,
      retryDelayMs: 200,
      maxAttempts: 3,
      ...overrides.rabbitmq,
    },
    tournament: { startsAt: null, endsAt: null, ...overrides.tournament },
    fxRates: TEST_RATES,
  };
}

let betSequence = 0;

/** A valid bet event; override only what the test is about. */
export function betEvent(overrides: Partial<BetEvent> = {}): BetEvent {
  betSequence += 1;
  return {
    betId: `bet-${betSequence}-${randomUUID().slice(0, 8)}`,
    playerId: 'player-1',
    currency: 'USD',
    stake: '10.00',
    winAmount: '100.00',
    settledAt: new Date('2026-01-15T12:00:00Z'),
    ...overrides,
  };
}

/** Retries an assertion until it passes or the timeout expires. */
export async function eventually<T>(
  assertion: () => Promise<T> | T,
  timeoutMs = 10_000,
  intervalMs = 50,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await assertion();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
}
