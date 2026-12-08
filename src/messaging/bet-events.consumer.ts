import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import {
  type ChannelModel,
  type ConfirmChannel,
  type ConsumeMessage,
  type RecoveringChannelModel,
  connect,
} from 'amqplib';
import { NonRetriableError, UnknownEventTypeError } from '../common/errors.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { isBetEventType, parseBetEvent } from '../scoring/bet-event.js';
import { ScoringService } from '../scoring/scoring.service.js';
import {
  DEAD_HEADERS,
  previousFailures,
  publishConfirmed,
  withoutDeathHeaders,
} from './delivery.js';
import { TOPOLOGY, assertTopology } from './topology.js';

/** How long shutdown waits for messages that are already being processed. */
const DRAIN_TIMEOUT_MS = 10_000;

/**
 * Consumes bet events with at-least-once delivery.
 *
 * A message is acknowledged only after its database transaction has
 * committed. If the process dies in between, the broker redelivers the
 * message and the idempotent ScoringService turns the repeat into a no-op.
 *
 * Failure handling:
 *  - NonRetriableError (bad payload, unknown currency/event type): parked in
 *    the DLQ at once, retrying cannot help;
 *  - anything else is assumed transient: rejected into the retry queue, which
 *    returns it after RABBITMQ_RETRY_DELAY_MS; after RABBITMQ_MAX_ATTEMPTS
 *    failed attempts it is parked in the DLQ.
 * A message is never dropped: it is acked only once it is either processed or
 * confirmed by the broker to be in the DLQ.
 */
@Injectable()
export class BetEventsConsumer
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(BetEventsConsumer.name);
  private connection: RecoveringChannelModel | null = null;
  private channel: ConfirmChannel | null = null;
  private consumerTag: string | null = null;
  private readonly inFlight = new Set<Promise<void>>();
  private shuttingDown = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly scoring: ScoringService,
  ) {}

  /** True while a channel is open and the consumer is registered. */
  isConsuming(): boolean {
    return this.channel !== null;
  }

  async onApplicationBootstrap(): Promise<void> {
    // waitForConnect: false -> the HTTP API starts (and keeps serving the
    // leaderboard) even when the broker is down; amqplib keeps reconnecting
    // with exponential backoff and re-runs `setup` on every new connection.
    const connection = await connect(this.config.rabbitmq.url, {
      recovery: {
        waitForConnect: false,
        initialDelay: 500,
        maxDelay: 10_000,
        setup: (model: ChannelModel) => this.startConsuming(model),
      },
    });
    connection.on('error', (error) => {
      this.logger.warn(`RabbitMQ connection error: ${error.message}`);
    });
    connection.on('connect-failed', (error) => {
      this.logger.warn(`RabbitMQ connection attempt failed: ${error.message}`);
    });
    connection.on('disconnect', (error) => {
      this.logger.warn(`RabbitMQ disconnected: ${error.message}`);
    });
    this.connection = connection;
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.shuttingDown = true;
    const { channel, consumerTag, connection } = this;

    // 1. Stop receiving new messages.
    if (channel && consumerTag) {
      await channel.cancel(consumerTag).catch(() => undefined);
    }
    // 2. Let in-flight messages finish and be acked (bounded wait). Whatever
    //    does not make it stays unacked and is redelivered by the broker.
    await Promise.race([
      Promise.allSettled(this.inFlight),
      new Promise((resolve) => setTimeout(resolve, DRAIN_TIMEOUT_MS).unref()),
    ]);
    // 3. Close the channel and the connection.
    await channel?.close().catch(() => undefined);
    await connection?.close().catch(() => undefined);
  }

  private async startConsuming(model: ChannelModel): Promise<void> {
    const channel = await model.createConfirmChannel();
    channel.on('error', (error: Error) => {
      this.logger.error(`RabbitMQ channel error: ${error.message}`);
    });
    channel.on('close', () => {
      if (this.channel === channel) {
        this.channel = null;
        this.consumerTag = null;
      }
      // A channel can die while its connection stays up (the broker closes it
      // on a protocol error). Recovery is driven by the connection, so drop
      // the connection and let amqplib reconnect and run `setup` again.
      if (!this.shuttingDown) this.recycle(model);
    });

    await assertTopology(channel, this.config.rabbitmq.retryDelayMs);
    await channel.prefetch(this.config.rabbitmq.prefetch);

    const { consumerTag } = await channel.consume(TOPOLOGY.queue, (message) => {
      if (message === null) {
        // The broker cancelled the consumer (e.g. the queue was deleted).
        this.logger.warn('Consumer cancelled by the broker, reconnecting');
        this.recycle(model);
        return;
      }
      const processing = this.handle(channel, message).finally(() => {
        this.inFlight.delete(processing);
      });
      this.inFlight.add(processing);
    });

    this.channel = channel;
    this.consumerTag = consumerTag;
    this.logger.log(
      `Consuming ${TOPOLOGY.queue} (prefetch ${this.config.rabbitmq.prefetch})`,
    );
  }

  private async handle(
    channel: ConfirmChannel,
    message: ConsumeMessage,
  ): Promise<void> {
    const { routingKey } = message.fields;
    try {
      if (!isBetEventType(routingKey)) {
        throw new UnknownEventTypeError(routingKey);
      }
      const event = parseBetEvent(message.content);
      const result = await this.scoring.apply(routingKey, event);

      const details = { type: routingKey, betId: event.betId, ...result };
      if (
        result.outcome === 'duplicate' &&
        'sameBet' in result &&
        !result.sameBet
      ) {
        // Same betId, different content: an upstream bug worth an alert.
        // First write wins; the stored bet is not changed.
        this.logger.warn('Bet event conflicts with the stored bet', details);
      } else {
        this.logger.log('Bet event processed', details);
      }
      this.acknowledge(() => channel.ack(message));
    } catch (error) {
      await this.handleFailure(channel, message, error);
    }
  }

  private async handleFailure(
    channel: ConfirmChannel,
    message: ConsumeMessage,
    error: unknown,
  ): Promise<void> {
    const { maxAttempts, retryDelayMs } = this.config.rabbitmq;
    const attempt = previousFailures(message) + 1;
    const nonRetriable = error instanceof NonRetriableError;
    const errorMessage = error instanceof Error ? error.message : String(error);
    const details = {
      type: message.fields.routingKey,
      messageId: message.properties.messageId as unknown,
      attempt,
      error: errorMessage,
    };

    if (!nonRetriable && attempt < maxAttempts) {
      this.logger.warn(
        `Bet event failed, retrying in ${retryDelayMs} ms`,
        details,
      );
      // requeue=false: the main queue dead-letters it into the retry queue.
      this.acknowledge(() => channel.nack(message, false, false));
      return;
    }

    const reason = nonRetriable ? error.reason : 'max_attempts_exceeded';
    try {
      await this.park(channel, message, reason, errorMessage, attempt);
      this.logger.error('Bet event parked in the DLQ', { ...details, reason });
      this.acknowledge(() => channel.ack(message));
    } catch (parkError) {
      // Could not confirm the DLQ copy: do not ack. Send the original through
      // the retry loop instead, so it is never lost.
      this.logger.error('Failed to park a bet event, sending it to retry', {
        ...details,
        parkError: (parkError as Error).message,
      });
      this.acknowledge(() => channel.nack(message, false, false));
    }
  }

  /** Publishes a copy to the DLQ and resolves once the broker confirmed it. */
  private park(
    channel: ConfirmChannel,
    message: ConsumeMessage,
    reason: string,
    errorMessage: string,
    attempts: number,
  ): Promise<void> {
    return publishConfirmed(
      channel,
      TOPOLOGY.deadExchange,
      message.fields.routingKey,
      message.content,
      {
        ...message.properties,
        persistent: true,
        headers: {
          ...withoutDeathHeaders(message.properties.headers),
          [DEAD_HEADERS.reason]: reason,
          [DEAD_HEADERS.error]: errorMessage.slice(0, 500),
          [DEAD_HEADERS.attempts]: attempts,
          [DEAD_HEADERS.at]: new Date().toISOString(),
        },
      },
    );
  }

  /**
   * Runs an ack/nack. If the channel has closed meanwhile the call throws;
   * that is fine: the broker has already requeued every unacked message of
   * that channel, and processing it again is safe.
   */
  private acknowledge(action: () => void): void {
    try {
      action();
    } catch (error) {
      this.logger.warn(
        `Could not acknowledge a message, the broker will redeliver it: ${(error as Error).message}`,
      );
    }
  }

  private recycle(model: ChannelModel): void {
    try {
      model.close().catch(() => undefined);
    } catch {
      // Already closed: recovery is on its way.
    }
  }
}
