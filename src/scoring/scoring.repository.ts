import { Injectable } from '@nestjs/common';
import { Database } from '../database/database.js';
import type { BetEvent } from './bet-event.js';
import type { PointsCalculation } from './points.js';

export type SettleResult =
  /** First time we see this bet: it is recorded and its points are credited. */
  | { outcome: 'credited'; points: string }
  /** The bet is already settled. `sameBet` is false when the payload differs. */
  | { outcome: 'duplicate'; sameBet: boolean }
  /** The bet was rolled back earlier (possibly before this event arrived). */
  | { outcome: 'already_rolled_back' };

export type RollbackResult =
  /** The bet was settled: it is now rolled back and its points are taken back. */
  | { outcome: 'reverted'; playerId: string; points: string }
  /** No bet.settled seen yet: a tombstone is stored so a late one is ignored. */
  | { outcome: 'recorded_before_settle' }
  /** The bet is already rolled back. */
  | { outcome: 'duplicate' };

/**
 * The only place that writes `bets` and `player_scores`.
 *
 * Invariant kept by every method: for each player,
 *   player_scores.points = SUM(bets.points) over that player's 'settled' bets.
 * Both tables always change in one transaction, and the `bets` primary key
 * decides, atomically, whether an event is new or a repeat.
 */
@Injectable()
export class ScoringRepository {
  constructor(private readonly db: Database) {}

  settle(event: BetEvent, credit: PointsCalculation): Promise<SettleResult> {
    return this.db.transaction(async (tx) => {
      // The idempotency gate. A concurrent transaction inserting the same
      // bet_id makes this statement wait for it and then see the conflict.
      const inserted = await tx.query(
        `INSERT INTO bets (
           bet_id, player_id, status, currency, stake, win_amount,
           rate_to_usd, win_amount_usd, points, settled_at
         )
         VALUES ($1, $2, 'settled', $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (bet_id) DO NOTHING`,
        [
          event.betId,
          event.playerId,
          event.currency,
          event.stake,
          event.winAmount,
          credit.rateToUsd,
          credit.winAmountUsd,
          credit.points,
          event.settledAt,
        ],
      );

      if (inserted.rowCount === 0) {
        const existing = await tx.query<{ status: string; same_bet: boolean }>(
          `SELECT status,
                  (player_id = $2 AND currency = $3
                   AND stake = $4::numeric AND win_amount = $5::numeric) AS same_bet
             FROM bets
            WHERE bet_id = $1`,
          [
            event.betId,
            event.playerId,
            event.currency,
            event.stake,
            event.winAmount,
          ],
        );
        const row = existing.rows[0];
        if (!row) {
          // Rows are never deleted, so a conflict without a row is impossible.
          throw new Error(`Bet ${event.betId} conflicted but was not found`);
        }
        return row.status === 'rolled_back'
          ? { outcome: 'already_rolled_back' }
          : { outcome: 'duplicate', sameBet: row.same_bet };
      }

      if (credit.points !== '0') {
        await tx.query(
          `INSERT INTO player_scores (player_id, points, points_updated_at)
           VALUES ($1, $2, now())
           ON CONFLICT (player_id) DO UPDATE
             SET points = player_scores.points + EXCLUDED.points,
                 points_updated_at = EXCLUDED.points_updated_at`,
          [event.playerId, credit.points],
        );
      }
      return { outcome: 'credited', points: credit.points };
    });
  }

  rollback(event: BetEvent): Promise<RollbackResult> {
    return this.db.transaction(async (tx) => {
      // One atomic statement covers every interleaving:
      //  - no row yet         -> insert a tombstone (points NULL);
      //  - row is 'settled'   -> flip it to 'rolled_back', return what it earned;
      //  - row is rolled back -> the WHERE filters the update out, no row returned.
      const result = await tx.query<{
        player_id: string;
        points: string | null;
      }>(
        `INSERT INTO bets (
           bet_id, player_id, status, currency, stake, win_amount,
           settled_at, rolled_back_at
         )
         VALUES ($1, $2, 'rolled_back', $3, $4, $5, $6, now())
         ON CONFLICT (bet_id) DO UPDATE
           SET status = 'rolled_back',
               rolled_back_at = now()
           WHERE bets.status = 'settled'
         RETURNING player_id, points`,
        [
          event.betId,
          event.playerId,
          event.currency,
          event.stake,
          event.winAmount,
          event.settledAt,
        ],
      );

      const row = result.rows[0];
      if (!row) return { outcome: 'duplicate' };
      if (row.points === null) return { outcome: 'recorded_before_settle' };

      // Take back exactly what was credited, from the player it was credited
      // to: both come from the stored row, not from the rollback payload.
      if (row.points !== '0') {
        const updated = await tx.query(
          `UPDATE player_scores
              SET points = points - $2,
                  points_updated_at = now()
            WHERE player_id = $1`,
          [row.player_id, row.points],
        );
        if (updated.rowCount !== 1) {
          throw new Error(
            `Score row of player ${row.player_id} is missing for bet ${event.betId}`,
          );
        }
      }
      return {
        outcome: 'reverted',
        playerId: row.player_id,
        points: row.points,
      };
    });
  }
}
