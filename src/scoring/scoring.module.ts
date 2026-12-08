import { Module } from '@nestjs/common';
import { ScoringRepository } from './scoring.repository.js';
import { ScoringService } from './scoring.service.js';

@Module({
  providers: [ScoringRepository, ScoringService],
  exports: [ScoringService],
})
export class ScoringModule {}
