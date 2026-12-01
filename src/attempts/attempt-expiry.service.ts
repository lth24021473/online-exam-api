import { InjectQueue } from '@nestjs/bullmq';
import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Attempt, AttemptStatus } from '@prisma/client';
import { Queue } from 'bullmq';
import {
  JOB_EXPIRE_ATTEMPT,
  QUEUE_ATTEMPT_EXPIRY,
} from '../queue/queue.constants';
import { RedisService } from '../redis/redis.service';
import { AttemptsRepository } from './attempts.repository';
import { AttemptsService } from './attempts.service';

export const EXPIRY_SWEEP_CRON = '*/1 * * * *';
export const EXPIRY_SWEEP_BATCH_SIZE = 50;

export interface AttemptExpiryJobData {
  attemptId: string;
  examId?: string;
}

export interface AttemptExpiryResult {
  attemptId: string;
  status: string;
  score?: number | null;
  terminatedReason?: string | null;
}

export interface ExpiryRescueReport {
  scannedCount: number;
  rescuedCount: number;
  failedCount: number;
  failedIds: string[];
}

@Injectable()
export class AttemptExpiryService {
  private readonly logger = new Logger(AttemptExpiryService.name);
  private isRunning = false;

  constructor(
    private readonly attemptsRepository: AttemptsRepository,
    @Inject(forwardRef(() => AttemptsService))
    private readonly attemptsService: AttemptsService,
    @Optional()
    @InjectQueue(QUEUE_ATTEMPT_EXPIRY)
    private readonly attemptExpiryQueue?: Queue,
    @Optional()
    private readonly redisService?: RedisService,
  ) {}

  private isQueueEnabled(): boolean {
    if (!this.attemptExpiryQueue) {
      return false;
    }
    if (
      this.redisService &&
      typeof this.redisService.isConfigured === 'function'
    ) {
      return this.redisService.isConfigured();
    }
    return true;
  }

  get running(): boolean {
    return this.isRunning;
  }

  private jobId(attemptId: string): string {
    return `expire-${attemptId}`;
  }

  async scheduleExpiry(
    attemptId: string,
    examId: string,
    deadlineAt: Date,
  ): Promise<void> {
    if (!this.isQueueEnabled() || !this.attemptExpiryQueue) return;
    const delay = Math.max(0, deadlineAt.getTime() - Date.now());
    await this.attemptExpiryQueue.add(
      JOB_EXPIRE_ATTEMPT,
      { attemptId, examId },
      { delay, jobId: this.jobId(attemptId) },
    );
  }

  async cancelExpiry(attemptId: string): Promise<void> {
    if (!this.isQueueEnabled() || !this.attemptExpiryQueue) return;
    const id = this.jobId(attemptId);
    try {
      const job = await this.attemptExpiryQueue.getJob(id);
      if (job) {
        await job.remove();
      }
    } catch (error) {
      this.logger.debug(`Failed to remove delayed job ${id}: ${error}`);
    }
  }

  private async tryResolveConcurrentRace(
    attemptId: string,
  ): Promise<Attempt | null> {
    try {
      const current = await this.attemptsRepository.findById(attemptId);
      if (current && current.status !== AttemptStatus.IN_PROGRESS) {
        return current;
      }
    } catch (checkErr) {
      this.logger.warn(
        `Failed to re-check attempt ${attemptId} status after conflict: ${checkErr}`,
      );
    }
    return null;
  }

  async handleDelayedExpiry(
    data?: AttemptExpiryJobData,
  ): Promise<AttemptExpiryResult> {
    const { attemptId } = data || {};
    if (!attemptId) {
      this.logger.warn('Expiry job is missing attemptId. Skipping.');
      return { attemptId: '', status: 'IGNORED_INVALID_DATA' };
    }

    const attempt = await this.attemptsRepository.findById(attemptId);
    if (!attempt) {
      return { attemptId, status: 'NOT_FOUND' };
    }

    if (
      attempt.status === AttemptStatus.SUBMITTED ||
      attempt.status === AttemptStatus.CANCELLED
    ) {
      return {
        attemptId,
        status: attempt.status,
        score: attempt.score,
        terminatedReason: attempt.terminatedReason,
      };
    }

    if (attempt.status !== AttemptStatus.IN_PROGRESS) {
      return { attemptId, status: attempt.status };
    }

    try {
      const finalized = (await this.attemptsService.finalizeExpiredAttempt(
        attempt,
      )) as Attempt;

      return {
        attemptId,
        status: finalized.status,
        score: finalized.score,
        terminatedReason: finalized.terminatedReason,
      };
    } catch (error) {
      const resolved = await this.tryResolveConcurrentRace(attemptId);
      if (resolved) {
        return {
          attemptId,
          status: resolved.status,
          score: resolved.score,
          terminatedReason: resolved.terminatedReason,
        };
      }
      this.logger.error(
        `Error auto-finalizing expired attempt ${attemptId}: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  @Cron(EXPIRY_SWEEP_CRON)
  async rescueExpiredAttempts(
    batchSize: number = EXPIRY_SWEEP_BATCH_SIZE,
  ): Promise<number> {
    const report = await this.rescueExpiredAttemptsWithReport(batchSize);
    return report.rescuedCount;
  }

  async rescueExpiredAttemptsWithReport(
    batchSize: number = EXPIRY_SWEEP_BATCH_SIZE,
  ): Promise<ExpiryRescueReport> {
    if (this.isRunning) {
      return {
        scannedCount: 0,
        rescuedCount: 0,
        failedCount: 0,
        failedIds: [],
      };
    }

    this.isRunning = true;
    let rescuedCount = 0;
    const failedIds: string[] = [];

    try {
      const expired = await this.attemptsRepository.findExpired(batchSize, [
        ...failedIds,
      ]);

      if (!expired || expired.length === 0) {
        return {
          scannedCount: 0,
          rescuedCount: 0,
          failedCount: 0,
          failedIds: [],
        };
      }

      this.logger.warn(
        `Detected ${expired.length} expired attempt(s) requiring fail-safe rescue.`,
      );

      for (const attempt of expired) {
        try {
          await this.attemptsService.finalizeExpiredAttempt(attempt);
          rescuedCount += 1;
          await this.cancelExpiry(attempt.id);
        } catch (error) {
          if (error instanceof ConflictException) {
            const resolved = await this.tryResolveConcurrentRace(attempt.id);
            if (resolved || !(await this.attemptsRepository.findById(attempt.id))) {
              continue;
            }
          }

          failedIds.push(attempt.id);
          this.logger.error(
            `Failed to rescue expired attempt ${attempt.id}: ${error instanceof Error ? error.message : String(error)}`,
            error instanceof Error ? error.stack : undefined,
          );
        }
      }

      return {
        scannedCount: expired.length,
        rescuedCount,
        failedCount: failedIds.length,
        failedIds,
      };
    } catch (error) {
      this.logger.error(
        `Failed to scan expired attempts: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      return {
        scannedCount: 0,
        rescuedCount,
        failedCount: failedIds.length,
        failedIds,
      };
    } finally {
      this.isRunning = false;
    }
  }
}
