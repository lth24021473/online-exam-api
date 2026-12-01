import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ClassroomsModule } from '../classrooms/classrooms.module';
import { PrismaModule } from '../database/prisma.module';
import { ExamsModule } from '../exams/exams.module';
import { QueueModule } from '../queue/queue.module';
import { RedisModule } from '../redis/redis.module';
import { AttemptExpiryService } from './attempt-expiry.service';
import { AttemptExpiryWorker } from './attempt-expiry.worker';
import { AttemptAnswerBuffer } from './attempt-answer-buffer.service';
import { AnswerSaveWorker } from './answer-save.worker';
import { AttemptsController } from './attempts.controller';
import { AttemptsRepository } from './attempts.repository';
import { AttemptsService } from './attempts.service';

@Module({
  // AuthModule exports the guards and JWT dependencies through AuthSecurityModule.
  imports: [
    PrismaModule,
    AuthModule,
    ExamsModule,
    ClassroomsModule,
    QueueModule,
    RedisModule,
  ],
  controllers: [AttemptsController],
  providers: [
    AttemptsService,
    AttemptsRepository,
    AttemptExpiryService,
    AttemptExpiryWorker,
    AttemptAnswerBuffer,
    AnswerSaveWorker,
  ],
  exports: [
    AttemptsService,
    AttemptExpiryService,
    AttemptExpiryWorker,
    AttemptAnswerBuffer,
    AnswerSaveWorker,
  ],
})
export class AttemptsModule {}
