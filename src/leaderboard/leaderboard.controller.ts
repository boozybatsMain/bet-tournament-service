import { BadRequestException, Controller, Get, Headers } from '@nestjs/common';
import { IDENTIFIER_PATTERN } from '../scoring/bet-event.js';
import { type Leaderboard, LeaderboardService } from './leaderboard.service.js';

@Controller('leaderboard')
export class LeaderboardController {
  constructor(private readonly leaderboard: LeaderboardService) {}

  /**
   * Top 100 players and, when the X-Player-Id header is present, the standing
   * of that player (even if they are outside the top 100).
   */
  @Get()
  getLeaderboard(
    @Headers('x-player-id') playerId?: string,
  ): Promise<Leaderboard> {
    if (playerId !== undefined && !IDENTIFIER_PATTERN.test(playerId)) {
      throw new BadRequestException(
        'X-Player-Id must be 1-128 visible ASCII characters without spaces',
      );
    }
    return this.leaderboard.getLeaderboard(playerId);
  }
}
