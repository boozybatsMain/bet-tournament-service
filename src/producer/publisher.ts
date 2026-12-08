import { type ChannelModel, type ConfirmChannel, connect } from 'amqplib';
import { TOPOLOGY, assertEventsExchange } from '../messaging/topology.js';

export interface OutgoingEvent {
  /** Routing key: normally a BetEventType, any string to craft a broken message. */
  type: string;
  /** An object is sent as JSON; a string is sent verbatim (to craft broken messages). */
  body: object | string;
}

/**
 * Publishes bet events the way a careful upstream would:
 * persistent messages, publisher confirms, and `mandatory` so that a message
 * no queue is bound for comes back instead of vanishing.
 */
export class EventPublisher {
  private returned = 0;

  private constructor(
    private readonly connection: ChannelModel,
    private readonly channel: ConfirmChannel,
  ) {}

  static async connect(url: string): Promise<EventPublisher> {
    const connection = await connect(url);
    const channel = await connection.createConfirmChannel();
    await assertEventsExchange(channel);
    const publisher = new EventPublisher(connection, channel);
    channel.on('return', () => {
      publisher.returned += 1;
    });
    return publisher;
  }

  /** Publishes in the given order and resolves once the broker confirmed everything. */
  async publishAll(events: readonly OutgoingEvent[]): Promise<void> {
    for (const event of events) {
      const content = Buffer.from(
        typeof event.body === 'string'
          ? event.body
          : JSON.stringify(event.body),
      );
      const canContinue = this.channel.publish(
        TOPOLOGY.eventsExchange,
        event.type,
        content,
        {
          persistent: true,
          mandatory: true,
          contentType: 'application/json',
          messageId: crypto.randomUUID(),
          timestamp: Math.floor(Date.now() / 1000),
        },
      );
      if (!canContinue) {
        await new Promise((resolve) => this.channel.once('drain', resolve));
      }
    }
    await this.channel.waitForConfirms();

    if (this.returned > 0) {
      throw new Error(
        `${this.returned} message(s) were unroutable: is the service running? ` +
          'It declares the queue and its bindings on startup.',
      );
    }
  }

  async close(): Promise<void> {
    await this.channel.close();
    await this.connection.close();
  }
}
