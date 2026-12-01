import { Module } from '@nestjs/common';
import { PrismaModule } from '../database/prisma.module';
import { AuthSecurityModule } from '../auth/auth-security.module';
import { ExamsController } from './exams.controller';
import { ExamsService } from './exams.service';
import { ExamsRepository } from './exams.repository';
import { ExamCacheService } from './exam-cache.service';
import { ExamLeaderboardService } from './materialized-views/exam-leaderboard.service';

@Module({
  imports: [PrismaModule, AuthSecurityModule],
  controllers: [ExamsController],
  providers: [ExamsService, ExamsRepository, ExamCacheService, ExamLeaderboardService],
  exports: [ExamsService, ExamsRepository, ExamCacheService, ExamLeaderboardService],
})
export class ExamsModule {}
