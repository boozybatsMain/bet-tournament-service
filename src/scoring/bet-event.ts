import { z } from 'zod';
import { InvalidMessageError } from '../common/errors.js';
import { parseJsonLossless } from '../common/lossless-json.js';

export const BET_SETTLED = 'bet.settled';
export const BET_ROLLBACK = 'bet.rollback';

export type BetEventType = typeof BET_SETTLED | typeof BET_ROLLBACK;

export function isBetEventType(value: string): value is BetEventType {
  return value === BET_SETTLED || value === BET_ROLLBACK;
}

/**
 * A validated bet event. Both `bet.settled` and `bet.rollback` carry it.
 * Amounts stay decimal strings from the wire to the database.
 */
export interface BetEvent {
  betId: string;
  playerId: string;
  /** Upper-cased currency code. */
  currency: string;
  stake: string;
  winAmount: string;
  settledAt: Date;
}

/** Opaque identifier (betId, playerId): 1..128 visible ASCII characters, no whitespace. */
export const IDENTIFIER_PATTERN = /^[\x21-\x7E]{1,128}$/;
const identifier = z.string().regex(IDENTIFIER_PATTERN);

/**
 * Non-negative decimal, at most 18 integer and 18 fraction digits (fits
 * numeric(36, 18)). No sign, no exponent: "1e3" is rejected, not guessed at.
 */
const amount = z.string().regex(/^\d{1,18}(\.\d{1,18})?$/);

const betEventSchema = z.object({
  betId: identifier,
  playerId: identifier,
  currency: z
    .string()
    .regex(/^[A-Za-z0-9]{2,10}$/)
    .transform((code) => code.toUpperCase()),
  stake: amount,
  winAmount: amount,
  // ISO 8601 with an explicit offset: a local time without a zone is ambiguous.
  settledAt: z.iso
    .datetime({ offset: true })
    .transform((instant) => new Date(instant)),
});

/**
 * Parses and validates a raw message body.
 *
 * JSON numbers are read from their source text (see parseJsonLossless), so
 * `"winAmount": 10.10` and `"winAmount": "10.10"` are equivalent and neither
 * touches a float. Unknown fields are ignored for forward compatibility.
 *
 * @throws InvalidMessageError when the body is not a valid bet event.
 */
export function parseBetEvent(content: Buffer | string): BetEvent {
  let raw: unknown;
  try {
    raw = parseJsonLossless(content.toString('utf8'));
  } catch {
    throw new InvalidMessageError('Message body is not valid JSON');
  }

  const parsed = betEventSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    throw new InvalidMessageError(`Invalid bet event: ${problems}`);
  }
  return parsed.data;
}
