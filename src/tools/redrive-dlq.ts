import { connect } from 'amqplib';
import { redriveDeadLetters } from '../messaging/redrive.js';

/**
 * Re-processes everything parked in the dead-letter queue:
 *   RABBITMQ_URL=... npm run dlq:redrive
 */
const url = process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672';
const connection = await connect(url);
try {
  const channel = await connection.createConfirmChannel();
  const moved = await redriveDeadLetters(channel);
  await channel.close();
  console.log(`Moved ${moved} message(s) from the DLQ back to the main queue.`);
} finally {
  await connection.close();
}
