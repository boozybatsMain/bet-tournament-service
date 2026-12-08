import { Pool } from 'pg';
import { MIGRATIONS } from './migrations/index.js';
import { runMigrations } from './migrator.js';

/**
 * Applies migrations as a separate release step:
 *   DATABASE_URL=... npm run migrate
 * Pair it with DB_MIGRATE_ON_START=false on the app instances.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl, max: 1 });
try {
  const applied = await runMigrations(pool, MIGRATIONS);
  console.log(
    applied.length > 0
      ? `Applied migrations: ${applied.join(', ')}`
      : 'No pending migrations',
  );
} finally {
  await pool.end();
}
