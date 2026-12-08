# Турнир на ставках

Сервис считает очки игроков по событиям о ставках из RabbitMQ и отдаёт лидерборд по HTTP.

- `bet.settled` начисляет очки: 1 очко за каждый целый 1 USD выигрыша, валюты конвертируются по курсу из конфига.
- `bet.rollback` отменяет ставку и забирает начисленные за неё очки.
- `GET /leaderboard` возвращает топ-100 и позицию игрока из заголовка `X-Player-Id`.

Стек: NestJS 12, PostgreSQL 17, RabbitMQ 4, TypeScript, Vitest.

Почему сервис устроен именно так, какие вопросы возникли к постановке и как на них отвечено, описано в [DECISIONS.md](DECISIONS.md). Правила для AI-агентов, работающих с репозиторием, лежат в [AGENTS.md](AGENTS.md).

## Быстрый старт

Нужен только Docker.

```bash
docker compose up --build -d          # PostgreSQL, RabbitMQ и сервис
docker compose run --rm producer demo # продюсер: демо-сценарий с проверкой результата
curl -s localhost:3000/leaderboard -H 'X-Player-Id: bob'
```

Ответ:

```json
{
  "top": [
    { "position": 1, "playerId": "alice", "points": 125 },
    { "position": 2, "playerId": "carol", "points": 64 },
    { "position": 3, "playerId": "bob", "points": 54 }
  ],
  "me": { "playerId": "bob", "points": 54, "position": 3 }
}
```

Интерфейс RabbitMQ: http://localhost:15672 (guest / guest). Логи сервиса: `docker compose logs -f app`.

Если порты 3000, 5432, 5672 или 15672 заняты, их можно переопределить: `APP_PORT=3001 POSTGRES_PORT=5433 docker compose up --build -d`.

### Что делает демо-сценарий

Продюсер публикует 15 сообщений, которые проходят по всем крайним случаям, и затем сам сверяет очки каждого игрока с ожидаемыми через API.

| Игрок | Что отправлено | Итог |
| --- | --- | --- |
| alice | выигрыш 100.00 USD, то же сообщение повторно, затем 19.99 GBP | 100 + 25 = 125 (дубль проигнорирован, 19.99 × 1.27 = 25.3873 → 25) |
| carol | выигрыш 10000 JPY | 10000 × 0.0064 = 64 |
| bob | выигрыш 50.00 EUR и 0.99 USD | 54 + 0 = 54 (меньше целого доллара очков не даёт) |
| dave | выигрыш 200.00 USD, затем rollback дважды | 0 (второй rollback проигнорирован) |
| erin | rollback пришёл раньше, чем bet.settled | 0 (опоздавший bet.settled проигнорирован) |
| frank | проигранная ставка, winAmount = 0 | 0 |
| — | битый JSON, отрицательный winAmount, неизвестная валюта XXX | 3 сообщения в DLQ с причиной в заголовках |

Сценарий можно запускать сколько угодно раз: идентификаторы ставок в нём постоянные, поэтому лидерборд не меняется. Это и есть проверка идемпотентности.

### Случайная нагрузка

```bash
docker compose run --rm producer random --bets 5000 --players 300 --duplicates 0.2 --rollbacks 0.1
```

Продюсер генерирует ставки, добавляет дубли и откаты, перемешивает все сообщения (часть откатов обгоняет свои ставки), публикует их и сверяет очки каждого игрока с расчётом. Можно в это время убить сервис (`docker compose kill -s SIGKILL app && docker compose up -d app`): проверка всё равно сойдётся.

## HTTP API

### `GET /leaderboard`

| Заголовок | Обязателен | Описание |
| --- | --- | --- |
| `X-Player-Id` | нет | Игрок, чью позицию нужно вернуть. 1–128 печатных ASCII-символов без пробелов. |

- `top`: до 100 игроков с очками больше нуля, по убыванию очков.
- `me`: очки и позиция игрока из заголовка, даже если он за пределами топ-100. `null`, если заголовок не передан. У игрока без очков `position: null` и `points: 0`.
- При равенстве очков выше тот, кто раньше набрал свою сумму.
- `400`, если `X-Player-Id` не проходит валидацию.

### Служебные

- `GET /health`: процесс жив (liveness), зависимости не трогает.
- `GET /ready`: PostgreSQL отвечает и консьюмер подключён к RabbitMQ (readiness), иначе `503` с указанием, что именно недоступно.

## Контракт событий

Сообщения публикуются в topic-exchange `bets.events`. Тип события задаётся routing key: `bet.settled` или `bet.rollback`. Тело одинаковое для обоих типов:

```json
{
  "betId": "b-1001",
  "playerId": "p-42",
  "currency": "EUR",
  "stake": "10.00",
  "winAmount": "25.50",
  "settledAt": "2026-01-15T12:00:00Z"
}
```

| Поле | Формат |
| --- | --- |
| `betId`, `playerId` | строка 1–128 печатных ASCII-символов без пробелов (число тоже принимается и читается как строка) |
| `currency` | код валюты, 2–10 латинских букв или цифр, регистр не важен; для `bet.settled` должен быть в конфиге курсов |
| `stake`, `winAmount` | неотрицательное десятичное число, до 18 знаков до точки и до 18 после. Рекомендуется строка; JSON-число тоже принимается и читается без потери точности |
| `settledAt` | ISO 8601 с часовым поясом (`Z` или `+03:00`) |

Лишние поля игнорируются. Сообщение, не прошедшее валидацию, не теряется и не блокирует очередь: оно попадает в DLQ с причиной.

## Конфигурация

Переменные окружения, пример в [.env.example](.env.example).

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `PORT` | `3000` | порт HTTP |
| `LOG_FORMAT` | `pretty` | `pretty` или `json` |
| `DATABASE_URL` | обязательна | строка подключения к PostgreSQL |
| `DB_POOL_SIZE` | `20` | размер пула соединений |
| `DB_MIGRATE_ON_START` | `true` | применять миграции при старте |
| `RABBITMQ_URL` | обязательна | строка подключения к RabbitMQ |
| `RABBITMQ_PREFETCH` | `10` | сколько сообщений обрабатывается одновременно |
| `RABBITMQ_RETRY_DELAY_MS` | `5000` | пауза перед повторной попыткой |
| `RABBITMQ_MAX_ATTEMPTS` | `5` | число попыток, после которого сообщение уходит в DLQ |
| `TOURNAMENT_STARTS_AT`, `TOURNAMENT_ENDS_AT` | пусто | окно турнира `[начало, конец)` по `settledAt`; пусто значит без ограничения |
| `FX_RATES_PATH` | `config/fx-rates.json` | файл с курсами к USD |

Курсы лежат в [config/fx-rates.json](config/fx-rates.json): сколько USD стоит одна единица валюты, значения заданы строками. Неверная конфигурация останавливает сервис при старте, а не на первой ставке.

## Как это устроено

```
                  bets.events (topic)
продюсер ──────────────┬──────────────────┐
              bet.settled / bet.rollback  │
                       ▼                  │
            ┌─ [tournament.bet-events] ◄──┼──── requeue (fanout) ◄─┐
            │          │ nack             │                        │ TTL истёк
            │          ▼                  │                        │
            │   retry (fanout) ──► [tournament.bet-events.retry] ──┘
            │
            ▼
   BetEventsConsumer ── попытки исчерпаны или ошибка неисправима ──► dead (fanout) ──► [tournament.bet-events.dlq]
            │
            ▼
     ScoringService ──► ScoringRepository ──► PostgreSQL: bets + player_scores (одна транзакция)
                                                    ▲
     GET /leaderboard ──► LeaderboardService ───────┘
```

- `bets`: одна строка на `betId` навсегда. Это и журнал начислений (сумма, применённый курс, очки), и ключ идемпотентности.
- `player_scores`: сумма очков игрока, из неё строится лидерборд. Меняется только в одной транзакции со строкой в `bets`.
- Сообщение подтверждается (ack) только после коммита транзакции. Повторная доставка безопасна: повтор превращается в no-op.

```
src/
  config/        загрузка и валидация конфигурации, курсы валют
  common/        точная арифметика, чтение JSON без float, классы ошибок
  database/      пул, транзакции, миграции
  scoring/       разбор события, правило начисления, идемпотентные settle и rollback
  messaging/     топология RabbitMQ, консьюмер, повторы, DLQ, возврат из DLQ
  leaderboard/   эндпоинт лидерборда
  health/        /health и /ready
  producer/      продюсер для проверки (демо и случайная нагрузка)
  tools/         возврат сообщений из DLQ
test/
  integration/   логика начисления и лидерборд на настоящем PostgreSQL
  e2e/           весь сервис на настоящих PostgreSQL и RabbitMQ
```

## Тесты

```bash
npm ci
npm test            # unit: чистая логика, без Docker
npm run test:int    # интеграционные: настоящий PostgreSQL
npm run test:e2e    # e2e: настоящие PostgreSQL и RabbitMQ, события идут через брокер
npm run test:all    # всё вместе
```

Интеграционные и e2e-тесты сами поднимают PostgreSQL и RabbitMQ через Testcontainers, нужен только запущенный Docker. Чтобы использовать уже работающие серверы, задайте `TEST_POSTGRES_URL` и `TEST_RABBITMQ_URL`.

Что проверяется:

- unit: правило начисления и точность арифметики, разбор и валидация событий, чтение чисел из JSON без потерь, конфигурация, подсчёт попыток;
- интеграционные: все сочетания settled и rollback (дубли, двойной rollback, rollback раньше settled, settled после rollback), гонки (50 копий одного события параллельно, settled и rollback одной ставки одновременно, 200 ставок одного игрока разом), перемешанный поток с дублями, проигранный дважды, порядок и позиции в лидерборде при равенстве очков, миграции;
- e2e: путь от публикации в RabbitMQ до ответа API, повторы при временной ошибке, уход в DLQ после исчерпания попыток, неисправимые сообщения в DLQ с причиной, возврат из DLQ, пробы готовности.

После каждого интеграционного теста проверяется инвариант: очки в `player_scores` равны сумме очков неотменённых ставок в `bets`.

## Эксплуатация

**Посмотреть DLQ.** В интерфейсе RabbitMQ откройте очередь `tournament.bet-events.dlq` и нажмите Get messages. У каждого сообщения есть заголовки `x-dead-reason` (`invalid_payload`, `unsupported_currency`, `unknown_event_type`, `amount_out_of_range`, `max_attempts_exceeded`), `x-dead-error`, `x-dead-attempts`, `x-dead-at`.

**Вернуть сообщения из DLQ в обработку** после исправления причины (например, добавили курс валюты):

```bash
docker compose exec app npm run dlq:redrive
```

Операция безопасна: обработка идемпотентна, повторно очки не начислятся.

**Сверить лидерборд с журналом ставок.** Запрос должен вернуть ноль строк:

```sql
SELECT player_id, projection.points AS leaderboard_points, ledger.points AS ledger_points
  FROM player_scores AS projection
  FULL JOIN (
    SELECT player_id, sum(points) AS points
      FROM bets
     WHERE status = 'settled'
     GROUP BY player_id
  ) AS ledger USING (player_id)
 WHERE coalesce(projection.points, 0) <> coalesce(ledger.points, 0);
```

```bash
docker compose exec postgres psql -U tournament -d tournament
```

**Миграции.** По умолчанию применяются при старте под advisory lock. Для выката в несколько экземпляров: `DB_MIGRATE_ON_START=false` и отдельный шаг `npm run migrate`.

## Локальная разработка

```bash
docker compose up -d postgres rabbitmq
cp .env.example .env
npm ci
npm run build
node --env-file=.env dist/main.js           # сервис
node --env-file=.env dist/producer/main.js demo   # продюсер
```

Проверки перед коммитом: `npm run format:check && npm run lint && npm run typecheck && npm run test:all`.
