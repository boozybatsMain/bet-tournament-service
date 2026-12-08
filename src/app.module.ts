import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/app-config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { LeaderboardModule } from './leaderboard/leaderboard.module.js';
import { MessagingModule } from './messaging/messaging.module.js';

@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    MessagingModule,
    LeaderboardModule,
    HealthModule,
  ],
})
export class AppModule {}
