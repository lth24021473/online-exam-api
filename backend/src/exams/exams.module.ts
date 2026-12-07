import { Module, forwardRef } from '@nestjs/common';
import { AuthSecurityModule } from '../auth/auth-security.module';
import { ClassroomsModule } from '../classrooms/classrooms.module';
import { PrismaModule } from '../database/prisma.module';
import { QueueModule } from '../queue/queue.module';
import { ExamCacheService } from './exam-cache.service';
import { ExamImportExportService } from './exam-import-export.service';
import { ExamsController } from './exams.controller';
import { ExamsService } from './exams.service';
import { ExamLeaderboardService } from './materialized-views/exam-leaderboard.service';
import { ExamStatsWorker } from './materialized-views/exam-stats.worker';

@Module({
  imports: [
    PrismaModule,
    AuthSecurityModule,
    QueueModule,
    forwardRef(() => ClassroomsModule),
  ],
  controllers: [ExamsController],
  providers: [
    ExamsService,
    ExamCacheService,
    ExamLeaderboardService,
    ExamStatsWorker,
  ],
  exports: [ExamsService, ExamCacheService, ExamLeaderboardService],
})
export class ExamsModule {}
