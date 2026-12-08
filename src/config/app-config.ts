import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { type FxRateTable, parseFxRates } from './fx-rates.js';

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  port: number;
  database: {
    url: string;
    poolSize: number;
    /** Apply pending migrations when the app boots (handy for a single instance). */
    migrateOnStart: boolean;
  };
  rabbitmq: {
    url: string;
    /** Max unacknowledged messages, i.e. max bet events processed concurrently. */
    prefetch: number;
    /** How long a failed message waits in the retry queue before redelivery. */
    retryDelayMs: number;
    /** Total processing attempts before a message is parked in the DLQ. */
    maxAttempts: number;
  };
  /** Bets settled outside [startsAt, endsAt) do not count. `null` = unbounded. */
  tournament: {
    startsAt: Date | null;
    endsAt: Date | null;
  };
  fxRates: FxRateTable;
}

const optionalInstant = z
  .union([z.literal(''), z.iso.datetime({ offset: true })])
  .optional()
  .transform((value) => (value ? new Date(value) : null));

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1),
  DB_POOL_SIZE: z.coerce.number().int().min(1).max(200).default(20),
  DB_MIGRATE_ON_START: z.enum(['true', 'false']).default('true'),
  RABBITMQ_URL: z.string().min(1),
  RABBITMQ_PREFETCH: z.coerce.number().int().min(1).max(1000).default(10),
  RABBITMQ_RETRY_DELAY_MS: z.coerce.number().int().min(1).default(5000),
  RABBITMQ_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(5),
  TOURNAMENT_STARTS_AT: optionalInstant,
  TOURNAMENT_ENDS_AT: optionalInstant,
  FX_RATES_PATH: z.string().min(1).default('config/fx-rates.json'),
});

/**
 * Reads and validates the whole configuration once, at startup.
 * A bad value stops the process at boot instead of at the first bet.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const values = parsed.data;

  const startsAt = values.TOURNAMENT_STARTS_AT;
  const endsAt = values.TOURNAMENT_ENDS_AT;
  if (startsAt && endsAt && startsAt >= endsAt) {
    throw new Error(
      'Invalid configuration: TOURNAMENT_STARTS_AT must be before TOURNAMENT_ENDS_AT',
    );
  }

  const ratesPath = resolve(values.FX_RATES_PATH);
  const fxRates = parseFxRates(readFileSync(ratesPath, 'utf8'));

  return {
    port: values.PORT,
    database: {
      url: values.DATABASE_URL,
      poolSize: values.DB_POOL_SIZE,
      migrateOnStart: values.DB_MIGRATE_ON_START === 'true',
    },
    rabbitmq: {
      url: values.RABBITMQ_URL,
      prefetch: values.RABBITMQ_PREFETCH,
      retryDelayMs: values.RABBITMQ_RETRY_DELAY_MS,
      maxAttempts: values.RABBITMQ_MAX_ATTEMPTS,
    },
    tournament: { startsAt, endsAt },
    fxRates,
  };
}
