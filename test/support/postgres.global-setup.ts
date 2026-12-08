import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    postgresUrl: string;
  }
}

/**
 * One PostgreSQL server for the whole run; every test file then creates its
 * own database in it (see createTestDatabase), so files can run in parallel.
 * Set TEST_POSTGRES_URL to use an existing server instead of Docker.
 */
export default async function setup(project: TestProject) {
  const external = process.env.TEST_POSTGRES_URL;
  if (external) {
    project.provide('postgresUrl', external);
    return;
  }

  const container = await new PostgreSqlContainer('postgres:17-alpine').start();
  project.provide('postgresUrl', container.getConnectionUri());
  return async () => {
    await container.stop();
  };
}
