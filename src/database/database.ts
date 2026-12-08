import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { MIGRATIONS } from './migrations/index.js';
import { runMigrations } from './migrator.js';

export type IsolationLevel = 'READ COMMITTED' | 'REPEATABLE READ';

export interface TransactionOptions {
  isolation?: IsolationLevel;
  readOnly?: boolean;
}

@Injectable()
export class Database implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(Database.name);
  readonly pool: Pool;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.pool = new Pool({
      connectionString: config.database.url,
      max: config.database.poolSize,
      application_name: 'bet-tournament-service',
      // A stuck query must not hold a consumer slot or an HTTP request forever.
      statement_timeout: 10_000,
      idle_in_transaction_session_timeout: 15_000,
      connectionTimeoutMillis: 5_000,
    });
    // Errors on idle pooled clients (e.g. the server restarted) are emitted
    // here; without a listener they would crash the process.
    this.pool.on('error', (error) => {
      this.logger.warn(`Idle PostgreSQL client error: ${error.message}`);
    });
  }

  async onModuleInit(): Promise<void> {
    if (!this.config.database.migrateOnStart) return;
    const applied = await runMigrations(this.pool, MIGRATIONS);
    if (applied.length > 0) {
      this.logger.log(`Applied migrations: ${applied.join(', ')}`);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }

  /**
   * Runs `work` in a transaction: commits when it resolves, rolls back when
   * it throws. Keep it short and never await anything but the database inside.
   */
  async transaction<T>(
    work: (tx: PoolClient) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    const isolation = options.isolation ?? 'READ COMMITTED';
    const access = options.readOnly ? 'READ ONLY' : 'READ WRITE';

    const client = await this.pool.connect();
    let connectionBroken = false;
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${isolation} ${access}`);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // The connection itself is gone; do not hand it back to the pool.
        connectionBroken = true;
      }
      throw error;
    } finally {
      client.release(connectionBroken);
    }
  }

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }
}
