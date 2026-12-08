import { Pool } from 'pg';
import { MIGRATIONS } from '../../src/database/migrations/index.js';
import { runMigrations } from '../../src/database/migrator.js';
import { createTestDatabase } from '../support/test-env.js';

describe('runMigrations', () => {
  let pool: Pool;

  beforeEach(async () => {
    pool = new Pool({ connectionString: await createTestDatabase() });
  });
  afterEach(() => pool.end());

  it('applies pending migrations once', async () => {
    const ids = MIGRATIONS.map((migration) => migration.id);

    await expect(runMigrations(pool, MIGRATIONS)).resolves.toEqual(ids);
    await expect(runMigrations(pool, MIGRATIONS)).resolves.toEqual([]);
  });

  it('is safe when several instances start at the same time', async () => {
    const runs = await Promise.all(
      Array.from({ length: 5 }, () => runMigrations(pool, MIGRATIONS)),
    );

    // Exactly one run applied the schema; the others waited and found nothing to do.
    expect(runs.filter((applied) => applied.length > 0)).toHaveLength(1);
  });

  it('leaves nothing behind when a migration fails', async () => {
    const broken = [
      { id: '001-ok', sql: 'CREATE TABLE created_then_rolled_back (id int)' },
      { id: '002-broken', sql: 'CREATE TABLE oops (id no_such_type)' },
    ];

    await expect(runMigrations(pool, broken)).rejects.toThrow(/no_such_type/);

    const { rows } = await pool.query(
      "SELECT to_regclass('created_then_rolled_back') AS created, to_regclass('schema_migrations') AS log",
    );
    expect(rows[0]).toEqual({ created: null, log: null });
  });

  it('enforces the invariants of the schema', async () => {
    await runMigrations(pool, MIGRATIONS);

    // A score can never go negative...
    await pool.query(
      "INSERT INTO player_scores (player_id, points, points_updated_at) VALUES ('p', 5, now())",
    );
    await expect(
      pool.query(
        "UPDATE player_scores SET points = points - 6 WHERE player_id = 'p'",
      ),
    ).rejects.toThrow(/player_scores_points_check/);

    // ...and a settled bet always carries the points it was credited with.
    await expect(
      pool.query(
        `INSERT INTO bets (bet_id, player_id, status, currency, stake, win_amount, settled_at)
         VALUES ('b', 'p', 'settled', 'USD', 1, 1, now())`,
      ),
    ).rejects.toThrow(/bets_settled_has_points/);
  });
});
