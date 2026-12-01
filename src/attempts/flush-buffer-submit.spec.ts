/**
 * TV2-05: Đồng bộ Dữ liệu Đệm & Nộp bài Bất đồng bộ
 *
 * Test suite kiểm tra:
 *  1. submit() flush Redis Hash → MongoDB trước khi chấm điểm
 *  2. submit() xóa Redis Hash sau khi flush xong (thu hồi RAM)
 *  3. submit() vẫn chạy đúng khi Redis không khả dụng (fallback graceful)
 *  4. submit() xử lý idempotent (gọi 2 lần trả về cùng kết quả)
 *  5. finalizeExpiredAttempt() cũng flush trước khi chấm (hết giờ auto-submit)
 *  6. flushAnswerBuffer() bỏ qua khi Redis Hash rỗng (không upsert thừa)
 *  7. flushAnswerBuffer() gộp đúng toàn bộ đáp án khi buffer có nhiều entry
 *  8. flushAnswerBuffer() không throw khi attempt đã không còn active (concurrent submit)
 */

import { ConflictException } from '@nestjs/common';
import { AttemptStatus, ExamStatus } from '@prisma/client';
import { AttemptsService } from './attempts.service';
import { AttemptsRepository } from './attempts.repository';
import { RedisService } from '../redis/redis.service';

// ---------------------------------------------------------------------------
// Helpers / Fixtures
// ---------------------------------------------------------------------------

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
    exam: { id: 'exam-55', title: 'TV2-05 Exam', enableProctoring: true, maxViolations: 3, managerId: 'mgr-1' },
    ...overrides,
  };
}

function makeRepo(attemptOverrides: Partial<Record<string, any>> = {}): jest.Mocked<Partial<AttemptsRepository>> {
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
    findById: jest.fn().mockResolvedValue(makeBaseAttempt(attemptOverrides) as any),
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
  return new AttemptsService(
    repo as AttemptsRepository,
    undefined,  // gradingStrategy → default StandardGradingStrategy
    undefined,  // attemptExpiryQueue
    undefined,  // answerSaveQueue
    redis as RedisService | undefined,
  );
}

// ---------------------------------------------------------------------------
// Test Suite
// ---------------------------------------------------------------------------

describe('AttemptsService - TV2-05: Flush Buffer & Async Submit', () => {

  // -------------------------------------------------------------------------
  // 1. submit() flushes Redis Hash before grading
  // -------------------------------------------------------------------------
  describe('submit() - Flush Redis Hash then grade', () => {

    it('1. flushes all buffered answers from Redis Hash into MongoDB before calling finalize', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({
        q1: 'opt-1b',
        q2: 'opt-2a',
        q3: 'opt-3c',
      });
      const service = makeService(repo, redis);

      await service.submit('student-77', 'attempt-tv205');

      // Redis Hash was read
      expect(redis.hgetall).toHaveBeenCalledWith('attempt:attempt-tv205:answers');

      // All 3 buffered answers were batch-upserted into MongoDB
      expect(repo.upsertAnswersBatch).toHaveBeenCalledWith(
        'attempt-tv205',
        'student-77',
        expect.arrayContaining([
          { questionId: 'q1', selectedOptionId: 'opt-1b' },
          { questionId: 'q2', selectedOptionId: 'opt-2a' },
          { questionId: 'q3', selectedOptionId: 'opt-3c' },
        ]),
      );

      // Grading was performed after flush
      expect(repo.submitInProgress).toHaveBeenCalled();
    });

    it('2. deletes the Redis Hash key after successful flush (reclaim RAM)', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({ q1: 'opt-1a', q2: 'opt-2b' });
      const service = makeService(repo, redis);

      await service.submit('student-77', 'attempt-tv205');

      // Redis Hash must be deleted to free memory
      expect(redis.del).toHaveBeenCalledWith('attempt:attempt-tv205:answers');
    });

    it('3. returns correct result object after flush + grading', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({ q1: 'opt-1b' });
      const service = makeService(repo, redis);

      const result = await service.submit('student-77', 'attempt-tv205');

      expect(result).toMatchObject({
        attempt: expect.objectContaining({ status: AttemptStatus.SUBMITTED }),
        summary: expect.objectContaining({ score: 8 }),
      });
    });

    it('4. skips Redis flush and grades directly when RedisService is not provided', async () => {
      const repo = makeRepo();
      const service = makeService(repo, undefined);

      const result = await service.submit('student-77', 'attempt-tv205');

      // No Redis operations
      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
      // Grading still proceeds
      expect(repo.submitInProgress).toHaveBeenCalled();
      expect(result.attempt.status).toBe(AttemptStatus.SUBMITTED);
    });
  });

  // -------------------------------------------------------------------------
  // 2. submit() idempotency
  // -------------------------------------------------------------------------
  describe('submit() - Idempotency', () => {

    it('5. returns existing result without re-grading when attempt is already SUBMITTED', async () => {
      const repo = makeRepo({ status: AttemptStatus.SUBMITTED, score: 10 });
      // Ensure findById returns SUBMITTED state
      (repo.findById as jest.Mock).mockResolvedValue(
        makeBaseAttempt({ status: AttemptStatus.SUBMITTED, score: 10 }) as any,
      );
      const redis = makeRedisService({ q1: 'opt-1a' });
      const service = makeService(repo, redis);

      const result = await service.submit('student-77', 'attempt-tv205');

      // No flush or re-grading on idempotent submit
      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
      expect(repo.submitInProgress).not.toHaveBeenCalled();
      expect(result.attempt.status).toBe(AttemptStatus.SUBMITTED);
    });

    it('6. rejects with ConflictException when attempt is CANCELLED', async () => {
      const repo = makeRepo();
      (repo.findById as jest.Mock).mockResolvedValue(
        makeBaseAttempt({ status: AttemptStatus.CANCELLED }) as any,
      );
      const redis = makeRedisService({});
      const service = makeService(repo, redis);

      await expect(service.submit('student-77', 'attempt-tv205')).rejects.toMatchObject({
        constructor: ConflictException,
        message: 'Cancelled attempts cannot be submitted',
      });

      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // 3. Graceful fallback scenarios
  // -------------------------------------------------------------------------
  describe('flushAnswerBuffer() - Graceful Fallback', () => {

    it('7. continues gracefully when Redis is unreachable during flush (fallback: grade with existing MongoDB data)', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({}, { hgetallThrows: true });
      const service = makeService(repo, redis);

      // Should not throw — grading proceeds using whatever MongoDB already has
      await expect(service.submit('student-77', 'attempt-tv205')).resolves.toBeDefined();

      // No upsert attempted since hgetall threw
      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
      // Grading still happened
      expect(repo.submitInProgress).toHaveBeenCalled();
    });

    it('8. skips upsert when Redis Hash is empty (no buffered answers to flush)', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({}); // empty hash
      const service = makeService(repo, redis);

      await service.submit('student-77', 'attempt-tv205');

      // hgetall was called but returned empty → no upsert should happen
      expect(redis.hgetall).toHaveBeenCalled();
      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();

      // Redis Hash is still deleted even when buffer is empty (cleanup)
      expect(redis.del).toHaveBeenCalledWith('attempt:attempt-tv205:answers');
    });

    it('9. handles gracefully when attempt becomes inactive during flush (concurrent submission race)', async () => {
      const repo = makeRepo();
      (repo.upsertAnswersBatch as jest.Mock).mockRejectedValue(
        new ConflictException('Attempt is no longer active'),
      );
      const redis = makeRedisService({ q1: 'opt-1a', q2: 'opt-2b' });
      const service = makeService(repo, redis);

      // Should not throw — the race condition is handled gracefully
      await expect(service.submit('student-77', 'attempt-tv205')).resolves.toBeDefined();
    });

    it('10. does not suppress unexpected database errors during flush', async () => {
      const repo = makeRepo();
      (repo.upsertAnswersBatch as jest.Mock).mockRejectedValue(
        new Error('MongoDB: unexpected write error'),
      );
      const redis = makeRedisService({ q1: 'opt-1a' });
      const service = makeService(repo, redis);

      await expect(service.submit('student-77', 'attempt-tv205')).rejects.toThrow(
        'MongoDB: unexpected write error',
      );
    });

    it('11. del failure is non-fatal — grading result is still returned normally', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({ q1: 'opt-1a' }, { delThrows: true });
      const service = makeService(repo, redis);

      // del throws but submit should still succeed
      const result = await service.submit('student-77', 'attempt-tv205');
      expect(result.attempt.status).toBe(AttemptStatus.SUBMITTED);
    });
  });

  // -------------------------------------------------------------------------
  // 4. finalizeExpiredAttempt() also flushes buffer (auto-expire path)
  // -------------------------------------------------------------------------
  describe('finalizeExpiredAttempt() - Flush before auto-expire grading', () => {

    it('12. flushes Redis Hash before grading on auto-expiry (TIME_EXPIRED path)', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({
        q1: 'opt-1b',
        q2: 'opt-2a',
      });
      const service = makeService(repo, redis);

      const expiredAttempt = makeBaseAttempt({
        deadlineAt: new Date(Date.now() - 1000), // already past deadline
      }) as any;

      await service.finalizeExpiredAttempt(expiredAttempt);

      // Buffer was flushed before grading
      expect(redis.hgetall).toHaveBeenCalledWith('attempt:attempt-tv205:answers');
      expect(repo.upsertAnswersBatch).toHaveBeenCalledWith(
        'attempt-tv205',
        'student-77',
        expect.arrayContaining([
          { questionId: 'q1', selectedOptionId: 'opt-1b' },
          { questionId: 'q2', selectedOptionId: 'opt-2a' },
        ]),
      );

      // Grading finalizes with TIME_EXPIRED reason
      expect(repo.submitInProgress).toHaveBeenCalled();
    });

    it('13. auto-expiry flush is also resilient to Redis errors', async () => {
      const repo = makeRepo();
      const redis = makeRedisService({}, { hgetallThrows: true });
      const service = makeService(repo, redis);

      const expiredAttempt = makeBaseAttempt({
        deadlineAt: new Date(Date.now() - 500),
      }) as any;

      await expect(service.finalizeExpiredAttempt(expiredAttempt)).resolves.toBeDefined();
      expect(repo.submitInProgress).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // 5. flushAnswerBuffer() unit tests
  // -------------------------------------------------------------------------
  describe('flushAnswerBuffer() - Direct unit tests', () => {

    it('14. is a no-op when RedisService is not injected', async () => {
      const repo = makeRepo();
      const service = makeService(repo, undefined);

      await expect(
        service.flushAnswerBuffer('attempt-tv205', 'student-77'),
      ).resolves.toBeUndefined();

      expect(repo.upsertAnswersBatch).not.toHaveBeenCalled();
    });
  });
});
