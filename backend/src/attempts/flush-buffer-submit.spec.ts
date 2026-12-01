/**
 * TV2-05: Đồng bộ Dữ liệu Đệm & Nộp bài Bất đồng bộ
 *
 * Kiểm tra flush trước khi chấm điểm trên mọi nhánh finalize:
 * submit(), finalizeExpiredAttempt(), getResult() (quá hạn),
 * start() (hết hạn khi resume), recordViolation() (vi phạm quá giới hạn).
 */

import { ConflictException } from '@nestjs/common';
import { AttemptStatus, ViolationType } from '@prisma/client';
import { AttemptsService } from './attempts.service';
import { AttemptsRepository } from './attempts.repository';
import { AttemptAnswerBuffer } from './attempt-answer-buffer.service';
import { RedisService } from '../redis/redis.service';

function makeBaseAttempt(overrides: Partial<Record<string, any>> = {}) {
  return {
    id: 'attempt-tv205',
    userId: 'student-77',
    examId: 'exam-55',
    status: AttemptStatus.IN_PROGRESS,
    deadlineAt: new Date(Date.now() + 30 * 60_000),
    startedAt: new Date(Date.now() - 10 * 60_000),
    totalQuestions: 3,
    shuffledMapping: null,
    answerVersion: 5,
    violationCount: 0,
    score: null,
    submittedAt: null,
    cancelledAt: null,
    terminatedReason: null,
    exam: {
      id: 'exam-55',
      title: 'TV2-05 Exam',
      enableProctoring: true,
      maxViolations: 3,
      managerId: 'mgr-1',
    },
    ...overrides,
  };
}

function makeRepo(
  attemptOverrides: Partial<Record<string, any>> = {},
): jest.Mocked<Partial<AttemptsRepository>> {
  const submittedAttempt = makeBaseAttempt({
    status: AttemptStatus.SUBMITTED,
    score: 8,
    correctCount: 2,
    incorrectCount: 1,
    terminatedReason: 'NORMAL_SUBMIT',
    submittedAt: new Date(),
    ...attemptOverrides,
  });

  return {
    findById: jest
      .fn()
      .mockResolvedValue(makeBaseAttempt(attemptOverrides) as any),
    submitInProgress: jest.fn().mockResolvedValue(submittedAttempt as any),
    upsertAnswersBatch: jest.fn().mockResolvedValue([]),
    listQuestionsWithKey: jest.fn().mockResolvedValue([]),
    listAnswers: jest.fn().mockResolvedValue([]),
  };
}

function makeRedisService(
  hashContent: Record<string, string> = {},
  opts: { hgetallThrows?: boolean; delThrows?: boolean } = {},
): jest.Mocked<Partial<RedisService>> {
  return {
    hgetall: opts.hgetallThrows
      ? jest.fn().mockRejectedValue(new Error('Redis ECONNREFUSED'))
      : jest.fn().mockResolvedValue(hashContent),
    del: opts.delThrows
      ? jest.fn().mockRejectedValue(new Error('Redis DEL failed'))
      : jest.fn().mockResolvedValue(1),
  };
}

function makeService(
  repo: jest.Mocked<Partial<AttemptsRepository>>,
  redis?: jest.Mocked<Partial<RedisService>>,
): AttemptsService {
  const answerBuffer = redis
    ? new AttemptAnswerBuffer(
        repo as AttemptsRepository,
        redis as RedisService,
      )
    : undefined;
  return new AttemptsService(
    repo as AttemptsRepository,
    undefined,
    undefined,
    answerBuffer,
  );
}

describe('AttemptsService - TV2-05: Flush Buffer & Async Submit', () => {
  describe('submit() - Flush Redis Hash then grade', () => {
    it('flushes all buffered answers from Redis Hash into MongoDB before calling finalize', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({
        q1: 'opt-1b',
        q2: 'opt-2a',
        q3: 'opt-3c',
      });
      const service = makeService(repo, redis);

      await service.submit('student-77', 'attempt-tv205');

      expect(redis.hgetall).toHaveBeenCalledWith('attempt:attempt-tv205:answers');
      expect(repo.upsertAnswersBatch).toHaveBeenCalledWith(
        'attempt-tv205',
        'student-77',
        expect.arrayContaining([
          { questionId: 'q1', selectedOptionId: 'opt-1b' },
          { questionId: 'q2', selectedOptionId: 'opt-2a' },
          { questionId: 'q3', selectedOptionId: 'opt-3c' },
        ]),
      );
      expect(repo.submitInProgress).toHaveBeenCalled();
    });

    it('deletes the Redis Hash key after successful flush (reclaim RAM)', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({ q1: 'opt-1a', q2: 'opt-2b' });
      const service = makeService(repo, redis);

      await service.submit('student-77', 'attempt-tv205');

      expect(redis.del).toHaveBeenCalledWith('attempt:attempt-tv205:answers');
    });

    it('returns correct result object after flush + grading', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({ q1: 'opt-1b' });
      const service = makeService(repo, redis);

      const result = await service.submit('student-77', 'attempt-tv205');

      expect(result).toMatchObject({
        attempt: expect.objectContaining({ status: AttemptStatus.SUBMITTED }),
        summary: expect.objectContaining({ score: 8 }),
      });
    });

    it('skips Redis flush and grades directly when buffer is not provided', async () => {
      const repo = makeRepo();
      const service = makeService(repo, undefined);

      const result = await service.submit('student-77', 'attempt-tv205');

      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
      expect(repo.submitInProgress).toHaveBeenCalled();
      expect(result.attempt.status).toBe(AttemptStatus.SUBMITTED);
    });
  });

  describe('submit() - Idempotency', () => {
    it('returns existing result without re-grading when attempt is already SUBMITTED', async () => {
      const repo = makeRepo({ status: AttemptStatus.SUBMITTED, score: 10 });
      (repo.findById as jest.Mock).mockResolvedValue(
        makeBaseAttempt({ status: AttemptStatus.SUBMITTED, score: 10 }) as any,
      );
      const redis = makeRedisService({ q1: 'opt-1a' });
      const service = makeService(repo, redis);

      const result = await service.submit('student-77', 'attempt-tv205');

      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
      expect(repo.submitInProgress).not.toHaveBeenCalled();
      expect(result.attempt.status).toBe(AttemptStatus.SUBMITTED);
    });

    it('rejects with ConflictException when attempt is CANCELLED', async () => {
      const repo = makeRepo();
      (repo.findById as jest.Mock).mockResolvedValue(
        makeBaseAttempt({ status: AttemptStatus.CANCELLED }) as any,
      );
      const redis = makeRedisService({});
      const service = makeService(repo, redis);

      await expect(
        service.submit('student-77', 'attempt-tv205'),
      ).rejects.toMatchObject({
        constructor: ConflictException,
        message: 'Cancelled attempts cannot be submitted',
      });

      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
    });
  });

  describe('Graceful Fallback through AttemptAnswerBuffer', () => {
    it('continues gracefully when Redis is unreachable during flush', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({}, { hgetallThrows: true });
      const service = makeService(repo, redis);

      await expect(
        service.submit('student-77', 'attempt-tv205'),
      ).resolves.toBeDefined();

      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
      expect(repo.submitInProgress).toHaveBeenCalled();
    });

    it('skips upsert when Redis Hash is empty', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({});
      const service = makeService(repo, redis);

      await service.submit('student-77', 'attempt-tv205');

      expect(redis.hgetall).toHaveBeenCalled();
      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
      expect(redis.del).toHaveBeenCalledWith('attempt:attempt-tv205:answers');
    });

    it('handles gracefully when attempt becomes inactive during flush', async () => {
      const repo = makeRepo();
      (repo.upsertAnswersBatch as jest.Mock).mockRejectedValue(
        new ConflictException('Attempt is no longer active'),
      );
      const redis = makeRedisService({ q1: 'opt-1a', q2: 'opt-2b' });
      const service = makeService(repo, redis);

      await expect(
        service.submit('student-77', 'attempt-tv205'),
      ).resolves.toBeDefined();
    });

    it('does not suppress unexpected database errors during flush', async () => {
      const repo = makeRepo();
      (repo.upsertAnswersBatch as jest.Mock).mockRejectedValue(
        new Error('MongoDB: unexpected write error'),
      );
      const redis = makeRedisService({ q1: 'opt-1a' });
      const service = makeService(repo, redis);

      await expect(
        service.submit('student-77', 'attempt-tv205'),
      ).rejects.toThrow('MongoDB: unexpected write error');
    });

    it('del failure is non-fatal — grading result is still returned normally', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({ q1: 'opt-1a' }, { delThrows: true });
      const service = makeService(repo, redis);

      const result = await service.submit('student-77', 'attempt-tv205');
      expect(result.attempt.status).toBe(AttemptStatus.SUBMITTED);
    });
  });

  describe('All finalization paths flush buffered answers before grading', () => {
    it('finalizeExpiredAttempt() flushes Redis Hash before grading', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({ q1: 'opt-1b', q2: 'opt-2a' });
      const service = makeService(repo, redis);

      const expiredAttempt = makeBaseAttempt({
        deadlineAt: new Date(Date.now() - 1000),
      }) as any;

      await service.finalizeExpiredAttempt(expiredAttempt);

      expect(repo.upsertAnswersBatch).toHaveBeenCalledWith(
        'attempt-tv205',
        'student-77',
        expect.arrayContaining([
          { questionId: 'q1', selectedOptionId: 'opt-1b' },
          { questionId: 'q2', selectedOptionId: 'opt-2a' },
        ]),
      );
      expect(repo.submitInProgress).toHaveBeenCalled();
    });

    it('getResult() on an expired IN_PROGRESS attempt flushes buffer before finalizing', async () => {
      const repo = makeRepo();
      (repo.findById as jest.Mock).mockResolvedValue(
        makeBaseAttempt({ deadlineAt: new Date(Date.now() - 1000) }) as any,
      );
      const redis = makeRedisService({ q1: 'opt-1b' });
      const service = makeService(repo, redis);

      await service.getResult('student-77', 'attempt-tv205');

      expect(repo.upsertAnswersBatch).toHaveBeenCalledWith(
        'attempt-tv205',
        'student-77',
        [{ questionId: 'q1', selectedOptionId: 'opt-1b' }],
      );
      expect(repo.submitInProgress).toHaveBeenCalled();
    });

    it('recordViolation() auto-termination flushes buffer before finalizing', async () => {
      const repo = makeRepo();
      (repo as any).recordViolation = jest.fn().mockResolvedValue({
        violation: { id: 'v-1' },
        violationCount: 3,
        maxViolations: 3,
        shouldTerminate: true,
      });
      const redis = makeRedisService({ q1: 'opt-1b' });
      const service = makeService(repo, redis);

      const res = await service.recordViolation(
        'student-77',
        'attempt-tv205',
        { type: ViolationType.TAB_SWITCH },
      );

      expect(res.terminated).toBe(true);
      expect(repo.upsertAnswersBatch).toHaveBeenCalledWith(
        'attempt-tv205',
        'student-77',
        [{ questionId: 'q1', selectedOptionId: 'opt-1b' }],
      );
      expect(repo.submitInProgress).toHaveBeenCalled();
    });

    it('start() finalizing an expired existing attempt flushes buffer before creating new attempt', async () => {
      const repo = makeRepo();
      const expired = makeBaseAttempt({
        deadlineAt: new Date(Date.now() - 1000),
      });
      const fresh = makeBaseAttempt({ id: 'attempt-new' });
      (repo as any).findExamForStart = jest.fn().mockResolvedValue({
        id: 'exam-55',
        title: 'TV2-05 Exam',
        instructions: null,
        durationMinutes: 30,
        status: 'PUBLISHED',
        opensAt: null,
        closesAt: null,
        maxAttempts: 2,
        accessCode: null,
        enableProctoring: true,
        maxViolations: 3,
        managerId: 'mgr-1',
        classroomId: null,
        _count: { questions: 3 },
      });
      (repo as any).findInProgress = jest.fn().mockResolvedValue(expired);
      (repo as any).countSubmitted = jest.fn().mockResolvedValue(1);
      (repo as any).createOrResume = jest
        .fn()
        .mockResolvedValue({ attempt: fresh, resumed: false });
      (repo as any).listQuestions = jest.fn().mockResolvedValue([]);

      const redis = makeRedisService({ q1: 'opt-1b' });
      const service = makeService(repo, redis);

      await service.start('student-77', 'exam-55');

      expect(repo.upsertAnswersBatch).toHaveBeenCalledWith(
        'attempt-tv205',
        'student-77',
        [{ questionId: 'q1', selectedOptionId: 'opt-1b' }],
      );
      expect(repo.submitInProgress).toHaveBeenCalled();
    });
  });
});
