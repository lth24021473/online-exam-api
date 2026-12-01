import { ConflictException } from '@nestjs/common';
import { Job } from 'bullmq';
import { AnswerSaveWorker, AnswerSaveJobData } from './answer-save.worker';
import { AttemptAnswerBuffer } from './attempt-answer-buffer.service';
import { AttemptsRepository } from './attempts.repository';
import { RedisService } from '../redis/redis.service';

describe('AnswerSaveWorker (delegates to AttemptAnswerBuffer)', () => {
  let worker: AnswerSaveWorker;
  let buffer: AttemptAnswerBuffer;
  let repo: jest.Mocked<Partial<AttemptsRepository>>;
  let redisService: jest.Mocked<Partial<RedisService>>;

  beforeEach(() => {
    repo = {
      upsertAnswersBatch: jest.fn().mockResolvedValue([] as any),
    };

    redisService = {
      hgetall: jest.fn().mockResolvedValue({}),
    };

    buffer = new AttemptAnswerBuffer(
      repo as AttemptsRepository,
      redisService as RedisService,
    );
    worker = new AnswerSaveWorker(buffer);
  });

  const createMockJob = (data: Partial<AnswerSaveJobData>): Job<AnswerSaveJobData> =>
    ({
      id: 'job-save-1',
      data,
    } as unknown as Job<AnswerSaveJobData>);

  it('skips job when attemptId or userId is missing', async () => {
    const result = await worker.process(createMockJob({ attemptId: '', userId: '' }));
    expect(result.status).toBe('SKIPPED_INVALID_DATA');
    expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
  });

  it('skips single job when questionId or selectedOptionId is missing', async () => {
    const result = await worker.process(
      createMockJob({ attemptId: 'attempt-1', userId: 'user-1', questionId: 'q1' }),
    );
    expect(result.status).toBe('SKIPPED_INVALID_DATA');
    expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
  });

  it('persists single answer via unified upsertAnswersBatch', async () => {
    repo.upsertAnswersBatch = jest.fn().mockResolvedValue([{}] as any);
    const result = await worker.process(
      createMockJob({
        attemptId: 'attempt-1',
        userId: 'user-1',
        questionId: 'q1',
        selectedOptionId: 'opt-a',
      }),
    );

    expect(result).toEqual({
      attemptId: 'attempt-1',
      status: 'SAVED',
      savedCount: 1,
      questionId: 'q1',
    });
    expect(repo.upsertAnswersBatch).toHaveBeenCalledWith('attempt-1', 'user-1', [
      { questionId: 'q1', selectedOptionId: 'opt-a' },
    ]);
  });

  it('batches multiple answers from Redis hash into a single transaction', async () => {
    redisService.hgetall = jest.fn().mockResolvedValue({
      q1: 'opt-a',
      q2: 'opt-b',
      q3: 'opt-c',
    });
    repo.upsertAnswersBatch = jest.fn().mockResolvedValue([{}, {}, {}] as any);

    const result = await worker.process(
      createMockJob({
        attemptId: 'attempt-1',
        userId: 'user-1',
        questionId: 'q1',
        selectedOptionId: 'opt-a',
      }),
    );

    expect(result.status).toBe('SAVED');
    expect(result.savedCount).toBe(3);
    expect(repo.upsertAnswersBatch).toHaveBeenCalledWith('attempt-1', 'user-1', [
      { questionId: 'q1', selectedOptionId: 'opt-a' },
      { questionId: 'q2', selectedOptionId: 'opt-b' },
      { questionId: 'q3', selectedOptionId: 'opt-c' },
    ]);
  });

  it('handles ConflictException as SKIPPED_INACTIVE and rethrows unexpected DB errors', async () => {
    repo.upsertAnswersBatch = jest
      .fn()
      .mockRejectedValueOnce(new ConflictException('Attempt is no longer active'))
      .mockRejectedValueOnce(new Error('MongoDB connection timed out'));

    const job = createMockJob({
      attemptId: 'attempt-1',
      userId: 'user-1',
      questionId: 'q1',
      selectedOptionId: 'opt-a',
    });

    await expect(worker.process(job)).resolves.toMatchObject({
      status: 'SKIPPED_INACTIVE',
      questionId: 'q1',
    });

    await expect(worker.process(job)).rejects.toThrow(
      'MongoDB connection timed out',
    );
  });
});
