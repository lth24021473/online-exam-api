import { ConflictException, NotFoundException } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  ANSWER_FLUSH_DEBOUNCE_MS,
  AttemptAnswerBuffer,
  deserializeBufferedAnswer,
  serializeBufferedAnswer,
} from './attempt-answer-buffer.service';
import { AttemptsRepository } from './attempts.repository';
import { RedisService } from '../redis/redis.service';
import { JOB_SAVE_ANSWER } from '../queue/queue.constants';

describe('AttemptAnswerBuffer', () => {
  let buffer: AttemptAnswerBuffer;
  let repo: jest.Mocked<Partial<AttemptsRepository>>;
  let redisService: jest.Mocked<Partial<RedisService>>;
  let answerSaveQueue: jest.Mocked<Partial<Queue>>;

  beforeEach(() => {
    repo = {
      upsertAnswer: jest.fn().mockResolvedValue({
        questionId: 'q1',
        selectedOptionId: 'opt-a',
        updatedAt: new Date(),
      } as any),
      upsertAnswersBatch: jest.fn().mockResolvedValue([] as any),
    };

    redisService = {
      hset: jest.fn().mockResolvedValue(1),
      hgetall: jest.fn().mockResolvedValue({}),
      expire: jest.fn().mockResolvedValue(1),
      del: jest.fn().mockResolvedValue(1),
    };

    answerSaveQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' } as any),
    };

    buffer = new AttemptAnswerBuffer(
      repo as AttemptsRepository,
      redisService as RedisService,
      answerSaveQueue as Queue,
    );
  });

  describe('serialization helpers', () => {
    it('serializes and deserializes single and multi-option answers', () => {
      expect(serializeBufferedAnswer(['opt-1'])).toBe('opt-1');
      expect(deserializeBufferedAnswer('opt-1')).toEqual({
        selectedOptionId: 'opt-1',
      });

      const multi = serializeBufferedAnswer(['opt-1', 'opt-2']);
      expect(deserializeBufferedAnswer(multi)).toEqual({
        selectedOptionId: 'opt-1',
        selectedOptionIds: ['opt-1', 'opt-2'],
      });
    });
  });

  describe('save & fallback', () => {
    it('writes to Redis hash and dispatches queue job when Redis is available', async () => {
      const saved = await buffer.save({
        attemptId: 'att-1',
        userId: 'user-1',
        questionId: 'q1',
        selectedOptionIds: ['opt-a'],
        isMulti: false,
      });

      expect(redisService.hset).toHaveBeenCalledWith(
        'attempt:att-1:answers',
        'q1',
        'opt-a',
      );
      expect(redisService.expire).toHaveBeenCalledWith('attempt:att-1:answers', 86400);
      expect(answerSaveQueue.add).toHaveBeenCalledWith(
        JOB_SAVE_ANSWER,
        expect.objectContaining({
          attemptId: 'att-1',
          userId: 'user-1',
          questionId: 'q1',
          selectedOptionId: 'opt-a',
        }),
        {
          delay: ANSWER_FLUSH_DEBOUNCE_MS,
          deduplication: {
            id: 'flush:att-1',
            ttl: ANSWER_FLUSH_DEBOUNCE_MS,
          },
        },
      );
      expect(repo.upsertAnswer).not.toHaveBeenCalled();
      expect(saved.questionId).toBe('q1');
    });

    it('falls back to synchronous upsertAnswer when Redis is unconfigured', async () => {
      const noRedisBuffer = new AttemptAnswerBuffer(
        repo as AttemptsRepository,
        { isConfigured: () => false } as unknown as RedisService,
        answerSaveQueue as Queue,
      );

      await noRedisBuffer.save({
        attemptId: 'att-1',
        userId: 'user-1',
        questionId: 'q1',
        selectedOptionIds: ['opt-a', 'opt-b'],
        isMulti: true,
      });

      expect(repo.upsertAnswer).toHaveBeenCalledWith(
        'att-1',
        'user-1',
        'q1',
        'opt-a',
        ['opt-a', 'opt-b'],
      );
      expect(answerSaveQueue.add).not.toHaveBeenCalled();
    });
  });

  describe('flush', () => {
    it('is a no-op when RedisService is missing', async () => {
      const bare = new AttemptAnswerBuffer(repo as AttemptsRepository);
      await expect(bare.flush('att-1', 'user-1')).resolves.toBeUndefined();
      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
    });

    it('skips batch upsert on empty hash and deletes key', async () => {
      await buffer.flush('att-1', 'user-1');
      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
      expect(redisService.del).toHaveBeenCalledWith('attempt:att-1:answers');
    });

    it('swallows inactive-attempt ConflictException and propagates unexpected DB errors', async () => {
      redisService.hgetall = jest.fn().mockResolvedValue({ q1: 'opt-a' });
      repo.upsertAnswersBatch = jest
        .fn()
        .mockRejectedValueOnce(new ConflictException('Attempt is no longer active'))
        .mockRejectedValueOnce(new Error('DB down'));

      await expect(buffer.flush('att-1', 'user-1')).resolves.toBeUndefined();
      await expect(buffer.flush('att-1', 'user-1')).rejects.toThrow('DB down');
    });
  });

  describe('processQueuedSave', () => {
    it('skips missing attemptId/userId or missing question/option', async () => {
      expect(await buffer.processQueuedSave({ attemptId: '', userId: '' })).toEqual({
        attemptId: '',
        status: 'SKIPPED_INVALID_DATA',
      });
      expect(
        await buffer.processQueuedSave({
          attemptId: 'att-1',
          userId: 'user-1',
          questionId: 'q1',
        }),
      ).toEqual({
        attemptId: 'att-1',
        status: 'SKIPPED_INVALID_DATA',
      });
    });

    it('persists explicit batch, Redis load-leveling batch, and single buffered answer via upsertAnswersBatch', async () => {
      repo.upsertAnswersBatch = jest.fn().mockResolvedValue([{}, {}] as any);

      const explicit = await buffer.processQueuedSave({
        attemptId: 'att-1',
        userId: 'user-1',
        answers: [
          { questionId: 'q1', selectedOptionId: 'opt-a' },
          { questionId: 'q2', selectedOptionId: 'opt-b' },
        ],
      });
      expect(explicit).toEqual({
        attemptId: 'att-1',
        status: 'SAVED',
        savedCount: 2,
      });

      redisService.hgetall = jest.fn().mockResolvedValue({
        q1: 'opt-a',
        q2: 'opt-b',
      });
      const leveled = await buffer.processQueuedSave({
        attemptId: 'att-1',
        userId: 'user-1',
        questionId: 'q1',
        selectedOptionId: 'opt-a',
      });
      expect(leveled.status).toBe('SAVED');
      expect(leveled.savedCount).toBe(2);

      redisService.hgetall = jest.fn().mockRejectedValue(new Error('Redis lost'));
      repo.upsertAnswersBatch = jest.fn().mockResolvedValue([{}] as any);
      const single = await buffer.processQueuedSave({
        attemptId: 'att-1',
        userId: 'user-1',
        questionId: 'q1',
        selectedOptionId: 'opt-a',
      });
      expect(single).toEqual({
        attemptId: 'att-1',
        status: 'SAVED',
        savedCount: 1,
        questionId: 'q1',
      });
      expect(repo.upsertAnswersBatch).toHaveBeenLastCalledWith('att-1', 'user-1', [
        { questionId: 'q1', selectedOptionId: 'opt-a' },
      ]);
    });

    it('returns SKIPPED_INACTIVE when attempt is already finalized and rethrows unexpected DB errors', async () => {
      repo.upsertAnswersBatch = jest
        .fn()
        .mockRejectedValueOnce(new ConflictException('Attempt is no longer active'))
        .mockRejectedValueOnce(new NotFoundException('Attempt not found'))
        .mockRejectedValueOnce(new Error('Replica set timeout'));

      const inactive = await buffer.processQueuedSave({
        attemptId: 'att-1',
        userId: 'user-1',
        questionId: 'q1',
        selectedOptionId: 'opt-a',
      });
      expect(inactive).toEqual({
        attemptId: 'att-1',
        status: 'SKIPPED_INACTIVE',
        questionId: 'q1',
      });

      await expect(
        buffer.processQueuedSave({
          attemptId: 'att-1',
          userId: 'user-1',
          questionId: 'q1',
          selectedOptionId: 'opt-a',
        }),
      ).rejects.toThrow(NotFoundException);

      await expect(
        buffer.processQueuedSave({
          attemptId: 'att-1',
          userId: 'user-1',
          questionId: 'q1',
          selectedOptionId: 'opt-a',
        }),
      ).rejects.toThrow('Replica set timeout');
    });

    it('reads single updated entry from Redis hash instead of stale job payload', async () => {
      redisService.hgetall = jest.fn().mockResolvedValue({ q1: 'opt-latest' });
      repo.upsertAnswersBatch = jest.fn().mockResolvedValue([{}] as any);

      const res = await buffer.processQueuedSave({
        attemptId: 'att-1',
        userId: 'user-1',
        questionId: 'q1',
        selectedOptionId: 'opt-stale',
      });

      expect(res.status).toBe('SAVED');
      expect(repo.upsertAnswersBatch).toHaveBeenCalledWith('att-1', 'user-1', [
        { questionId: 'q1', selectedOptionId: 'opt-latest' },
      ]);
    });
  });
});
