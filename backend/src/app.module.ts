import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule, ThrottlerGuard, seconds } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './database/prisma.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { ClassroomsModule } from './classrooms/classrooms.module';
import { ExamsModule } from './exams/exams.module';
import { QuestionsModule } from './exams/questions/questions.module';
import { AttemptsModule } from './attempts/attempts.module';
import { HealthModule } from './health/health.module';
import { ProctoringModule } from './proctoring/proctoring.module';
import { StorageModule } from './storage/storage.module';
import { validate } from './config/env.validation';
import { QueueModule } from './queue/queue.module';
import { RedisModule } from './redis/redis.module';
import { RedisService } from './redis/redis.service';
import { RedisThrottlerStorage } from './common/throttler/redis-throttler.storage';
import { getUserTracker } from './common/throttler/user-tracker';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate,
    }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRootAsync({
      imports: [RedisModule, ConfigModule],
      inject: [RedisService, ConfigService],
      useFactory: (redis: RedisService, configService: ConfigService) => ({
        throttlers: [
          {
            // General gate: 120 requests / minute per authenticated user (fallback to IP).
            name: 'default',
            ttl: seconds(60),
            limit: configService.get<number>('THROTTLE_DEFAULT_LIMIT') ?? 120,
            getTracker: getUserTracker,
          },
        ],
        // Shared Redis counters keep every API replica on the same quota.
        storage: new RedisThrottlerStorage(redis),
      }),
    }),
    PrismaModule,
    RedisModule,
    QueueModule,
    AuthModule,
    UsersModule,
    ClassroomsModule,
    ExamsModule,
    QuestionsModule,
    AttemptsModule,
    ProctoringModule,
    HealthModule,
    StorageModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
