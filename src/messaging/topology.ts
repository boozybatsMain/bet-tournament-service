import type { Channel } from 'amqplib';
import { BET_ROLLBACK, BET_SETTLED } from '../scoring/bet-event.js';

/**
 * RabbitMQ topology owned by this service.
 *
 *   bets.events (topic) --bet.settled|bet.rollback--> [bet-events]
 *
 *   [bet-events] --nack--> retry (fanout) --> [bet-events.retry] (TTL)
 *                --expired--> requeue (fanout) --> [bet-events]
 *
 *   consumer --gives up--> dead (fanout) --> [bet-events.dlq]
 *
 * The retry and requeue exchanges are private fanouts on purpose: a message
 * that is retried must come back to this service only (never be re-published
 * to `bets.events`, where other subscribers would see it twice), and it must
 * keep its original routing key, because the routing key is the event type.
 */
export const TOPOLOGY = {
  /** The public contract: upstream publishes bet events here. */
  eventsExchange: 'bets.events',
  queue: 'tournament.bet-events',
  retryExchange: 'tournament.bet-events.retry',
  retryQueue: 'tournament.bet-events.retry',
  requeueExchange: 'tournament.bet-events.requeue',
  deadExchange: 'tournament.bet-events.dead',
  deadQueue: 'tournament.bet-events.dlq',
} as const;

/** Replicated when the broker is a cluster; a message survives a node loss. */
const QUORUM = { 'x-queue-type': 'quorum' } as const;

/**
 * Dead-lettering is at-most-once by default: the broker may drop a message it
 * fails to route to the dead-letter target. These two arguments switch it to
 * at-least-once, so a message leaves a queue only after the next queue has it.
 */
const SAFE_DEAD_LETTERING = {
  'x-dead-letter-strategy': 'at-least-once',
  'x-overflow': 'reject-publish',
} as const;

export async function assertEventsExchange(channel: Channel): Promise<void> {
  await channel.assertExchange(TOPOLOGY.eventsExchange, 'topic', {
    durable: true,
  });
}

/** Idempotent: declares everything the consumer needs. Runs on every (re)connect. */
export async function assertTopology(
  channel: Channel,
  retryDelayMs: number,
): Promise<void> {
  await assertEventsExchange(channel);
  for (const exchange of [
    TOPOLOGY.retryExchange,
    TOPOLOGY.requeueExchange,
    TOPOLOGY.deadExchange,
  ]) {
    await channel.assertExchange(exchange, 'fanout', { durable: true });
  }

  await channel.assertQueue(TOPOLOGY.queue, {
    durable: true,
    arguments: {
      ...QUORUM,
      ...SAFE_DEAD_LETTERING,
      'x-dead-letter-exchange': TOPOLOGY.retryExchange,
    },
  });
  await channel.assertQueue(TOPOLOGY.retryQueue, {
    durable: true,
    arguments: {
      ...QUORUM,
      ...SAFE_DEAD_LETTERING,
      'x-message-ttl': retryDelayMs,
      'x-dead-letter-exchange': TOPOLOGY.requeueExchange,
    },
  });
  await channel.assertQueue(TOPOLOGY.deadQueue, {
    durable: true,
    arguments: { ...QUORUM },
  });

  for (const eventType of [BET_SETTLED, BET_ROLLBACK]) {
    await channel.bindQueue(TOPOLOGY.queue, TOPOLOGY.eventsExchange, eventType);
  }
  await channel.bindQueue(TOPOLOGY.queue, TOPOLOGY.requeueExchange, '');
  await channel.bindQueue(TOPOLOGY.retryQueue, TOPOLOGY.retryExchange, '');
  await channel.bindQueue(TOPOLOGY.deadQueue, TOPOLOGY.deadExchange, '');
}
