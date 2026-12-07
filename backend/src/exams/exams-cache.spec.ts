import { ExamStatus, QuestionType, Role } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { CachedExamView, ExamCacheService } from './exam-cache.service';
import { ExamsService } from './exams.service';

const STUDENT_ID = '507f1f77bcf86cd799439011';
const MANAGER_ID = '507f1f77bcf86cd799439012';

const baseExam = {
  id: 'exam-1',
  title: 'Cloud Final',
  description: null,
  instructions: 'Read carefully',
  durationMinutes: 60,
  maxAttempts: 1,
  accessCode: null,
  enableProctoring: true,
  maxViolations: 3,
  status: ExamStatus.PUBLISHED,
  managerId: MANAGER_ID,
  classroomId: null,
  opensAt: null,
  closesAt: null,
  publishedAt: new Date('2026-11-01T00:00:00Z'),
  closedAt: null,
  createdAt: new Date('2026-10-01T00:00:00Z'),
  updatedAt: new Date('2026-11-01T00:00:00Z'),
  questions: [
    {
      id: 'q1',
      examId: 'exam-1',
      type: QuestionType.SINGLE_CHOICE,
      content: '2 + 2 = ?',
      position: 1,
      options: [
        { id: 'o1', questionId: 'q1', content: '3', position: 0, isCorrect: false },
        { id: 'o2', questionId: 'q1', content: '4', position: 1, isCorrect: true },
      ],
    },
  ],
};

function createCache() {
  let student: CachedExamView | null = null;
  let grading: CachedExamView | null = null;
  let publicList: any[] | null = null;
  let userStats: Map<string, { attemptsUsed: number; hasActiveAttempt: boolean }> | null = null;
  return {
    getStudentExam: jest.fn(async () => student),
    getGradingExam: jest.fn(async () => grading),
    setStudentExam: jest.fn(async (_id: string, view: CachedExamView) => {
      student = view;
    }),
    setGradingExam: jest.fn(async (_id: string, view: CachedExamView) => {
      grading = view;
    }),
    getPublicPublishedExams: jest.fn(async () => publicList),
    setPublicPublishedExams: jest.fn(async (exams: any[]) => {
      publicList = exams;
    }),
    getUserAttemptStats: jest.fn(async () => userStats),
    setUserAttemptStats: jest.fn(async (_userId: string, payload: Record<string, { attemptsUsed: number; activeDeadlineAt: number | null }>) => {
      const now = Date.now();
      const map = new Map<string, { attemptsUsed: number; hasActiveAttempt: boolean }>();
      for (const [examId, entry] of Object.entries(payload)) {
        map.set(examId, {
          attemptsUsed: entry.attemptsUsed,
          hasActiveAttempt: entry.activeDeadlineAt !== null && entry.activeDeadlineAt > now,
        });
      }
      userStats = map;
    }),
    invalidate: jest.fn().mockResolvedValue(undefined),
    getStudentQuestions: jest.fn(async () => student?.questions ?? null),
  };
}

function createPrisma(exam: any = baseExam) {
  const prisma: any = {
    exam: {
      findMany: jest.fn().mockResolvedValue([{ ...exam, _count: { questions: 1 } }]),
      findUnique: jest.fn().mockResolvedValue(exam),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue(exam),
      delete: jest.fn().mockResolvedValue(exam),
    },
    question: {
      findMany: jest.fn().mockResolvedValue(exam.questions),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    option: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) },
    attempt: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    attemptAnswer: {
      count: jest.fn().mockResolvedValue(0),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    classroomMember: { findUnique: jest.fn().mockResolvedValue({ id: 'cm-1' }) },
    $transaction: jest.fn((cb: any) => cb(prisma)),
  };
  return prisma;
}

describe('ExamsService exam cache (TV1-04)', () => {
  it('serves the student view from exam:student and never caches the answer key', async () => {
    const cache = createCache();
    const prisma = createPrisma();
    const service = new ExamsService(
      prisma as unknown as PrismaService,
      cache as unknown as ExamCacheService,
    );

    const first = await service.findOne('exam-1', STUDENT_ID, Role.STUDENT);
    expect(first.questions[0].options[0]).toEqual({
      id: 'o1',
      content: '3',
      position: 0,
    });
    expect(JSON.stringify(cache.setStudentExam.mock.calls[0][1])).not.toContain(
      'isCorrect',
    );

    const second = await service.findOne('exam-1', STUDENT_ID, Role.STUDENT);
    expect(second).toEqual(first);
    expect(prisma.exam.findUnique).toHaveBeenCalledTimes(1);
  });

  it('serves the grading view with isCorrect to managers', async () => {
    const cache = createCache();
    const prisma = createPrisma();
    const service = new ExamsService(
      prisma as unknown as PrismaService,
      cache as unknown as ExamCacheService,
    );

    const exam = await service.findOne('exam-1', MANAGER_ID, Role.EXAM_MANAGER);

    expect(exam.questions[0].options[1]).toMatchObject({ isCorrect: true });
    expect(cache.setGradingExam).toHaveBeenCalledTimes(1);
    expect(cache.setStudentExam).not.toHaveBeenCalled();
  });

  it('does not let a student read the grading cache', async () => {
    const cache = createCache();
    await cache.setGradingExam('exam-1', {} as CachedExamView);
    const prisma = createPrisma();
    const service = new ExamsService(
      prisma as unknown as PrismaService,
      cache as unknown as ExamCacheService,
    );

    const exam = await service.findOne('exam-1', STUDENT_ID, Role.STUDENT);

    expect(cache.getStudentExam).toHaveBeenCalledWith('exam-1');
    expect(cache.getGradingExam).not.toHaveBeenCalled();
    expect(JSON.stringify(exam)).not.toContain('isCorrect');
  });

  it.each([
    ['update', ExamStatus.DRAFT],
    ['close', ExamStatus.PUBLISHED],
    ['publish', ExamStatus.DRAFT],
    ['reopen', ExamStatus.CLOSED],
  ] as const)('invalidates both views after %s', async (operation, status) => {
    const cache = createCache();
    const prisma = createPrisma({ ...baseExam, status });
    const service = new ExamsService(
      prisma as unknown as PrismaService,
      cache as unknown as ExamCacheService,
    );

    if (operation === 'update') {
      await service.update('exam-1', MANAGER_ID, { title: 'Renamed' }, Role.EXAM_MANAGER);
    } else if (operation === 'close') {
      await service.close('exam-1', MANAGER_ID, Role.EXAM_MANAGER);
    } else if (operation === 'publish') {
      await service.publish('exam-1', MANAGER_ID, Role.EXAM_MANAGER);
    } else {
      await service.reopen('exam-1', MANAGER_ID, Role.EXAM_MANAGER);
    }

    expect(cache.invalidate).toHaveBeenCalledWith('exam-1');
  });

  it('invalidates both views after deletion', async () => {
    const cache = createCache();
    const prisma = createPrisma();
    const service = new ExamsService(
      prisma as unknown as PrismaService,
      cache as unknown as ExamCacheService,
    );

    await service.remove('exam-1', MANAGER_ID, Role.EXAM_MANAGER);

    expect(cache.invalidate).toHaveBeenCalledWith('exam-1');
  });

  it('serves student GET /exams from public list cache and student stats cache on warm calls', async () => {
    const cache = createCache();
    const prisma = createPrisma();
    const service = new ExamsService(
      prisma as unknown as PrismaService,
      cache as unknown as ExamCacheService,
    );

    const first = await service.findAll(STUDENT_ID, Role.STUDENT);
    expect(first).toHaveLength(1);
    expect(prisma.exam.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.attempt.findMany).toHaveBeenCalledTimes(1);

    const second = await service.findAll(STUDENT_ID, Role.STUDENT);
    expect(second).toHaveLength(1);
    expect(prisma.exam.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.attempt.findMany).toHaveBeenCalledTimes(1);
  });
});
