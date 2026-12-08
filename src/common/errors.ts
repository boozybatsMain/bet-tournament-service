/**
 * An error that will not go away by retrying the same message
 * (malformed payload, unknown currency, unknown event type).
 *
 * The consumer parks such messages in the dead-letter queue right away
 * instead of burning retry attempts on them. Anything that is NOT a
 * NonRetriableError is treated as transient and retried.
 */
export class NonRetriableError extends Error {
  constructor(
    /** Stable machine-readable code, e.g. `invalid_payload`. */
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class InvalidMessageError extends NonRetriableError {
  constructor(message: string) {
    super('invalid_payload', message);
  }
}

export class UnknownEventTypeError extends NonRetriableError {
  constructor(routingKey: string) {
    super('unknown_event_type', `Unknown event type "${routingKey}"`);
  }
}

export class UnsupportedCurrencyError extends NonRetriableError {
  constructor(currency: string) {
    super(
      'unsupported_currency',
      `No USD rate configured for currency "${currency}"`,
    );
  }
}

export class AmountOutOfRangeError extends NonRetriableError {
  constructor(message: string) {
    super('amount_out_of_range', message);
  }
}
