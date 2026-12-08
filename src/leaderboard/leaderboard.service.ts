import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Database } from '../database/database.js';

export const LEADERBOARD_SIZE = 100;

export interface LeaderboardEntry {
  position: number;
  playerId: string;
  points: number;
}

export interface PlayerStanding {
  playerId: string;
  points: number;
  /** `null` while the player has no points: they are not ranked yet. */
  position: number | null;
}

export interface Leaderboard {
  top: LeaderboardEntry[];
  /** Standing of the requesting player; `null` when no player was given. */
  me: PlayerStanding | null;
}

/**
 * Ranking order, the same for the top list and for a player's position:
 *   1. more points first;
 *   2. on equal points, whoever reached that total earlier;
 *   3. player id, so the order is total and stable.
 * Only players with points > 0 are ranked.
 */
@Injectable()
export class LeaderboardService {
  constructor(private readonly db: Database) {}

  getLeaderboard(playerId?: string): Promise<Leaderboard> {
    // One read-only snapshot for both queries, so `me.position` always agrees
    // with `top` even while bets are being processed concurrently.
    return this.db.transaction(
      async (tx) => ({
        top: await this.findTop(tx),
        me: playerId ? await this.findStanding(tx, playerId) : null,
      }),
      { isolation: 'REPEATABLE READ', readOnly: true },
    );
  }

  private async findTop(tx: PoolClient): Promise<LeaderboardEntry[]> {
    const { rows } = await tx.query<{ player_id: string; points: string }>(
      `SELECT player_id, points
         FROM player_scores
        WHERE points > 0
        ORDER BY points DESC, points_updated_at, player_id
        LIMIT $1`,
      [LEADERBOARD_SIZE],
    );
    return rows.map((row, index) => ({
      position: index + 1,
      playerId: row.player_id,
      points: toSafeInteger(row.points),
    }));
  }

  private async findStanding(
    tx: PoolClient,
    playerId: string,
  ): Promise<PlayerStanding> {
    // position = 1 + everyone strictly ahead in the ranking order. The
    // comparison happens inside PostgreSQL on purpose: points_updated_at has
    // microsecond precision and would be truncated by a round trip through a
    // JS Date, which could misplace players tied on points.
    const { rows } = await tx.query<{
      points: string;
      position: string | null;
    }>(
      `SELECT me.points,
              CASE WHEN me.points > 0 THEN
                1
                + (SELECT count(*) FROM player_scores ahead
                    WHERE ahead.points > me.points)
                + (SELECT count(*) FROM player_scores tied
                    WHERE tied.points = me.points
                      AND (tied.points_updated_at, tied.player_id)
                          < (me.points_updated_at, me.player_id))
              END AS position
         FROM player_scores me
        WHERE me.player_id = $1`,
      [playerId],
    );

    const row = rows[0];
    if (!row) return { playerId, points: 0, position: null };
    return {
      playerId,
      points: toSafeInteger(row.points),
      position: row.position === null ? null : toSafeInteger(row.position),
    };
  }
}

/**
 * bigint columns arrive as strings. Points are whole numbers far below 2^53
 * in any realistic tournament, so the API returns them as JSON numbers; if
 * that ever stops being true we fail loudly instead of returning a rounded value.
 */
function toSafeInteger(value: string): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) {
    throw new Error(`Value ${value} cannot be represented exactly as a number`);
  }
  return result;
}
