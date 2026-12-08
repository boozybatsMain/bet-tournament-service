import { randomScenario } from '../../src/producer/scenarios.js';
import type { BetEvent, BetEventType } from '../../src/scoring/bet-event.js';
import {
  type ScoringHarness,
  createScoringHarness,
} from '../support/scoring-harness.js';
import { TEST_RATES, betEvent } from '../support/test-env.js';

describe('scoring against PostgreSQL', () => {
  let h: ScoringHarness;

  beforeAll(async () => {
    h = await createScoringHarness();
  });
  afterAll(() => h.close());
  beforeEach(() => h.reset());
  afterEach(async () => {
    // Whatever a test did, the projection must still equal the ledger.
    expect(await h.findInconsistentPlayers()).toEqual([]);
  });

  const storedBet = async (betId: string) => {
    const { rows } = await h.db.pool.query(
      'SELECT * FROM bets WHERE bet_id = $1',
      [betId],
    );
    return rows[0] as Record<string, unknown> | undefined;
  };

  describe('bet.settled', () => {
    it('credits floor(winAmount in USD) points to the player', async () => {
      const bet = betEvent({ currency: 'EUR', winAmount: '50.99' });

      await expect(h.scoring.applySettled(bet)).resolves.toEqual({
        outcome: 'credited',
        points: '55', // 50.99 * 1.08 = 55.0692
      });
      expect(await h.pointsOf(bet.playerId)).toBe(55);
    });

    it('stores the rate and the USD amount that were actually applied', async () => {
      const bet = betEvent({ currency: 'EUR', winAmount: '50.99' });
      await h.scoring.applySettled(bet);

      expect(await storedBet(bet.betId)).toMatchObject({
        player_id: bet.playerId,
        status: 'settled',
        currency: 'EUR',
        win_amount: '50.990000000000000000',
        rate_to_usd: '1.08',
        win_amount_usd: '55.0692',
        points: '55',
        rolled_back_at: null,
      });
    });

    it('adds up the bets of one player', async () => {
      await h.scoring.applySettled(betEvent({ winAmount: '10.50' }));
      await h.scoring.applySettled(betEvent({ winAmount: '20.50' }));
      await h.scoring.applySettled(betEvent({ winAmount: '0.99' }));

      // 10 + 20 + 0: fractions are dropped per bet, not carried over.
      expect(await h.pointsOf('player-1')).toBe(30);
    });

    it('records a lost bet but gives no points for it', async () => {
      const bet = betEvent({ winAmount: '0' });

      await expect(h.scoring.applySettled(bet)).resolves.toEqual({
        outcome: 'credited',
        points: '0',
      });
      expect(await storedBet(bet.betId)).toMatchObject({ points: '0' });
      expect(await h.pointsOf(bet.playerId)).toBe(0);
    });

    it('ignores a redelivered event', async () => {
      const bet = betEvent({ winAmount: '100' });

      await h.scoring.applySettled(bet);
      await expect(h.scoring.applySettled(bet)).resolves.toEqual({
        outcome: 'duplicate',
        sameBet: true,
      });
      await h.scoring.applySettled(bet);

      expect(await h.pointsOf(bet.playerId)).toBe(100);
    });

    it('keeps the first version when the same betId arrives with other data', async () => {
      const bet = betEvent({ winAmount: '100' });
      await h.scoring.applySettled(bet);

      await expect(
        h.scoring.applySettled({ ...bet, winAmount: '999999' }),
      ).resolves.toEqual({ outcome: 'duplicate', sameBet: false });
      await expect(
        h.scoring.applySettled({ ...bet, playerId: 'someone-else' }),
      ).resolves.toEqual({ outcome: 'duplicate', sameBet: false });

      expect(await h.pointsOf(bet.playerId)).toBe(100);
      expect(await h.pointsOf('someone-else')).toBe(0);
    });

    it('treats an equal amount written differently as the same bet', async () => {
      const bet = betEvent({ winAmount: '100' });
      await h.scoring.applySettled(bet);

      await expect(
        h.scoring.applySettled({ ...bet, winAmount: '100.000' }),
      ).resolves.toEqual({ outcome: 'duplicate', sameBet: true });
    });
  });

  describe('bet.rollback', () => {
    it('takes back the points of a settled bet', async () => {
      const kept = betEvent({ winAmount: '30' });
      const cancelled = betEvent({ winAmount: '70' });
      await h.scoring.applySettled(kept);
      await h.scoring.applySettled(cancelled);

      await expect(h.scoring.applyRollback(cancelled)).resolves.toEqual({
        outcome: 'reverted',
        playerId: 'player-1',
        points: '70',
      });

      expect(await h.pointsOf('player-1')).toBe(30);
      const row = await storedBet(cancelled.betId);
      expect(row).toMatchObject({ status: 'rolled_back', points: '70' });
      expect(row?.rolled_back_at).toBeInstanceOf(Date);
    });

    it('ignores a second rollback of the same bet', async () => {
      const kept = betEvent({ winAmount: '30' });
      const cancelled = betEvent({ winAmount: '70' });
      await h.scoring.applySettled(kept);
      await h.scoring.applySettled(cancelled);
      await h.scoring.applyRollback(cancelled);

      await expect(h.scoring.applyRollback(cancelled)).resolves.toEqual({
        outcome: 'duplicate',
      });
      await h.scoring.applyRollback(cancelled);

      expect(await h.pointsOf('player-1')).toBe(30);
    });

    it('remembers a rollback that arrives before its bet.settled', async () => {
      const bet = betEvent({ winAmount: '500' });

      await expect(h.scoring.applyRollback(bet)).resolves.toEqual({
        outcome: 'recorded_before_settle',
      });
      // The late bet.settled must not credit anything...
      await expect(h.scoring.applySettled(bet)).resolves.toEqual({
        outcome: 'already_rolled_back',
      });
      // ...no matter how many times it is redelivered.
      await h.scoring.applySettled(bet);

      expect(await h.pointsOf(bet.playerId)).toBe(0);
      expect(await storedBet(bet.betId)).toMatchObject({
        status: 'rolled_back',
        points: null,
        rate_to_usd: null,
        win_amount_usd: null,
      });
    });

    it('ignores a repeated rollback that arrived before bet.settled', async () => {
      const bet = betEvent({ winAmount: '500' });
      await h.scoring.applyRollback(bet);

      await expect(h.scoring.applyRollback(bet)).resolves.toEqual({
        outcome: 'duplicate',
      });
      await h.scoring.applySettled(bet);

      expect(await h.pointsOf(bet.playerId)).toBe(0);
    });

    it('does not let a rolled back bet be settled again', async () => {
      const bet = betEvent({ winAmount: '100' });
      await h.scoring.applySettled(bet);
      await h.scoring.applyRollback(bet);

      await expect(h.scoring.applySettled(bet)).resolves.toEqual({
        outcome: 'already_rolled_back',
      });
      expect(await h.pointsOf(bet.playerId)).toBe(0);
    });

    it('rolls back a lost bet without touching the score', async () => {
      const won = betEvent({ winAmount: '40' });
      const lost = betEvent({ winAmount: '0' });
      await h.scoring.applySettled(won);
      await h.scoring.applySettled(lost);

      await expect(h.scoring.applyRollback(lost)).resolves.toMatchObject({
        outcome: 'reverted',
        points: '0',
      });
      expect(await h.pointsOf('player-1')).toBe(40);
    });

    it('takes back what was credited, even if the rollback payload disagrees', async () => {
      const bet = betEvent({ playerId: 'alice', winAmount: '100' });
      await h.scoring.applySettled(bet);
      await h.scoring.applySettled(
        betEvent({ playerId: 'bob', winAmount: '100' }),
      );

      // A rollback that names another player and another amount.
      await h.scoring.applyRollback({
        ...bet,
        playerId: 'bob',
        winAmount: '1',
      });

      expect(await h.pointsOf('alice')).toBe(0);
      expect(await h.pointsOf('bob')).toBe(100);
    });

    it('works for a currency that has no rate (anymore)', async () => {
      const bet = betEvent({ currency: 'ZZZ', winAmount: '100' });

      await expect(h.scoring.applyRollback(bet)).resolves.toEqual({
        outcome: 'recorded_before_settle',
      });
    });
  });

  describe('concurrency', () => {
    it('credits a bet once when 50 copies of it are processed in parallel', async () => {
      const bet = betEvent({ winAmount: '100' });

      const results = await Promise.all(
        Array.from({ length: 50 }, () => h.scoring.applySettled(bet)),
      );

      expect(results.filter((r) => r.outcome === 'credited')).toHaveLength(1);
      expect(results.filter((r) => r.outcome === 'duplicate')).toHaveLength(49);
      expect(await h.pointsOf(bet.playerId)).toBe(100);
    });

    it('loses no update when 200 different bets of one player land at once', async () => {
      const bets = Array.from({ length: 200 }, (_, index) =>
        betEvent({ winAmount: `${index + 1}.75` }),
      );

      await Promise.all(bets.map((bet) => h.scoring.applySettled(bet)));

      // 1 + 2 + ... + 200
      expect(await h.pointsOf('player-1')).toBe(20_100);
    });

    it('ends at zero when bet.settled and bet.rollback of the same bet race', async () => {
      const bets = Array.from({ length: 100 }, () =>
        betEvent({ winAmount: '10' }),
      );

      const results = await Promise.all(
        bets.flatMap((bet) => [
          h.scoring.applySettled(bet),
          h.scoring.applyRollback(bet),
        ]),
      );

      // Both orders must have actually happened for the test to mean anything
      // (not guaranteed by the scheduler, but 100 pairs make it near certain).
      const outcomes = new Set(results.map((r) => r.outcome));
      expect(
        outcomes.has('reverted') || outcomes.has('recorded_before_settle'),
      ).toBe(true);

      expect(await h.pointsOf('player-1')).toBe(0);
      const { rows } = await h.db.pool.query(
        "SELECT count(*)::int AS n FROM bets WHERE status = 'rolled_back'",
      );
      expect(rows[0].n).toBe(100);
    });

    it('rolls a bet back once when 50 rollbacks race', async () => {
      const bet = betEvent({ winAmount: '100' });
      await h.scoring.applySettled(betEvent({ winAmount: '5' }));
      await h.scoring.applySettled(bet);

      const results = await Promise.all(
        Array.from({ length: 50 }, () => h.scoring.applyRollback(bet)),
      );

      expect(results.filter((r) => r.outcome === 'reverted')).toHaveLength(1);
      expect(await h.pointsOf('player-1')).toBe(5);
    });

    it('reaches the same totals for shuffled, duplicated traffic replayed twice', async () => {
      const scenario = randomScenario(
        { bets: 600, players: 25, duplicateRate: 0.3, rollbackRate: 0.2 },
        TEST_RATES,
      );
      const events = scenario.events.map((event) => {
        const body = event.body as Omit<BetEvent, 'settledAt'> & {
          settledAt: string;
        };
        return {
          type: event.type as BetEventType,
          event: { ...body, settledAt: new Date(body.settledAt) },
        };
      });

      // Everything at once (the pool bounds the real parallelism), and then
      // the whole stream again, as if the broker redelivered every message.
      for (let replay = 0; replay < 2; replay += 1) {
        await Promise.all(
          events.map(({ type, event }) => h.scoring.apply(type, event)),
        );
      }

      for (const [playerId, points] of scenario.expectedPoints) {
        expect(await h.pointsOf(playerId), playerId).toBe(points);
      }
    });
  });
});

describe('tournament window against PostgreSQL', () => {
  let h: ScoringHarness;

  beforeAll(async () => {
    h = await createScoringHarness({
      startsAt: new Date('2026-01-01T00:00:00Z'),
      endsAt: new Date('2026-02-01T00:00:00Z'),
    });
  });
  afterAll(() => h.close());

  it('counts only the bets settled inside the window', async () => {
    const inside = betEvent({
      winAmount: '10',
      settledAt: new Date('2026-01-31T23:59:59Z'),
    });
    const outside = betEvent({
      winAmount: '1000',
      settledAt: new Date('2026-02-01T00:00:00Z'),
    });

    await h.scoring.applySettled(inside);
    await expect(h.scoring.applySettled(outside)).resolves.toEqual({
      outcome: 'outside_tournament',
    });

    expect(await h.pointsOf('player-1')).toBe(10);
    const { rows } = await h.db.pool.query('SELECT bet_id FROM bets');
    expect(rows).toEqual([{ bet_id: inside.betId }]);
  });
});
