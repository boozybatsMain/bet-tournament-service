import { UnsupportedCurrencyError } from '../common/errors.js';
import type { AppConfig } from '../config/app-config.js';
import type { BetEvent } from './bet-event.js';
import type { ScoringRepository } from './scoring.repository.js';
import { ScoringService } from './scoring.service.js';

const event = (overrides: Partial<BetEvent> = {}): BetEvent => ({
  betId: 'bet-1',
  playerId: 'player-1',
  currency: 'EUR',
  stake: '10.00',
  winAmount: '50.00',
  settledAt: new Date('2026-01-15T12:00:00Z'),
  ...overrides,
});

function setup(
  tournament: AppConfig['tournament'] = { startsAt: null, endsAt: null },
) {
  const repository = {
    settle: vi.fn().mockResolvedValue({ outcome: 'credited', points: '54' }),
    rollback: vi.fn().mockResolvedValue({ outcome: 'duplicate' }),
  };
  const config = {
    tournament,
    fxRates: new Map([
      ['USD', '1'],
      ['EUR', '1.08'],
    ]),
  } as unknown as AppConfig;
  const service = new ScoringService(
    config,
    repository as unknown as ScoringRepository,
  );
  return { service, repository };
}

describe('ScoringService', () => {
  it('credits a settled bet with the configured rate', async () => {
    const { service, repository } = setup();
    const bet = event();

    await expect(service.apply('bet.settled', bet)).resolves.toEqual({
      outcome: 'credited',
      points: '54',
    });
    expect(repository.settle).toHaveBeenCalledWith(bet, {
      rateToUsd: '1.08',
      winAmountUsd: '54',
      points: '54',
    });
  });

  it('refuses a settled bet in a currency without a rate', async () => {
    const { service, repository } = setup();

    await expect(
      service.apply('bet.settled', event({ currency: 'XXX' })),
    ).rejects.toThrow(UnsupportedCurrencyError);
    expect(repository.settle).not.toHaveBeenCalled();
  });

  it('rolls back without needing a rate for the currency', async () => {
    const { service, repository } = setup();
    const bet = event({ currency: 'XXX' });

    await service.apply('bet.rollback', bet);

    expect(repository.rollback).toHaveBeenCalledWith(bet);
  });

  describe('tournament window [startsAt, endsAt)', () => {
    const window = {
      startsAt: new Date('2026-01-01T00:00:00Z'),
      endsAt: new Date('2026-02-01T00:00:00Z'),
    };

    it.each([
      ['just before the start', '2025-12-31T23:59:59.999Z', false],
      ['exactly at the start', '2026-01-01T00:00:00.000Z', true],
      ['in the middle', '2026-01-15T12:00:00.000Z', true],
      ['just before the end', '2026-01-31T23:59:59.999Z', true],
      ['exactly at the end', '2026-02-01T00:00:00.000Z', false],
    ])('a bet settled %s counts: %s', async (_name, settledAt, counts) => {
      const { service, repository } = setup(window);

      const result = await service.apply(
        'bet.settled',
        event({ settledAt: new Date(settledAt) }),
      );

      expect(result.outcome === 'outside_tournament').toBe(!counts);
      expect(repository.settle).toHaveBeenCalledTimes(counts ? 1 : 0);
    });

    it('skips the rollback of a bet settled outside the window', async () => {
      const { service, repository } = setup(window);

      await expect(
        service.apply(
          'bet.rollback',
          event({ settledAt: new Date('2026-03-01T00:00:00Z') }),
        ),
      ).resolves.toEqual({ outcome: 'outside_tournament' });
      expect(repository.rollback).not.toHaveBeenCalled();
    });

    it('supports an open-ended window', async () => {
      const { service, repository } = setup({
        startsAt: window.startsAt,
        endsAt: null,
      });

      await service.apply(
        'bet.settled',
        event({ settledAt: new Date('2030-01-01T00:00:00Z') }),
      );

      expect(repository.settle).toHaveBeenCalledTimes(1);
    });
  });
});
