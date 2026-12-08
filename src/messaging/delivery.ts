import type {
  ConfirmChannel,
  ConsumeMessage,
  MessagePropertyHeaders,
  Options,
} from 'amqplib';
import { TOPOLOGY } from './topology.js';

/** Headers this service adds to a message it parks in the dead-letter queue. */
export const DEAD_HEADERS = {
  reason: 'x-dead-reason',
  error: 'x-dead-error',
  attempts: 'x-dead-attempts',
  at: 'x-dead-at',
} as const;

interface XDeathEntry {
  queue?: unknown;
  count?: unknown;
}

/**
 * How many times this message has already failed in the main queue.
 *
 * The broker maintains the `x-death` header: every time the message is
 * dead-lettered out of a queue, the entry for that queue gets its `count`
 * incremented. So the attempt counter lives in the message itself, survives
 * consumer restarts, and needs no storage on our side.
 */
export function previousFailures(message: ConsumeMessage): number {
  const deaths: unknown = message.properties.headers?.['x-death'];
  if (!Array.isArray(deaths)) return 0;

  let failures = 0;
  for (const entry of deaths as XDeathEntry[]) {
    if (entry?.queue !== TOPOLOGY.queue) continue;
    const count = Number(entry.count);
    if (Number.isFinite(count) && count > 0) failures += count;
  }
  return failures;
}

/** Original headers without the broker's and our own dead-letter bookkeeping. */
export function withoutDeathHeaders(
  headers: MessagePropertyHeaders | undefined,
): MessagePropertyHeaders {
  const ours = new Set<string>(Object.values(DEAD_HEADERS));
  return Object.fromEntries(
    Object.entries(headers ?? {}).filter(
      ([name]) =>
        name !== 'x-death' &&
        !name.startsWith('x-first-death-') &&
        !name.startsWith('x-last-death-') &&
        !ours.has(name),
    ),
  );
}

/** Publishes a message and resolves only after the broker has confirmed it. */
export function publishConfirmed(
  channel: ConfirmChannel,
  exchange: string,
  routingKey: string,
  content: Buffer,
  options: Options.Publish,
): Promise<void> {
  return new Promise((resolve, reject) => {
    channel.publish(exchange, routingKey, content, options, (error: unknown) =>
      error ? reject(error as Error) : resolve(),
    );
  });
}
