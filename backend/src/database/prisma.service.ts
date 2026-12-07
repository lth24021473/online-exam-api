import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import {
  normalizePublicExamClassroomId,
  setupAttemptInProgressIndex,
} from './mongo-indexes';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit() {
    await this.$connect();
    // `prisma:setup-ttl` covers npm-based start, but the Docker image runs
    // `node dist/main.js` directly; create idempotently here so the partial
    // unique index always protects concurrent attempt starts.
    try {
      const result = await setupAttemptInProgressIndex(this);
      if (result === 'created') {
        this.logger.log(
          'MongoDB partial unique index on Attempt IN_PROGRESS created',
        );
      }
    } catch (error) {
      this.logger.warn(
        `Could not ensure the Attempt IN_PROGRESS index: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    try {
      const normalized = await normalizePublicExamClassroomId(this);
      if (normalized > 0) {
        this.logger.log(
          `Normalized classroomId=null on ${normalized} public Exam document(s)`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Could not normalize Exam classroomId fields: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
