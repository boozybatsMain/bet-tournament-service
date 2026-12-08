import type { Pool } from 'pg';

export interface Migration {
  id: string;
  sql: string;
}

/** Arbitrary constant: the advisory lock that serialises migration runs. */
const MIGRATION_LOCK_ID = 4_827_113_901;

/**
 * Applies pending migrations in order and returns the ids it applied.
 *
 * Everything runs in one transaction under an advisory lock, so several
 * instances booting at once cannot apply the same migration twice, and a
 * failing migration leaves the schema exactly as it was (PostgreSQL DDL is
 * transactional).
 */
export async function runMigrations(
  pool: Pool,
  migrations: readonly Migration[],
): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_ID]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id         text        PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const { rows } = await client.query<{ id: string }>(
      'SELECT id FROM schema_migrations',
    );
    const alreadyApplied = new Set(rows.map((row) => row.id));

    const applied: string[] = [];
    for (const migration of migrations) {
      if (alreadyApplied.has(migration.id)) continue;
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [
        migration.id,
      ]);
      applied.push(migration.id);
    }

    await client.query('COMMIT');
    return applied;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
