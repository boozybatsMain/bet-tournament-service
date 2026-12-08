import { RabbitMQContainer } from '@testcontainers/rabbitmq';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    rabbitmqUrl: string;
  }
}

/** Set TEST_RABBITMQ_URL to use an existing broker instead of Docker. */
export default async function setup(project: TestProject) {
  const external = process.env.TEST_RABBITMQ_URL;
  if (external) {
    project.provide('rabbitmqUrl', external);
    return;
  }

  const container = await new RabbitMQContainer(
    'rabbitmq:4.4-management-alpine',
  ).start();
  project.provide('rabbitmqUrl', container.getAmqpUrl());
  return async () => {
    await container.stop();
  };
}
