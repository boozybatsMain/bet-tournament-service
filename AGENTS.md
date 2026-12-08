# AGENTS.md

Instructions for AI coding agents (and a quick orientation for humans) working in this repository.

## What this is

A NestJS service that turns bet events from RabbitMQ into a tournament leaderboard stored in PostgreSQL.
`bet.settled` credits points (1 point per whole USD won), `bet.rollback` takes them back, `GET /leaderboard` returns the top 100 and the caller's position.

It handles money-like data under at-least-once delivery. Correctness under duplicates, reordering and crashes matters more than anything else here. Read [DECISIONS.md](DECISIONS.md) before changing behaviour: every non-obvious choice is explained there.

## Your knowledge of this stack is probably stale

The versions in `package.json` are newer than most training data. Check the installed version's documentation before relying on memory.

- **NestJS 12**: ESM only, Vitest instead of Jest, oxlint instead of ESLint. Docs index: https://docs.nestjs.com/llms.txt (one markdown page per chapter). Official agent skills: `npx @nestjs/skills add --agent all` (installs into `.agents/`, which is git-ignored).
- **amqplib 2**: has built-in connection recovery (`connect(url, { recovery })`). Do not add `amqp-connection-manager`. Docs: `node_modules/amqplib/README.md`.
- **Zod 4**, **Vitest 4**, **TypeScript 6**: read the package's own docs or types when an API does not behave as you expect.

Consequences of ESM that bite first:

- relative imports end in `.js` (`import { x } from './x.js'`);
- no `__dirname`, use `import.meta.dirname`;
- never `import type` a class that is injected through a constructor: dependency injection needs it at run time;
- mocks are `vi.fn()`, not `jest.fn()`.

## Commands

```bash
npm ci
npm run build          # nest build -> dist/
npm run typecheck
npm run lint           # oxlint, type-aware
npm run format         # prettier --write
npm test               # unit tests, no Docker needed
npm run test:int       # integration tests, real PostgreSQL (Testcontainers)
npm run test:e2e       # e2e tests, real PostgreSQL + RabbitMQ (Testcontainers)
npm run test:all

docker compose up --build -d            # the whole stack
docker compose run --rm producer demo   # publish the demo scenario and verify the result
```

One test file: `npx vitest run --project integration test/integration/scoring.int-spec.ts`. One test: add `-t "name"`.

## Map

| Path | Responsibility |
| --- | --- |
| `src/common/` | `Decimal` (strict big.js), `parseJsonLossless`, error classes |
| `src/config/` | env validation (`loadConfig`), FX rates file |
| `src/database/` | pg pool, `Database.transaction()`, forward-only migrations |
| `src/scoring/bet-event.ts` | event schema and validation |
| `src/scoring/points.ts` | the scoring rule, a pure function |
| `src/scoring/scoring.repository.ts` | the only writer of `bets` and `player_scores` |
| `src/scoring/scoring.service.ts` | tournament window, rate lookup, dispatch |
| `src/messaging/topology.ts` | exchanges, queues, bindings |
| `src/messaging/bet-events.consumer.ts` | consume, ack, retry, dead-letter |
| `src/leaderboard/` | `GET /leaderboard` and its two queries |
| `src/producer/` | CLI producer used for manual checks |
| `test/integration/` | scoring and leaderboard against PostgreSQL |
| `test/e2e/` | the whole app through the broker and HTTP |

## Invariants

Breaking any of these is a bug, even if every test still passes. If a task seems to require breaking one, stop and ask.

1. **Money never becomes a JS `number`.** Amounts and rates are decimal strings from the wire to the database. Arithmetic goes through `Decimal` from `src/common/decimal.ts` (it throws on a `number`) or happens in SQL `numeric`. Incoming JSON is parsed with `parseJsonLossless`, never plain `JSON.parse`. No `parseFloat`, `Number(amount)`, `+amount`, `toFixed` on amounts.
2. **One row per `betId` in `bets`, forever.** That row is the idempotency key. Rows are never deleted or re-keyed.
3. **`player_scores.points` = sum of `bets.points` over the player's `settled` bets.** Both tables change only inside `ScoringRepository`, always in the same transaction. Nothing else writes to them.
4. **Processing is idempotent and order-independent.** Any event may arrive any number of times, concurrently, and before or after the other event of the same bet. A bet counts iff it has a `bet.settled` and no `bet.rollback`. The state table is in DECISIONS.md, section 3.
5. **A rollback is final.** A `bet.settled` after a rollback is ignored. Do not "fix" this without a version field in the event contract (DECISIONS.md, 1.8).
6. **New-or-repeat is decided by the database in one statement** (`INSERT ... ON CONFLICT`), never by a `SELECT` followed by a write.
7. **A rollback returns the points stored on the bet row**, to the player stored on that row. It never recomputes them from the payload or the current FX rate.
8. **Ack only after the transaction commits.** A failed message is acked only after the broker has confirmed its copy in the DLQ. Never `nack` with `requeue = true` (hot loop), never auto-ack.
9. **Error classes drive retries.** Throw a `NonRetriableError` subclass only when retrying the same message can never help; everything else is retried and then dead-lettered. Do not swallow errors in the consumer path.
10. **Nothing but the database is awaited inside a transaction.** No network calls, no publishing.
11. **One ranking order**: `points DESC, points_updated_at, player_id`. The top list, the position query and the index must all use exactly this order, and ties are compared inside PostgreSQL (timestamps lose microseconds in a JS `Date`).
12. **Migrations are forward-only.** Never edit an applied migration; add a new file and register it in `src/database/migrations/index.ts`.

## Things that look harmless and are not

- **Queue arguments are immutable.** Changing `arguments` of an existing queue in `topology.ts` (TTL, dead-letter settings, type) makes `assertQueue` fail with `PRECONDITION_FAILED` on every broker that already has the queue. Changing topology needs a migration plan: ask first.
- **The routing key is the event type.** Retried messages come back through fanout exchanges precisely so the key survives. Do not route retries through the default exchange or set `x-dead-letter-routing-key`.
- **`prefetch` > 1 means concurrent handlers.** Never add logic that assumes messages are handled in publish order.
- **`pg` returns `bigint` and `numeric` as strings.** Keep them as strings; convert points with the `Number.isSafeInteger` guard only at the API edge.

## Testing rules

- A change in behaviour comes with a test that fails without it. For a bug fix, write the failing test first.
- Scoring and leaderboard logic is tested against a real PostgreSQL (`test/integration`). Do not mock the database for it: uniqueness and row locks are the mechanism under test.
- Anything about ack, retry or the DLQ is tested through a real broker (`test/e2e`).
- A new write path needs a concurrency test (see the `concurrency` block in `scoring.int-spec.ts`) and must keep the reconciliation check in `afterEach` green.
- Never weaken, skip or delete a test to get a green run. If a test is wrong, say so and explain why.
- Inject time and delays instead of sleeping in tests; poll with `eventually()` from `test/support/test-env.ts`.

## Conventions

- TypeScript strict; no `any` in `src/` unless a library type forces it.
- Comments explain why, not what. Keep the existing comments on SQL statements accurate when you change the SQL.
- Logs are structured: `logger.log('message', { betId, ... })`. Never interpolate payloads or secrets into the message string.
- Configuration is read once in `src/config/app-config.ts` and injected as `APP_CONFIG`. No `process.env` elsewhere in `src/` (the CLI entry points and `LOG_FORMAT` in `main.ts` are the only exceptions).
- Keep dependencies few. Adding one needs a reason that goes into DECISIONS.md.

## Ask before you

- change the event contract, the scoring rule, the tie-breaker or the API response shape;
- change RabbitMQ topology names or queue arguments;
- add a dependency or a new infrastructure component;
- touch an applied migration.

## Done means

1. `npm run format:check && npm run lint && npm run typecheck && npm run test:all` pass, and you say so with the actual result (or say plainly what you could not run).
2. README.md is updated if commands, configuration, the API or the event contract changed.
3. DECISIONS.md is updated if a decision changed or a new one was made, with the reason.
4. No secrets, no `.env`, no generated files in the diff.
