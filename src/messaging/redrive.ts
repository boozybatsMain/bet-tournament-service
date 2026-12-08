import type { ConfirmChannel } from 'amqplib';
import { publishConfirmed, withoutDeathHeaders } from './delivery.js';
import { TOPOLOGY } from './topology.js';

/**
 * Moves parked messages from the DLQ back into the main queue, e.g. after a
 * missing FX rate was added or a bug was fixed. Returns how many were moved.
 *
 * Safe to run at any time and to interrupt: a message is acked in the DLQ only
 * after the broker confirmed its copy, and a copy processed twice is a no-op
 * because processing is idempotent. Attempt counters start over.
 *
 * It goes through the private requeue exchange, not `bets.events`, so other
 * subscribers of bet events do not receive the message again.
 */
export async function redriveDeadLetters(
  channel: ConfirmChannel,
): Promise<number> {
  // Bounded by the size at the start: a message that fails again and returns
  // to the DLQ meanwhile is left for the next run instead of looping forever.
  const { messageCount } = await channel.checkQueue(TOPOLOGY.deadQueue);

  let moved = 0;
  while (moved < messageCount) {
    const message = await channel.get(TOPOLOGY.deadQueue, { noAck: false });
    if (!message) break;

    await publishConfirmed(
      channel,
      TOPOLOGY.requeueExchange,
      message.fields.routingKey,
      message.content,
      {
        ...message.properties,
        persistent: true,
        headers: withoutDeathHeaders(message.properties.headers),
      },
    );
    channel.ack(message);
    moved += 1;
  }
  return moved;
}
