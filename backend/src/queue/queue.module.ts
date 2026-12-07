import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { parseRedisConnection } from '../redis/redis-connection.util';
import {
  QUEUE_ATTEMPT_EXPIRY,
  QUEUE_ANSWER_SAVE,
  QUEUE_EXAM_STATS,
  ATTEMPT_EXPIRY_JOB_OPTIONS,
  ANSWER_SAVE_JOB_OPTIONS,
  EXAM_STATS_JOB_OPTIONS,
} from './queue.constants';

@Module({
  imports: [
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const parsed = parseRedisConnection(configService);

        return {
          connection: {
            host: parsed.host,
            port: parsed.port,
            ...(parsed.password !== undefined
              ? { password: parsed.password }
              : {}),
            ...(parsed.db !== undefined ? { db: parsed.db } : {}),
            ...(parsed.tls ? { tls: parsed.tls } : {}),
            maxRetriesPerRequest: null,
            enableReadyCheck: false,
            ...(parsed.isConfigured
              ? {}
              : {
                  lazyConnect: true,
                  enableOfflineQueue: false,
                  retryStrategy: () => null,
                }),
          },
        };
      },
    }),
    BullModule.registerQueue(
      {
        name: QUEUE_ATTEMPT_EXPIRY,
        defaultJobOptions: ATTEMPT_EXPIRY_JOB_OPTIONS,
      },
      {
        name: QUEUE_ANSWER_SAVE,
        defaultJobOptions: ANSWER_SAVE_JOB_OPTIONS,
      },
      {
        name: QUEUE_EXAM_STATS,
        defaultJobOptions: EXAM_STATS_JOB_OPTIONS,
      },
    ),
  ],
  exports: [BullModule],
})
export class QueueModule {}
