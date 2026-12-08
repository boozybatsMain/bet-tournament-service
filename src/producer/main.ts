import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseFxRates } from '../config/fx-rates.js';
import { EventPublisher } from './publisher.js';
import { type Scenario, demoScenario, randomScenario } from './scenarios.js';

const USAGE = `Usage:
  producer demo   [--no-verify]
  producer random [--bets 2000] [--players 150] [--duplicates 0.2] [--rollbacks 0.1] [--no-verify]

Environment:
  RABBITMQ_URL   default amqp://guest:guest@localhost:5672
  API_URL        default http://localhost:3000 (used to verify the leaderboard)
  FX_RATES_PATH  default config/fx-rates.json`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    bets: { type: 'string', default: '2000' },
    players: { type: 'string', default: '150' },
    duplicates: { type: 'string', default: '0.2' },
    rollbacks: { type: 'string', default: '0.1' },
    'no-verify': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const mode = positionals[0] ?? 'demo';
if (values.help || (mode !== 'demo' && mode !== 'random')) {
  console.log(USAGE);
  process.exit(values.help ? 0 : 1);
}

const rabbitUrl =
  process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672';
const apiUrl = (process.env.API_URL ?? 'http://localhost:3000').replace(
  /\/$/,
  '',
);
const rates = parseFxRates(
  readFileSync(process.env.FX_RATES_PATH ?? 'config/fx-rates.json', 'utf8'),
);

const scenario: Scenario =
  mode === 'demo'
    ? demoScenario()
    : randomScenario(
        {
          bets: Number(values.bets),
          players: Number(values.players),
          duplicateRate: Number(values.duplicates),
          rollbackRate: Number(values.rollbacks),
        },
        rates,
      );

const publisher = await EventPublisher.connect(rabbitUrl);
try {
  await publisher.publishAll(scenario.events);
} finally {
  await publisher.close();
}
console.log(
  `Published ${scenario.events.length} messages (confirmed by the broker).`,
);
for (const note of scenario.notes) console.log(`  ${note}`);

if (mode === 'demo') {
  console.log('\nExpected leaderboard:');
  for (const [playerId, points] of scenario.expectedPoints) {
    if (points > 0) console.log(`  ${playerId.padEnd(8)} ${points}`);
  }
  console.log(
    `Expected in the dead-letter queue: ${scenario.expectedDeadLetters} messages per run.`,
  );
}

if (values['no-verify']) process.exit(0);

console.log(`\nVerifying against ${apiUrl}/leaderboard ...`);
const mismatches = await waitUntilConsistent(scenario.expectedPoints, 60_000);
if (mismatches.length === 0) {
  console.log(
    `OK: points of all ${scenario.expectedPoints.size} players match the expected values.`,
  );
} else {
  console.error(`FAILED: ${mismatches.length} player(s) differ after 60 s:`);
  for (const line of mismatches.slice(0, 20)) console.error(`  ${line}`);
  process.exitCode = 1;
}

/** Polls the API until every player has the expected points or time runs out. */
async function waitUntilConsistent(
  expected: Map<string, number>,
  timeoutMs: number,
): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const mismatches: string[] = [];
    try {
      for (const [playerId, points] of expected) {
        const actual = await fetchPoints(playerId);
        if (actual !== points) {
          mismatches.push(`${playerId}: expected ${points}, got ${actual}`);
        }
      }
    } catch (error) {
      // The service may be restarting (that is a scenario worth testing): keep polling.
      mismatches.push(
        `leaderboard is unavailable: ${(error as Error).message}`,
      );
    }
    if (mismatches.length === 0 || Date.now() > deadline) return mismatches;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function fetchPoints(playerId: string): Promise<number> {
  const response = await fetch(`${apiUrl}/leaderboard`, {
    headers: { 'X-Player-Id': playerId },
  });
  if (!response.ok) throw new Error(`GET /leaderboard -> ${response.status}`);
  const body = (await response.json()) as { me: { points: number } };
  return body.me.points;
}
