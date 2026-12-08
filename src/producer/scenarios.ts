import { calculatePoints } from '../scoring/points.js';
import type { FxRateTable } from '../config/fx-rates.js';
import { BET_ROLLBACK, BET_SETTLED } from '../scoring/bet-event.js';
import type { OutgoingEvent } from './publisher.js';

export interface Scenario {
  events: OutgoingEvent[];
  /** playerId -> points the leaderboard must show once everything is processed. */
  expectedPoints: Map<string, number>;
  /** Messages that must end up in the dead-letter queue. */
  expectedDeadLetters: number;
  notes: string[];
}

interface Bet {
  betId: string;
  playerId: string;
  currency: string;
  stake: string;
  winAmount: string;
  settledAt: string;
}

const settled = (bet: Bet): OutgoingEvent => ({ type: BET_SETTLED, body: bet });
const rollback = (bet: Bet): OutgoingEvent => ({
  type: BET_ROLLBACK,
  body: bet,
});

/**
 * A small, fixed story that walks through every edge case. Ids are constant
 * on purpose: publish it twice and the leaderboard does not change.
 */
export function demoScenario(): Scenario {
  const at = '2026-01-15T12:00:00Z';
  const bet = (
    betId: string,
    playerId: string,
    currency: string,
    stake: string,
    winAmount: string,
  ): Bet => ({ betId, playerId, currency, stake, winAmount, settledAt: at });

  const aliceUsd = bet('demo-bet-1', 'alice', 'USD', '10.00', '100.00');
  const bobEur = bet('demo-bet-2', 'bob', 'EUR', '20.00', '50.00');
  const carolJpy = bet('demo-bet-3', 'carol', 'JPY', '1000', '10000');
  const daveUsd = bet('demo-bet-4', 'dave', 'USD', '50.00', '200.00');
  const erinUsd = bet('demo-bet-5', 'erin', 'USD', '30.00', '300.00');
  const frankLost = bet('demo-bet-6', 'frank', 'USD', '25.00', '0');
  const aliceGbp = bet('demo-bet-7', 'alice', 'GBP', '5.00', '19.99');
  const bobCents = bet('demo-bet-8', 'bob', 'USD', '1.00', '0.99');

  return {
    events: [
      settled(aliceUsd),
      settled(aliceUsd), // redelivery
      settled(bobEur),
      settled(carolJpy),
      settled(daveUsd),
      rollback(daveUsd),
      rollback(daveUsd), // double rollback
      rollback(erinUsd), // rollback overtakes its bet.settled
      settled(erinUsd),
      settled(frankLost),
      settled(aliceGbp),
      settled(bobCents),
      // The three below are broken on purpose and must be parked in the DLQ.
      { type: BET_SETTLED, body: '{"betId": "demo-broken-json", ' },
      settled({ ...bet('demo-bet-9', 'mallory', 'USD', '1.00', '-500.00') }),
      settled(bet('demo-bet-10', 'trent', 'XXX', '1.00', '100.00')),
    ],
    expectedPoints: new Map([
      ['alice', 125],
      ['carol', 64],
      ['bob', 54],
      ['dave', 0],
      ['erin', 0],
      ['frank', 0],
      ['mallory', 0],
      ['trent', 0],
    ]),
    expectedDeadLetters: 3,
    notes: [
      'alice   100.00 USD -> 100, sent twice (duplicate ignored); 19.99 GBP x 1.27 = 25.3873 -> 25',
      'bob     50.00 EUR x 1.08 = 54.00 -> 54; 0.99 USD -> 0 (less than a whole dollar)',
      'carol   10000 JPY x 0.0064 = 64 -> 64',
      'dave    200.00 USD -> 200, then rollback (twice) -> 0',
      'erin    rollback arrives before bet.settled -> the late bet.settled is ignored -> 0',
      'frank   lost bet (winAmount 0) -> 0',
      'DLQ     broken JSON, negative winAmount, unknown currency XXX',
    ],
  };
}

export interface RandomOptions {
  bets: number;
  players: number;
  /** Share of bets whose bet.settled is published more than once. */
  duplicateRate: number;
  /** Share of bets that are rolled back. */
  rollbackRate: number;
}

/**
 * Random traffic with duplicates and rollbacks, shuffled, so some rollbacks
 * overtake their bet.settled. Ids carry a unique run prefix, so every run is
 * independent of what is already in the database.
 *
 * The expected totals do not depend on the delivery order, by design of the
 * service: a bet counts iff it has a bet.settled and no rollback.
 */
export function randomScenario(
  options: RandomOptions,
  rates: FxRateTable,
  random: () => number = Math.random,
): Scenario {
  const run = crypto.randomUUID().slice(0, 8);
  const currencies = [...rates.keys()];
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(random() * items.length)] as T;
  const cents = (max: number): string =>
    (Math.floor(random() * max * 100) / 100).toFixed(2);

  const events: OutgoingEvent[] = [];
  const expectedPoints = new Map<string, number>();
  for (let player = 0; player < options.players; player += 1) {
    expectedPoints.set(`run-${run}-player-${player}`, 0);
  }
  const players = [...expectedPoints.keys()];
  const startedAt = Date.now();

  for (let index = 0; index < options.bets; index += 1) {
    const playerId = pick(players);
    const currency = pick(currencies);
    const lost = random() < 0.4;
    const bet: Bet = {
      betId: `run-${run}-bet-${index}`,
      playerId,
      currency,
      stake: cents(500),
      winAmount: lost ? '0' : cents(5000),
      settledAt: new Date(startedAt + index).toISOString(),
    };

    const copies =
      random() < options.duplicateRate ? 2 + Math.floor(random() * 2) : 1;
    for (let copy = 0; copy < copies; copy += 1) events.push(settled(bet));

    if (random() < options.rollbackRate) {
      events.push(rollback(bet));
      if (random() < 0.5) events.push(rollback(bet));
    } else {
      const { points } = calculatePoints(
        bet.winAmount,
        rates.get(currency) as string,
      );
      expectedPoints.set(
        playerId,
        (expectedPoints.get(playerId) ?? 0) + Number(points),
      );
    }
  }

  // Fisher-Yates shuffle.
  for (let i = events.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [events[i], events[j]] = [
      events[j] as OutgoingEvent,
      events[i] as OutgoingEvent,
    ];
  }

  return {
    events,
    expectedPoints,
    expectedDeadLetters: 0,
    notes: [
      `run ${run}: ${options.bets} bets by ${options.players} players, ` +
        `${events.length} messages after duplicates and rollbacks, shuffled`,
    ],
  };
}
