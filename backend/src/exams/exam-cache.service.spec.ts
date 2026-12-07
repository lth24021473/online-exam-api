import { Logger } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';
import {
  CachedExamView,
  EXAM_CACHE_TTL_SECONDS,
  ExamCacheService,
} from './exam-cache.service';

const view: CachedExamView = {
  exam: {
    id: 'exam-1',
    title: 'Cloud Final',
    description: null,
    instructions: null,
    durationMinutes: 60,
    maxAttempts: 1,
    enableProctoring: true,
    maxViolations: 3,
    status: 'PUBLISHED',
    managerId: 'manager-1',
    classroomId: null,
    opensAt: null,
    closesAt: new Date('2026-12-01T00:00:00.000Z'),
    publishedAt: new Date('2026-11-01T00:00:00.000Z'),
    closedAt: null,
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    updatedAt: new Date('2026-11-01T00:00:00.000Z'),
  },
  questions: [
    {
      id: 'q1',
      content: '2 + 2 = ?',
      position: 1,
      options: [
        { id: 'o1', content: '3', position: 0 },
        { id: 'o2', content: '4', position: 1 },
      ],
    },
  ],
};

function createRedis(overrides: Partial<Record<string, jest.Mock>> = {}) {
  return {
    isConfigured: jest.fn(() => true),
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(1),
    ...overrides,
  } as unknown as RedisService & {
    get: jest.Mock;
    set: jest.Mock;
    del: jest.Mock;
  };
}

describe('ExamCacheService', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('writes the student and grading views to their own keys with a TTL', async () => {
    const redis = createRedis();
    const service = new ExamCacheService(redis);

    await service.setStudentExam('exam-1', view);
    await service.setGradingExam('exam-1', view);

    expect(redis.set).toHaveBeenNthCalledWith(
      1,
      'exam:student:exam-1',
      JSON.stringify(view),
      EXAM_CACHE_TTL_SECONDS,
    );
    expect(redis.set).toHaveBeenNthCalledWith(
      2,
      'exam:grading:exam-1',
      JSON.stringify(view),
      EXAM_CACHE_TTL_SECONDS,
    );
    expect(EXAM_CACHE_TTL_SECONDS).toBe(900);
  });

  it('rehydrates Dates from JSON and exposes student questions', async () => {
    const redis = createRedis({
      get: jest.fn().mockResolvedValue(JSON.stringify(view)),
    });
    const service = new ExamCacheService(redis);

    const cached = await service.getStudentExam('exam-1');

    expect(cached?.exam.closesAt).toBeInstanceOf(Date);
    expect(cached?.exam.createdAt).toEqual(view.exam.createdAt);
    await expect(service.getStudentQuestions('exam-1')).resolves.toEqual(
      view.questions,
    );
  });

  it('returns null for a miss, corrupt payload or unconfigured Redis', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const miss = new ExamCacheService(createRedis());
    await expect(miss.getGradingExam('exam-1')).resolves.toBeNull();
    await expect(miss.getStudentQuestions('exam-1')).resolves.toBeNull();

    const corrupt = new ExamCacheService(
      createRedis({ get: jest.fn().mockResolvedValue('not-json') }),
    );
    await expect(corrupt.getStudentExam('exam-1')).resolves.toBeNull();

    const unconfigured = new ExamCacheService(undefined);
    await expect(unconfigured.getStudentExam('exam-1')).resolves.toBeNull();
    await expect(unconfigured.setStudentExam('exam-1', view)).resolves.toBeUndefined();
    await expect(unconfigured.invalidate('exam-1')).resolves.toBeUndefined();
  });

  it('invalidates both views and public exam list at once', async () => {
    const redis = createRedis();
    const service = new ExamCacheService(redis);

    await service.invalidate('exam-1');

    expect(redis.del).toHaveBeenCalledWith([
      'exam:student:exam-1',
      'exam:grading:exam-1',
      'exam:published:public',
    ]);
  });

  it('degrades to a cache miss when Redis throws', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const service = new ExamCacheService(
      createRedis({ get: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) }),
    );

    await expect(service.getStudentExam('exam-1')).resolves.toBeNull();
  });

  it('caches and rehydrates public published exam list without leaking accessCode', async () => {
    let stored: string | null = null;
    const redis = createRedis({
      set: jest.fn(async (_k: string, val: string) => {
        stored = val;
        return 'OK';
      }),
      get: jest.fn(async () => stored),
    });
    const service = new ExamCacheService(redis);

    await service.setPublicPublishedExams([
      {
        ...view.exam,
        accessCode: 'SECRET123',
        _count: { questions: 20 },
      },
    ]);

    expect(stored).toContain('"requiresAccessCode":true');
    expect(stored).not.toContain('SECRET123');

    const loaded = await service.getPublicPublishedExams();
    expect(loaded).toHaveLength(1);
    expect(loaded?.[0].publishedAt).toBeInstanceOf(Date);
    expect(loaded?.[0].requiresAccessCode).toBe(true);
    expect(loaded?.[0]._count.questions).toBe(20);
  });

  it('caches student attempt stats and recomputes active status against current time', async () => {
    let stored: string | null = null;
    const redis = createRedis({
      set: jest.fn(async (_k: string, val: string) => {
        stored = val;
        return 'OK';
      }),
      get: jest.fn(async () => stored),
    });
    const service = new ExamCacheService(redis);

    const futureDeadline = Date.now() + 60_000;
    const pastDeadline = Date.now() - 10_000;
    await service.setUserAttemptStats('student-1', {
      'exam-active': { attemptsUsed: 0, activeDeadlineAt: futureDeadline },
      'exam-expired': { attemptsUsed: 1, activeDeadlineAt: pastDeadline },
    });

    const stats = await service.getUserAttemptStats('student-1');
    expect(stats?.get('exam-active')).toEqual({
      attemptsUsed: 0,
      hasActiveAttempt: true,
    });
    expect(stats?.get('exam-expired')).toEqual({
      attemptsUsed: 1,
      hasActiveAttempt: false,
    });

    await service.invalidateUserAttemptStats('student-1');
    expect(redis.del).toHaveBeenCalledWith('user:exam-stats:student-1');
  });
});
