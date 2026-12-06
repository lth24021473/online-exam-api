import { Module, forwardRef } from '@nestjs/common';
import { AuthSecurityModule } from '../auth/auth-security.module';
import { ClassroomsModule } from '../classrooms/classrooms.module';
import { PrismaModule } from '../database/prisma.module';
import { ExamCacheService } from './exam-cache.service';
import { ExamImportExportService } from './exam-import-export.service';
import { ExamsController } from './exams.controller';
import { ExamsService } from './exams.service';
import { ExamLeaderboardService } from './materialized-views/exam-leaderboard.service';

@Module({
  imports: [
    PrismaModule,
    AuthSecurityModule,
    forwardRef(() => ClassroomsModule),
  ],
  controllers: [ExamsController],
  providers: [
    ExamsService,
    ExamCacheService,
    ExamLeaderboardService,
    ExamImportExportService,
  ],
  exports: [
    ExamsService,
    ExamCacheService,
    ExamLeaderboardService,
    ExamImportExportService,
  ],
})
export class ExamsModule {}
