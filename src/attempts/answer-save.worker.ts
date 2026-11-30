import { Processor, WorkerHost } from '@nestjs/bullmq';
import { ConflictException, Logger, Optional } from '@nestjs/common';
import { Job } from 'bullmq';
import { QUEUE_ANSWER_SAVE } from '../queue/queue.constants';
import { RedisService } from '../redis/redis.service';
import { AttemptsRepository } from './attempts.repository';

export function serializeBufferedAnswer(selectedOptionIds: string[]): string {
  if (selectedOptionIds.length === 1) {
    return selectedOptionIds[0];
  }
  return JSON.stringify(selectedOptionIds);
}

export function deserializeBufferedAnswer(raw: string): {
  selectedOptionId: string;
  selectedOptionIds?: string[];
} {
  if (typeof raw === 'string' && raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const ids = parsed.map(String);
        return ids.length > 1
          ? { selectedOptionId: ids[0], selectedOptionIds: ids }
          : { selectedOptionId: ids[0] };
      }
    } catch {
      // Fall back to treating raw as single option id
    }
  }
  return { selectedOptionId: raw };
}

export interface AnswerSaveJobData {
  attemptId: string;
  userId: string;
  questionId?: string;
  selectedOptionId?: string;
  selectedOptionIds?: string[];
  answers?: Array<{
    questionId: string;
    selectedOptionId: string;
    selectedOptionIds?: string[];
  }>;
  savedAt?: number;
}

export interface AnswerSaveResult {
  attemptId: string;
  status:
    | 'SAVED'
    | 'SKIPPED_INACTIVE'
    | 'SKIPPED_INVALID_DATA'
    | 'NOT_FOUND';
  savedCount?: number;
  questionId?: string;
}

@Processor(QUEUE_ANSWER_SAVE)
export class AnswerSaveWorker extends WorkerHost {
  private readonly logger = new Logger(AnswerSaveWorker.name);

  constructor(
    private readonly repo: AttemptsRepository,
    @Optional()
    private readonly redisService?: RedisService,
  ) {
    super();
  }

  async process(job: Job<AnswerSaveJobData>): Promise<AnswerSaveResult> {
    const {
      attemptId,
      userId,
      questionId,
      selectedOptionId,
      selectedOptionIds,
      answers,
    } = job.data || {};

    if (!attemptId || !userId) {
      this.logger.warn(
        `Job ${job.id} is missing attemptId or userId. Skipping.`,
      );
      return {
        attemptId: attemptId || '',
        status: 'SKIPPED_INVALID_DATA',
      };
    }

    // 1. Explicit Batch Save if job payload contains an array of answers
    if (Array.isArray(answers) && answers.length > 0) {
      try {
        const saved = await this.repo.upsertAnswersBatch(
          attemptId,
          userId,
          answers,
        );
        this.logger.log(
          `Persisted explicit batch of ${saved.length} answers for attempt ${attemptId}`,
        );
        return {
          attemptId,
          status: 'SAVED',
          savedCount: saved.length,
        };
      } catch (error: any) {
        if (
          error instanceof ConflictException ||
          error.message?.includes('not active') ||
          error.message?.includes('no longer active')
        ) {
          this.logger.warn(
            `Attempt ${attemptId} is inactive during batch save: ${error.message}. Skipping.`,
          );
          return { attemptId, status: 'SKIPPED_INACTIVE' };
        }
        throw error;
      }
    }

    // 2. Load-Leveling Batching: If Redis Hash buffer holds multiple answers, batch-persist them
    if (this.redisService) {
      try {
        const hashKey = `attempt:${attemptId}:answers`;
        const buffered = await this.redisService.hgetall(hashKey);
        const bufferedEntries = Object.entries(buffered || {});

        if (bufferedEntries.length > 1) {
          const batchAnswers = bufferedEntries.map(([qId, rawVal]) => ({
            questionId: qId,
            ...deserializeBufferedAnswer(rawVal),
          }));

          const saved = await this.repo.upsertAnswersBatch(
            attemptId,
            userId,
            batchAnswers,
          );
          this.logger.log(
            `Write-behind batched ${saved.length} answers from Redis Hash for attempt ${attemptId}`,
          );
          return {
            attemptId,
            status: 'SAVED',
            savedCount: saved.length,
            questionId,
          };
        }
      } catch (err: any) {
        this.logger.warn(
          `Redis hash lookup failed for attempt ${attemptId}: ${err.message}. Falling back to single answer save.`,
        );
      }
    }

    // 3. Single Answer Save
    if (!questionId || !selectedOptionId) {
      this.logger.warn(
        `Job ${job.id} does not contain valid questionId and selectedOptionId. Skipping.`,
      );
      return { attemptId, status: 'SKIPPED_INVALID_DATA' };
    }

    try {
      if (selectedOptionIds && selectedOptionIds.length > 1) {
        await this.repo.upsertAnswerFromBuffer(
          attemptId,
          userId,
          questionId,
          selectedOptionId,
          selectedOptionIds,
        );
      } else {
        await this.repo.upsertAnswerFromBuffer(
          attemptId,
          userId,
          questionId,
          selectedOptionId,
        );
      }
      this.logger.log(
        `Successfully saved answer for question ${questionId} in attempt ${attemptId}`,
      );
      return {
        attemptId,
        status: 'SAVED',
        savedCount: 1,
        questionId,
      };
    } catch (error: any) {
      if (
        error instanceof ConflictException ||
        error.message?.includes('not active') ||
        error.message?.includes('no longer active')
      ) {
        this.logger.warn(
          `Attempt ${attemptId} is inactive: ${error.message}. Skipping answer save.`,
        );
        return { attemptId, status: 'SKIPPED_INACTIVE', questionId };
      }
      throw error;
    }
  }
}
