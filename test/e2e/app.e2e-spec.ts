import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  type ChannelModel,
  type ConfirmChannel,
  type GetMessage,
  connect,
} from 'amqplib';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { inject } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { APP_CONFIG, type AppConfig } from '../../src/config/app-config.js';
import { Database } from '../../src/database/database.js';
import { BetEventsConsumer } from '../../src/messaging/bet-events.consumer.js';
import { redriveDeadLetters } from '../../src/messaging/redrive.js';
import { TOPOLOGY } from '../../src/messaging/topology.js';
import { EventPublisher } from '../../src/producer/publisher.js';
import type { BetEvent, BetEventType } from '../../src/scoring/bet-event.js';
import { ScoringService } from '../../src/scoring/scoring.service.js';
import {
  betEvent,
  buildTestConfig,
  createTestDatabase,
  eventually,
} from '../support/test-env.js';

/**
 * The whole service, wired as in production, against a real PostgreSQL and a
 * real RabbitMQ: events go in through the broker, results come out of the
 * HTTP API. Retries are sped up (200 ms, 3 attempts) to keep the suite fast.
 */
describe('bet tournament service (e2e)', () => {
  let app: INestApplication<App>;
  let config: AppConfig;
  let publisher: EventPublisher;
  let rabbit: ChannelModel;
  let channel: ConfirmChannel;
  let scoring: ScoringService;

  beforeAll(async () => {
    config = buildTestConfig({
      databaseUrl: await createTestDatabase(),
      rabbitmqUrl: inject('rabbitmqUrl'),
      rabbitmq: { retryDelayMs: 200, maxAttempts: 3 },
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(APP_CONFIG)
      .useValue(config)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    scoring = app.get(ScoringService);

    await eventually(() =>
      expect(app.get(BetEventsConsumer).isConsuming()).toBe(true),
    );
    publisher = await EventPublisher.connect(config.rabbitmq.url);
    rabbit = await connect(config.rabbitmq.url);
    channel = await rabbit.createConfirmChannel();
  });

  afterAll(async () => {
    await publisher?.close();
    await rabbit?.close();
    await app?.close();
  });

  beforeEach(async () => {
    await channel.purgeQueue(TOPOLOGY.deadQueue);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const wire = (event: BetEvent) => ({
    ...event,
    settledAt: event.settledAt.toISOString(),
  });
  const publish = (...events: [BetEventType, BetEvent][]) =>
    publisher.publishAll(
      events.map(([type, event]) => ({ type, body: wire(event) })),
    );

  const standingOf = async (playerId: string) => {
    const response = await request(app.getHttpServer())
      .get('/leaderboard')
      .set('X-Player-Id', playerId)
      .expect(200);
    return response.body.me as { points: number; position: number | null };
  };

  /** Waits for `count` messages in the DLQ and returns them. */
  const takeDeadLetters = async (count: number): Promise<GetMessage[]> => {
    const taken: GetMessage[] = [];
    await eventually(async () => {
      const message = await channel.get(TOPOLOGY.deadQueue, { noAck: true });
      if (message) taken.push(message);
      expect(taken).toHaveLength(count);
    });
    return taken;
  };

  const queueDepth = async (queue: string) =>
    (await channel.checkQueue(queue)).messageCount;

  /** Makes scoring fail for one bet: the first `times` attempts, or always. */
  const failScoringFor = (betId: string, times = Infinity) => {
    const original = scoring.apply.bind(scoring);
    let failures = 0;
    return vi.spyOn(scoring, 'apply').mockImplementation((type, event) => {
      if (event.betId === betId && failures < times) {
        failures += 1;
        return Promise.reject(new Error('database is on fire'));
      }
      return original(type, event);
    });
  };

  describe('happy path', () => {
    it('turns bet.settled events into leaderboard points', async () => {
      await publish(
        [
          'bet.settled',
          betEvent({ playerId: 'e2e-alice', winAmount: '100.00' }),
        ],
        [
          'bet.settled',
          betEvent({
            playerId: 'e2e-alice',
            winAmount: '50.00',
            currency: 'EUR',
          }),
        ],
        ['bet.settled', betEvent({ playerId: 'e2e-bob', winAmount: '120.00' })],
      );

      await eventually(async () => {
        expect((await standingOf('e2e-alice')).points).toBe(154);
        expect((await standingOf('e2e-bob')).points).toBe(120);
      });

      const { body } = await request(app.getHttpServer())
        .get('/leaderboard')
        .set('X-Player-Id', 'e2e-bob')
        .expect(200);
      const ranked = (body.top as { playerId: string }[]).map(
        (e) => e.playerId,
      );
      expect(ranked.indexOf('e2e-alice')).toBeLessThan(
        ranked.indexOf('e2e-bob'),
      );
      expect(body.me).toEqual({
        playerId: 'e2e-bob',
        points: 120,
        position: ranked.indexOf('e2e-bob') + 1,
      });
    });

    it('accepts amounts as JSON numbers', async () => {
      await publisher.publishAll([
        {
          type: 'bet.settled',
          body:
            '{"betId":"e2e-numeric-1","playerId":"e2e-numeric","currency":"USD",' +
            '"stake":5,"winAmount":25.75,"settledAt":"2026-01-15T12:00:00Z"}',
        },
      ]);

      await eventually(async () =>
        expect((await standingOf('e2e-numeric')).points).toBe(25),
      );
    });
  });

  describe('duplicates, rollbacks and ordering', () => {
    it('counts a bet delivered three times once', async () => {
      const bet = betEvent({ playerId: 'e2e-dup', winAmount: '40' });
      const marker = betEvent({ playerId: 'e2e-dup', winAmount: '2' });

      await publish(
        ['bet.settled', bet],
        ['bet.settled', bet],
        ['bet.settled', bet],
        ['bet.settled', marker],
      );

      await eventually(async () =>
        expect((await standingOf('e2e-dup')).points).toBe(42),
      );
    });

    it('takes the points back on bet.rollback, once', async () => {
      const kept = betEvent({ playerId: 'e2e-rollback', winAmount: '10' });
      const cancelled = betEvent({
        playerId: 'e2e-rollback',
        winAmount: '500',
      });

      await publish(['bet.settled', kept], ['bet.settled', cancelled]);
      await eventually(async () =>
        expect((await standingOf('e2e-rollback')).points).toBe(510),
      );

      await publish(['bet.rollback', cancelled], ['bet.rollback', cancelled]);
      await eventually(async () =>
        expect((await standingOf('e2e-rollback')).points).toBe(10),
      );
    });

    it('ignores a bet.settled that arrives after its rollback', async () => {
      const bet = betEvent({ playerId: 'e2e-late', winAmount: '500' });
      const marker = betEvent({ playerId: 'e2e-late', winAmount: '3' });

      await publish(['bet.rollback', bet]);
      await eventually(async () => {
        const { rows } = await app
          .get(Database)
          .pool.query('SELECT status FROM bets WHERE bet_id = $1', [bet.betId]);
        expect(rows).toEqual([{ status: 'rolled_back' }]);
      });
      await publish(['bet.settled', bet], ['bet.settled', marker]);

      await eventually(async () =>
        expect((await standingOf('e2e-late')).points).toBe(3),
      );
    });
  });

  describe('failures', () => {
    it('parks messages that can never succeed in the DLQ, with the reason', async () => {
      const unknownCurrency = betEvent({
        playerId: 'e2e-poison',
        currency: 'XXX',
      });
      const negative = betEvent({ playerId: 'e2e-poison', winAmount: '-5' });
      const fine = betEvent({ playerId: 'e2e-poison', winAmount: '7' });

      await publisher.publishAll([
        { type: 'bet.settled', body: '{"betId": "broken' },
        { type: 'bet.settled', body: wire(unknownCurrency) },
        { type: 'bet.settled', body: wire(negative) },
        { type: 'bet.settled', body: wire(fine) },
      ]);

      const parked = await takeDeadLetters(3);
      const reasons = parked
        .map((m) => String(m.properties.headers?.['x-dead-reason']))
        .toSorted((a, b) => a.localeCompare(b));
      expect(reasons).toEqual([
        'invalid_payload',
        'invalid_payload',
        'unsupported_currency',
      ]);
      for (const message of parked) {
        // No retries were wasted on them, and the original is intact.
        expect(message.properties.headers?.['x-dead-attempts']).toBe(1);
        expect(message.fields.routingKey).toBe('bet.settled');
        expect(message.properties.headers?.['x-dead-error']).toEqual(
          expect.any(String),
        );
      }
      // The poison did not block the healthy message behind it.
      await eventually(async () =>
        expect((await standingOf('e2e-poison')).points).toBe(7),
      );
    });

    it('parks a message of an unknown type', async () => {
      // Bypasses the bindings, the way a misconfigured binding would.
      channel.publish(
        TOPOLOGY.requeueExchange,
        'bet.voided',
        Buffer.from(JSON.stringify(wire(betEvent()))),
      );
      await channel.waitForConfirms();

      const [parked] = await takeDeadLetters(1);
      expect(parked?.properties.headers?.['x-dead-reason']).toBe(
        'unknown_event_type',
      );
    });

    it('retries a transient failure until it succeeds', async () => {
      const bet = betEvent({ playerId: 'e2e-flaky', winAmount: '77' });
      const apply = failScoringFor(bet.betId, 2);

      await publish(['bet.settled', bet]);

      await eventually(async () =>
        expect((await standingOf('e2e-flaky')).points).toBe(77),
      );
      const attempts = apply.mock.calls.filter(
        ([, event]) => event.betId === bet.betId,
      );
      expect(attempts).toHaveLength(3); // two failures + the success
      expect(await queueDepth(TOPOLOGY.deadQueue)).toBe(0);
    });

    it('parks a message in the DLQ after the last attempt fails', async () => {
      const bet = betEvent({ playerId: 'e2e-doomed', winAmount: '77' });
      const apply = failScoringFor(bet.betId);

      await publish(['bet.settled', bet]);

      const [parked] = await takeDeadLetters(1);
      expect(parked?.properties.headers).toMatchObject({
        'x-dead-reason': 'max_attempts_exceeded',
        'x-dead-attempts': config.rabbitmq.maxAttempts,
        'x-dead-error': 'database is on fire',
      });
      expect(JSON.parse(parked?.content.toString() ?? '')).toEqual(wire(bet));
      expect(
        apply.mock.calls.filter(([, event]) => event.betId === bet.betId),
      ).toHaveLength(config.rabbitmq.maxAttempts);
      expect((await standingOf('e2e-doomed')).points).toBe(0);
      expect(await queueDepth(TOPOLOGY.queue)).toBe(0);
      expect(await queueDepth(TOPOLOGY.retryQueue)).toBe(0);
    });

    it('re-processes parked messages once the cause is fixed', async () => {
      const bet = betEvent({ playerId: 'e2e-redrive', winAmount: '31' });
      const outage = failScoringFor(bet.betId);
      await publish(['bet.settled', bet]);
      await eventually(async () =>
        expect(await queueDepth(TOPOLOGY.deadQueue)).toBe(1),
      );

      outage.mockRestore(); // the "fix"
      await expect(redriveDeadLetters(channel)).resolves.toBe(1);

      await eventually(async () =>
        expect((await standingOf('e2e-redrive')).points).toBe(31),
      );
      expect(await queueDepth(TOPOLOGY.deadQueue)).toBe(0);
    });
  });

  describe('HTTP API', () => {
    it('returns the top without a standing when no player is given', async () => {
      const { body } = await request(app.getHttpServer())
        .get('/leaderboard')
        .expect(200);

      expect(body.me).toBeNull();
      expect(Array.isArray(body.top)).toBe(true);
    });

    it('reports an unknown player as unranked', async () => {
      expect(await standingOf('e2e-nobody')).toEqual({
        playerId: 'e2e-nobody',
        points: 0,
        position: null,
      });
    });

    it('rejects a malformed X-Player-Id', async () => {
      await request(app.getHttpServer())
        .get('/leaderboard')
        .set('X-Player-Id', 'not a valid id')
        .expect(400);
      await request(app.getHttpServer())
        .get('/leaderboard')
        .set('X-Player-Id', 'x'.repeat(129))
        .expect(400);
    });

    it('answers the liveness and readiness probes', async () => {
      await request(app.getHttpServer())
        .get('/health')
        .expect(200, { status: 'ok' });
      await request(app.getHttpServer())
        .get('/ready')
        .expect(200, { status: 'ok' });
    });
  });
});
