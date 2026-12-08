import { Inject, Injectable } from '@nestjs/common';
import { UnsupportedCurrencyError } from '../common/errors.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { BET_SETTLED, type BetEvent, type BetEventType } from './bet-event.js';
import { calculatePoints } from './points.js';
import {
  type RollbackResult,
  ScoringRepository,
  type SettleResult,
} from './scoring.repository.js';

/** The bet was settled outside the tournament window, so it does not take part. */
export interface OutsideTournament {
  outcome: 'outside_tournament';
}

export type ScoringOutcome = SettleResult | RollbackResult | OutsideTournament;

@Injectable()
export class ScoringService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly repository: ScoringRepository,
  ) {}

  apply(type: BetEventType, event: BetEvent): Promise<ScoringOutcome> {
    return type === BET_SETTLED
      ? this.applySettled(event)
      : this.applyRollback(event);
  }

  /**
   * Credits a settled bet. Safe to call any number of times, concurrently,
   * and before or after the bet's rollback.
   */
  async applySettled(
    event: BetEvent,
  ): Promise<SettleResult | OutsideTournament> {
    if (!this.isInsideTournament(event.settledAt)) {
      return { outcome: 'outside_tournament' };
    }

    const rateToUsd = this.config.fxRates.get(event.currency);
    if (rateToUsd === undefined) {
      throw new UnsupportedCurrencyError(event.currency);
    }

    return this.repository.settle(
      event,
      calculatePoints(event.winAmount, rateToUsd),
    );
  }

  /**
   * Cancels a bet. Needs no FX rate: it takes back the points stored when the
   * bet was credited, so a rate changed in between cannot skew the total.
   */
  async applyRollback(
    event: BetEvent,
  ): Promise<RollbackResult | OutsideTournament> {
    if (!this.isInsideTournament(event.settledAt)) {
      return { outcome: 'outside_tournament' };
    }
    return this.repository.rollback(event);
  }

  /** Half-open window [startsAt, endsAt), judged by when the bet was settled. */
  private isInsideTournament(settledAt: Date): boolean {
    const { startsAt, endsAt } = this.config.tournament;
    if (startsAt && settledAt < startsAt) return false;
    if (endsAt && settledAt >= endsAt) return false;
    return true;
  }
}
