import { ConflictException, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { JOB_SAVE_ANSWER, QUEUE_ANSWER_SAVE } from '../queue/queue.constants';
import { RedisService } from '../redis/redis.service';
import { AttemptsRepository, GradingAnswer } from './attempts.repository';

export const ANSWER_BUFFER_TTL_SECONDS = 86400;
export const ANSWER_FLUSH_DEBOUNCE_MS = 3000;

export interface AttemptMetaSnapshot {
  id: string;
  userId: string;
  examId: string;
  status: string;
  deadlineAt: Date;
  shuffledMapping: unknown;
}

type SerializedAttemptMeta = Omit<AttemptMetaSnapshot, 'deadlineAt'> & {
  deadlineAt: string;
};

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

export function isInactiveAttemptError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  if (
    error instanceof ConflictException ||
    (error as { constructor?: { name?: string } }).constructor?.name ===
      'ConflictException'
  ) {
    return true;
  }
  const message = (error as { message?: unknown }).message;
  return (
    typeof message === 'string' &&
    (message.includes('not active') || message.includes('no longer active'))
  );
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

@Injectable()
export class AttemptAnswerBuffer {
  private readonly logger = new Logger(AttemptAnswerBuffer.name);

  constructor(
    private readonly repo: AttemptsRepository,
    @Optional()
    private readonly redisService?: RedisService,
    @Optional()
    @InjectQueue(QUEUE_ANSWER_SAVE)
    private readonly answerSaveQueue?: Queue,
  ) {}

  private key(attemptId: string): string {
    return `attempt:${attemptId}:answers`;
  }

  private metaKey(attemptId: string): string {
    return `attempt:meta:${attemptId}`;
  }

  async getAttemptMeta(attemptId: string): Promise<AttemptMetaSnapshot | null> {
    const redis = this.getRedis();
    if (!redis || typeof redis.get !== 'function') {
      return null;
    }

    try {
      const raw = await redis.get(this.metaKey(attemptId));
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw) as Partial<SerializedAttemptMeta>;
      if (
        !parsed ||
        typeof parsed.id !== 'string' ||
        typeof parsed.userId !== 'string' ||
        typeof parsed.examId !== 'string' ||
        typeof parsed.status !== 'string' ||
        typeof parsed.deadlineAt !== 'string'
      ) {
        return null;
      }
      const deadlineAt = new Date(parsed.deadlineAt);
      if (Number.isNaN(deadlineAt.getTime())) {
        return null;
      }
      return {
        id: parsed.id,
        userId: parsed.userId,
        examId: parsed.examId,
        status: parsed.status,
        deadlineAt,
        shuffledMapping: parsed.shuffledMapping ?? null,
      };
    } catch {
      return null;
    }
  }

  async setAttemptMeta(attempt: {
    id: string;
    userId: string;
    examId: string;
    status: string;
    deadlineAt: Date;
    shuffledMapping?: unknown;
  }): Promise<void> {
    const redis = this.getRedis();
    if (!redis || typeof redis.set !== 'function') {
      return;
    }

    const ttlSeconds = Math.max(
      60,
      Math.ceil((attempt.deadlineAt.getTime() - Date.now()) / 1000) + 300,
    );
    const payload: SerializedAttemptMeta = {
      id: attempt.id,
      userId: attempt.userId,
      examId: attempt.examId,
      status: attempt.status,
      deadlineAt: attempt.deadlineAt.toISOString(),
      shuffledMapping: attempt.shuffledMapping ?? null,
    };

    try {
      await redis.set(
        this.metaKey(attempt.id),
        JSON.stringify(payload),
        ttlSeconds,
      );
    } catch {
      // Non-fatal metadata cache write failure
    }
  }

  async invalidateAttemptMeta(attemptId: string): Promise<void> {
    const redis = this.getRedis();
    if (!redis || typeof redis.del !== 'function') {
      return;
    }

    try {
      await redis.del(this.metaKey(attemptId));
    } catch {
      // Non-fatal cleanup error
    }
  }

  private getRedis(): RedisService | null {
    if (!this.redisService) {
      return null;
    }
    try {
      if (typeof this.redisService.isConfigured === 'function') {
        return this.redisService.isConfigured() ? this.redisService : null;
      }
      return this.redisService;
    } catch {
      return null;
    }
  }

  async save(params: {
    attemptId: string;
    userId: string;
    questionId: string;
    selectedOptionIds: string[];
    isMulti: boolean;
  }): Promise<{ questionId: string; savedAt: Date }> {
    const { attemptId, userId, questionId, selectedOptionIds, isMulti } =
      params;
    const selectedOptionId = selectedOptionIds[0];
    const savedAt = new Date();
    const redis = this.getRedis();

    if (redis) {
      try {
        const hashKey = this.key(attemptId);
        await redis.hset(
          hashKey,
          questionId,
          serializeBufferedAnswer(selectedOptionIds),
        );
        await redis.expire(hashKey, ANSWER_BUFFER_TTL_SECONDS);

        if (this.answerSaveQueue) {
          await this.answerSaveQueue.add(
            JOB_SAVE_ANSWER,
            {
              attemptId,
              userId,
              questionId,
              selectedOptionId,
              ...(isMulti ? { selectedOptionIds } : {}),
              savedAt: savedAt.getTime(),
            },
            {
              delay: ANSWER_FLUSH_DEBOUNCE_MS,
              deduplication: {
                id: `flush:${attemptId}`,
                ttl: ANSWER_FLUSH_DEBOUNCE_MS,
              },
            },
          );
        }

        return { questionId, savedAt };
      } catch {
        // Fall back to synchronous persistence if Redis is unreachable.
      }
    }

    const answer = isMulti
      ? await this.repo.upsertAnswer(
          attemptId,
          userId,
          questionId,
          selectedOptionId,
          selectedOptionIds,
        )
      : await this.repo.upsertAnswer(
          attemptId,
          userId,
          questionId,
          selectedOptionId,
        );
    return {
      questionId: answer.questionId,
      savedAt: answer.updatedAt,
    };
  }

  async overlaySessionAnswers<T extends GradingAnswer>(
    attemptId: string,
    dbAnswers: T[],
    questions: Array<{
      id: string;
      options: Array<{ id: string; position: number }>;
    }>,
  ): Promise<T[]> {
    const redis = this.getRedis();
    if (!redis) {
      return dbAnswers;
    }

    try {
      const buffered = await redis.hgetall(this.key(attemptId));
      if (!buffered || Object.keys(buffered).length === 0) {
        return dbAnswers;
      }

      const answerMap = new Map(
        dbAnswers.map((answer) => [answer.questionId, { ...answer }]),
      );
      for (const [questionId, rawVal] of Object.entries(buffered)) {
        const { selectedOptionId: optId, selectedOptionIds: optIds } =
          deserializeBufferedAnswer(rawVal);
        const existing = answerMap.get(questionId);
        if (existing) {
          existing.selectedOptionId = optId;
          existing.selectedOptionIds = optIds ?? [optId];
        } else {
          const question = questions.find((item) => item.id === questionId);
          const option = question?.options.find((o) => o.id === optId);
          answerMap.set(questionId, {
            attemptId,
            questionId,
            selectedOptionId: optId,
            selectedOptionIds: optIds ?? [optId],
            updatedAt: new Date(),
            selectedOption: { position: option ? option.position : 0 },
          } as unknown as T);
        }
      }
      return Array.from(answerMap.values());
    } catch {
      return dbAnswers;
    }
  }

  async flush(attemptId: string, userId: string): Promise<void> {
    const redis = this.getRedis();
    if (!redis) {
      return;
    }

    const hashKey = this.key(attemptId);
    let entries: [string, string][] = [];
    try {
      const buffered = await redis.hgetall(hashKey);
      entries = Object.entries(buffered ?? {});
    } catch {
      return;
    }

    if (entries.length > 0) {
      const answers = entries.map(([questionId, rawValue]) => ({
        questionId,
        ...deserializeBufferedAnswer(rawValue),
      }));
      try {
        await this.repo.upsertAnswersBatch(attemptId, userId, answers);
      } catch (dbErr) {
        if (!isInactiveAttemptError(dbErr)) {
          throw dbErr;
        }
        return;
      }
    }

    try {
      await redis.del(hashKey);
    } catch {
      // Non-fatal cleanup error
    }
  }

  async processQueuedSave(
    data: Partial<AnswerSaveJobData> | undefined,
    jobId?: string,
  ): Promise<AnswerSaveResult> {
    const {
      attemptId,
      userId,
      questionId,
      selectedOptionId,
      selectedOptionIds,
      answers,
    } = data || {};

    if (!attemptId || !userId) {
      this.logger.warn(
        `Job ${jobId ?? 'unknown'} is missing attemptId or userId. Skipping.`,
      );
      return {
        attemptId: attemptId || '',
        status: 'SKIPPED_INVALID_DATA',
      };
    }

    if (Array.isArray(answers) && answers.length > 0) {
      return this.persistBatch(attemptId, userId, answers);
    }

    const redis = this.getRedis();
    if (redis) {
      try {
        const buffered = await redis.hgetall(this.key(attemptId));
        const bufferedEntries = Object.entries(buffered || {});
        if (bufferedEntries.length >= 1) {
          const batchAnswers = bufferedEntries.map(([qId, rawVal]) => ({
            questionId: qId,
            ...deserializeBufferedAnswer(rawVal),
          }));
          const batchResult = await this.persistBatch(
            attemptId,
            userId,
            batchAnswers,
            questionId,
          );
          if (batchResult.status === 'SAVED') {
            this.logger.log(
              `Write-behind batched ${batchResult.savedCount} answers from Redis Hash for attempt ${attemptId}`,
            );
          }
          return batchResult;
        }
      } catch (err: any) {
        this.logger.warn(
          `Redis hash lookup failed for attempt ${attemptId}: ${err?.message ?? err}. Falling back to single answer save.`,
        );
      }
    }

    if (!questionId || !selectedOptionId) {
      this.logger.warn(
        `Job ${jobId ?? 'unknown'} does not contain valid questionId and selectedOptionId. Skipping.`,
      );
      return { attemptId, status: 'SKIPPED_INVALID_DATA' };
    }

    const singleBatch = [
      {
        questionId,
        selectedOptionId,
        ...(selectedOptionIds && selectedOptionIds.length > 1
          ? { selectedOptionIds }
          : {}),
      },
    ];
    const singleResult = await this.persistBatch(
      attemptId,
      userId,
      singleBatch,
      questionId,
    );
    if (singleResult.status === 'SAVED') {
      this.logger.log(
        `Successfully saved answer for question ${questionId} in attempt ${attemptId}`,
      );
    }
    return singleResult;
  }

  private async persistBatch(
    attemptId: string,
    userId: string,
    answers: Array<{
      questionId: string;
      selectedOptionId: string;
      selectedOptionIds?: string[];
    }>,
    questionId?: string,
  ): Promise<AnswerSaveResult> {
    try {
      const saved = await this.repo.upsertAnswersBatch(
        attemptId,
        userId,
        answers,
      );
      return {
        attemptId,
        status: 'SAVED',
        savedCount: saved.length || answers.length,
        ...(questionId ? { questionId } : {}),
      };
    } catch (error) {
      if (isInactiveAttemptError(error)) {
        this.logger.warn(
          `Attempt ${attemptId} is inactive during buffered save. Skipping.`,
        );
        return {
          attemptId,
          status: 'SKIPPED_INACTIVE',
          ...(questionId ? { questionId } : {}),
        };
      }
      throw error;
    }
  }
}
