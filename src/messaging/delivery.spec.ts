import type { ConsumeMessage } from 'amqplib';
import { previousFailures, withoutDeathHeaders } from './delivery.js';
import { TOPOLOGY } from './topology.js';

const messageWith = (headers?: Record<string, unknown>) =>
  ({ properties: { headers } }) as unknown as ConsumeMessage;

describe('previousFailures', () => {
  it('is 0 for a message that has never failed', () => {
    expect(previousFailures(messageWith())).toBe(0);
    expect(previousFailures(messageWith({}))).toBe(0);
  });

  it('counts how many times the main queue dead-lettered the message', () => {
    const message = messageWith({
      'x-death': [
        { queue: TOPOLOGY.retryQueue, reason: 'expired', count: 3 },
        { queue: TOPOLOGY.queue, reason: 'rejected', count: 3 },
      ],
    });
    expect(previousFailures(message)).toBe(3);
  });

  it('adds up every reason the main queue gave the message up for', () => {
    const message = messageWith({
      'x-death': [
        { queue: TOPOLOGY.queue, reason: 'rejected', count: 2 },
        { queue: TOPOLOGY.queue, reason: 'delivery_limit', count: 1 },
      ],
    });
    expect(previousFailures(message)).toBe(3);
  });

  it('ignores a malformed header instead of failing the message', () => {
    expect(previousFailures(messageWith({ 'x-death': 'oops' }))).toBe(0);
    expect(
      previousFailures(
        messageWith({ 'x-death': [null, { queue: TOPOLOGY.queue }] }),
      ),
    ).toBe(0);
  });
});

describe('withoutDeathHeaders', () => {
  it('drops dead-letter bookkeeping and keeps everything else', () => {
    expect(
      withoutDeathHeaders({
        'x-death': [],
        'x-first-death-reason': 'rejected',
        'x-last-death-queue': TOPOLOGY.queue,
        'x-dead-reason': 'invalid_payload',
        'x-dead-attempts': 3,
        'x-trace-id': 'abc',
      }),
    ).toEqual({ 'x-trace-id': 'abc' });
  });

  it('handles a message without headers', () => {
    expect(withoutDeathHeaders(undefined)).toEqual({});
  });
});
