import {
  type ScoringHarness,
  createScoringHarness,
} from '../support/scoring-harness.js';
import { betEvent } from '../support/test-env.js';

describe('leaderboard against PostgreSQL', () => {
  let h: ScoringHarness;

  beforeAll(async () => {
    h = await createScoringHarness();
  });
  afterAll(() => h.close());
  beforeEach(() => h.reset());

  const win = (playerId: string, winAmount: string) =>
    h.scoring.applySettled(betEvent({ playerId, winAmount }));

  /** Writes score rows directly, to control the tie-breaker timestamp. */
  const seedScores = (rows: [playerId: string, points: number, at: string][]) =>
    h.db.pool.query(
      `INSERT INTO player_scores (player_id, points, points_updated_at)
       SELECT * FROM unnest($1::text[], $2::bigint[], $3::timestamptz[])`,
      [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2])],
    );

  it('is empty before any bet', async () => {
    await expect(h.leaderboard.getLeaderboard()).resolves.toEqual({
      top: [],
      me: null,
    });
  });

  it('orders players by points, highest first', async () => {
    await win('bob', '50');
    await win('alice', '300');
    await win('carol', '120');
    await win('bob', '100');

    const { top } = await h.leaderboard.getLeaderboard();

    expect(top).toEqual([
      { position: 1, playerId: 'alice', points: 300 },
      { position: 2, playerId: 'bob', points: 150 },
      { position: 3, playerId: 'carol', points: 120 },
    ]);
  });

  it('returns the standing of the requesting player', async () => {
    await win('alice', '300');
    await win('bob', '150');
    await win('carol', '120');

    const { me } = await h.leaderboard.getLeaderboard('carol');

    expect(me).toEqual({ playerId: 'carol', points: 120, position: 3 });
  });

  it('does not rank a player who has no points', async () => {
    await win('alice', '300');
    await win('loser', '0');
    await win('cents', '0.99');

    const board = await h.leaderboard.getLeaderboard('loser');

    expect(board.top.map((entry) => entry.playerId)).toEqual(['alice']);
    expect(board.me).toEqual({ playerId: 'loser', points: 0, position: null });
    await expect(h.leaderboard.getLeaderboard('nobody')).resolves.toMatchObject(
      {
        me: { playerId: 'nobody', points: 0, position: null },
      },
    );
  });

  it('drops a player from the ranking when a rollback leaves them with nothing', async () => {
    const bet = betEvent({ playerId: 'dave', winAmount: '200' });
    await win('alice', '100');
    await h.scoring.applySettled(bet);
    await h.scoring.applyRollback(bet);

    const board = await h.leaderboard.getLeaderboard('dave');

    expect(board.top).toEqual([
      { position: 1, playerId: 'alice', points: 100 },
    ]);
    expect(board.me).toEqual({ playerId: 'dave', points: 0, position: null });
  });

  it('caps the list at 100 and still finds a player below the cut', async () => {
    await seedScores(
      Array.from({ length: 250 }, (_, index) => [
        `player-${String(index + 1).padStart(3, '0')}`,
        1000 - index,
        '2026-01-01T00:00:00Z',
      ]),
    );

    const board = await h.leaderboard.getLeaderboard('player-180');

    expect(board.top).toHaveLength(100);
    expect(board.top[0]).toEqual({
      position: 1,
      playerId: 'player-001',
      points: 1000,
    });
    expect(board.top[99]).toEqual({
      position: 100,
      playerId: 'player-100',
      points: 901,
    });
    expect(board.me).toEqual({
      playerId: 'player-180',
      points: 821,
      position: 180,
    });
  });

  describe('ties', () => {
    it('ranks whoever reached the total first above the others', async () => {
      await win('second', '70');
      await win('first', '100');
      await win('second', '30'); // reaches 100 after `first` did

      const board = await h.leaderboard.getLeaderboard('second');

      expect(board.top.map((entry) => entry.playerId)).toEqual([
        'first',
        'second',
      ]);
      expect(board.me?.position).toBe(2);
    });

    it('tells apart totals reached within the same millisecond', async () => {
      // Microsecond precision: a JS Date would see these three as equal.
      await seedScores([
        ['c', 100, '2026-01-01T00:00:00.000003Z'],
        ['a', 100, '2026-01-01T00:00:00.000002Z'],
        ['b', 100, '2026-01-01T00:00:00.000001Z'],
      ]);

      const { top } = await h.leaderboard.getLeaderboard();
      expect(top.map((entry) => entry.playerId)).toEqual(['b', 'a', 'c']);

      for (const [playerId, position] of [
        ['b', 1],
        ['a', 2],
        ['c', 3],
      ] as const) {
        const { me } = await h.leaderboard.getLeaderboard(playerId);
        expect(me?.position, playerId).toBe(position);
      }
    });

    it('falls back to the player id when even the timestamps are equal', async () => {
      await seedScores([
        ['zoe', 100, '2026-01-01T00:00:00Z'],
        ['adam', 100, '2026-01-01T00:00:00Z'],
      ]);

      const board = await h.leaderboard.getLeaderboard('zoe');

      expect(board.top.map((entry) => entry.playerId)).toEqual(['adam', 'zoe']);
      expect(board.me?.position).toBe(2);
    });

    it('gives every player the position they have in the list', async () => {
      await seedScores(
        Array.from({ length: 40 }, (_, index) => [
          `p${index}`,
          [500, 300, 300, 100][index % 4] as number,
          `2026-01-01T00:00:0${index % 3}Z`,
        ]),
      );

      const { top } = await h.leaderboard.getLeaderboard();
      expect(top).toHaveLength(40);
      for (const entry of top) {
        const { me } = await h.leaderboard.getLeaderboard(entry.playerId);
        expect(me, entry.playerId).toEqual({
          playerId: entry.playerId,
          points: entry.points,
          position: entry.position,
        });
      }
    });
  });
});
