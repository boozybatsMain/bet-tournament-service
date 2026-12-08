import type { AppConfig } from '../../src/config/app-config.js';
import { Database } from '../../src/database/database.js';
import { LeaderboardService } from '../../src/leaderboard/leaderboard.service.js';
import { ScoringRepository } from '../../src/scoring/scoring.repository.js';
import { ScoringService } from '../../src/scoring/scoring.service.js';
import { buildTestConfig, createTestDatabase } from './test-env.js';

export interface ScoringHarness {
  db: Database;
  scoring: ScoringService;
  leaderboard: LeaderboardService;
  /** Points of a player as stored in the leaderboard projection (0 if absent). */
  pointsOf(playerId: string): Promise<number>;
  /** Players whose projected points differ from the sum of their settled bets. */
  findInconsistentPlayers(): Promise<string[]>;
  reset(): Promise<void>;
  close(): Promise<void>;
}

/** The real scoring stack on a fresh database, without Nest or RabbitMQ. */
export async function createScoringHarness(
  tournament?: Partial<AppConfig['tournament']>,
): Promise<ScoringHarness> {
  const config = buildTestConfig({
    databaseUrl: await createTestDatabase(),
    tournament,
  });
  const db = new Database(config);
  await db.onModuleInit();
  const scoring = new ScoringService(config, new ScoringRepository(db));
  const leaderboard = new LeaderboardService(db);

  return {
    db,
    scoring,
    leaderboard,
    async pointsOf(playerId) {
      const { rows } = await db.pool.query<{ points: string }>(
        'SELECT points FROM player_scores WHERE player_id = $1',
        [playerId],
      );
      return Number(rows[0]?.points ?? 0);
    },
    async findInconsistentPlayers() {
      // The reconciliation query: the projection must equal the ledger.
      const { rows } = await db.pool.query<{ player_id: string }>(`
        SELECT player_id
          FROM player_scores AS projection
          FULL JOIN (
            SELECT player_id, sum(points) AS points
              FROM bets
             WHERE status = 'settled'
             GROUP BY player_id
          ) AS ledger USING (player_id)
         WHERE coalesce(projection.points, 0) <> coalesce(ledger.points, 0)
      `);
      return rows.map((row) => row.player_id);
    },
    async reset() {
      await db.pool.query('TRUNCATE bets, player_scores');
    },
    async close() {
      await db.onApplicationShutdown();
    },
  };
}
