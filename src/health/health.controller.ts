import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Database } from '../database/database.js';
import { BetEventsConsumer } from '../messaging/bet-events.consumer.js';

@Controller()
export class HealthController {
  constructor(
    private readonly db: Database,
    private readonly consumer: BetEventsConsumer,
  ) {}

  /** Liveness: the process is up. Touches no dependency on purpose. */
  @Get('health')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Readiness: PostgreSQL answers and the RabbitMQ consumer is attached. */
  @Get('ready')
  async ready(): Promise<{ status: 'ok' }> {
    const database = await this.db.ping().then(
      () => 'up' as const,
      () => 'down' as const,
    );
    const rabbitmq = this.consumer.isConsuming() ? 'up' : 'down';

    if (database === 'down' || rabbitmq === 'down') {
      throw new ServiceUnavailableException({
        status: 'unavailable',
        database,
        rabbitmq,
      });
    }
    return { status: 'ok' };
  }
}
