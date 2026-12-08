import { defineConfig } from 'vitest/config';

/**
 * Three levels, each a Vitest project:
 *  - unit:        pure logic, no I/O, milliseconds;
 *  - integration: the scoring and leaderboard code against a real PostgreSQL;
 *  - e2e:         the whole app against real PostgreSQL and RabbitMQ.
 * Integration and e2e start their dependencies with Testcontainers (Docker).
 */
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.spec.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/integration/**/*.int-spec.ts'],
          globalSetup: ['test/support/postgres.global-setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'e2e',
          include: ['test/e2e/**/*.e2e-spec.ts'],
          globalSetup: [
            'test/support/postgres.global-setup.ts',
            'test/support/rabbitmq.global-setup.ts',
          ],
          testTimeout: 30_000,
          hookTimeout: 180_000,
        },
      },
    ],
  },
});
