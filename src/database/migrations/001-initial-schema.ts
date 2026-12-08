import type { Migration } from '../migrator.js';

export const initialSchema: Migration = {
  id: '001-initial-schema',
  sql: `
    -- One row per betId, ever. It is both the audit record of what was
    -- credited and the idempotency key: the primary key is what makes
    -- redelivered and concurrent events safe.
    CREATE TABLE bets (
      bet_id         text            PRIMARY KEY,
      player_id      text            NOT NULL,
      status         text            NOT NULL CHECK (status IN ('settled', 'rolled_back')),
      currency       text            NOT NULL,
      stake          numeric(36, 18) NOT NULL CHECK (stake >= 0),
      win_amount     numeric(36, 18) NOT NULL CHECK (win_amount >= 0),
      -- Snapshot of the conversion that was actually applied. All three are
      -- NULL for a rollback that arrived before its bet.settled ("tombstone"):
      -- nothing was ever credited for such a bet.
      rate_to_usd    numeric         CHECK (rate_to_usd > 0),
      win_amount_usd numeric         CHECK (win_amount_usd >= 0),
      points         bigint          CHECK (points >= 0),
      settled_at     timestamptz     NOT NULL,
      processed_at   timestamptz     NOT NULL DEFAULT now(),
      rolled_back_at timestamptz,
      CONSTRAINT bets_credit_snapshot_is_whole CHECK (
        (points IS NULL) = (rate_to_usd IS NULL)
        AND (points IS NULL) = (win_amount_usd IS NULL)
      ),
      CONSTRAINT bets_settled_has_points CHECK (status <> 'settled' OR points IS NOT NULL),
      CONSTRAINT bets_rolled_back_has_timestamp CHECK (
        (status = 'rolled_back') = (rolled_back_at IS NOT NULL)
      )
    );

    -- "Why does this player have N points?" and per-player reconciliation.
    CREATE INDEX bets_player_id_idx ON bets (player_id);

    -- Leaderboard projection: the sum of points of the player's settled bets.
    -- Always changed in the same transaction as the bets row it derives from.
    CREATE TABLE player_scores (
      player_id         text        PRIMARY KEY,
      points            bigint      NOT NULL CHECK (points >= 0),
      -- When the current points value was reached; the tie-breaker.
      points_updated_at timestamptz NOT NULL
    );

    -- Matches the leaderboard order exactly: top-N is an index scan with LIMIT,
    -- a player's position is two index range counts.
    CREATE INDEX player_scores_ranking_idx
      ON player_scores (points DESC, points_updated_at, player_id);
  `,
};
