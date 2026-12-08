import { Decimal } from '../common/decimal.js';
import { AmountOutOfRangeError } from '../common/errors.js';

export interface PointsCalculation {
  rateToUsd: string;
  /** Exact product of the win amount and the rate, no rounding. */
  winAmountUsd: string;
  /** Whole points, as an integer string. */
  points: string;
}

/**
 * The scoring rule: 1 point for every whole 1 USD won on the bet.
 *
 *   winAmountUsd = winAmount * rateToUsd   (exact decimal arithmetic)
 *   points       = floor(winAmountUsd)
 *
 * Fractions of a dollar are dropped per bet and never carried over, so the
 * points of a bet depend on that bet alone and a rollback takes back exactly
 * what the bet gave. A lost bet (winAmount = 0) is worth 0 points.
 */
export function calculatePoints(
  winAmount: string,
  rateToUsd: string,
): PointsCalculation {
  const winAmountUsd = new Decimal(winAmount).times(rateToUsd);
  const points = winAmountUsd.round(0, Decimal.roundDown);

  if (points.gt(String(Number.MAX_SAFE_INTEGER))) {
    throw new AmountOutOfRangeError(
      `Win of ${winAmountUsd.toFixed()} USD does not fit the points range`,
    );
  }

  return {
    rateToUsd,
    winAmountUsd: winAmountUsd.toFixed(),
    points: points.toFixed(0),
  };
}
