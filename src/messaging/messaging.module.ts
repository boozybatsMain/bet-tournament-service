import { Module } from '@nestjs/common';
import { ScoringModule } from '../scoring/scoring.module.js';
import { BetEventsConsumer } from './bet-events.consumer.js';

@Module({
  imports: [ScoringModule],
  providers: [BetEventsConsumer],
  exports: [BetEventsConsumer],
})
export class MessagingModule {}
