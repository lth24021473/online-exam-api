import { ExamStatus, Role } from '@prisma/client';
import { ExamsService } from './exams.service';
import { ExamsRepository } from './exams.repository';
import { CachedExamView, ExamCacheService } from './exam-cache.service';

const STUDENT_ID = '507f1f77bcf86cd799439011';
const MANAGER_ID = '507f1f77bcf86cd799439012';

const baseExam = {
  id: 'exam-1',
  title: 'Cloud Final',
  description: null,
  instructions: 'Read carefully',
  durationMinutes: 60,
  maxAttempts: 1,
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
      content: '2 + 2 = ?',
      position: 1,
      options: [
        {
          id: 'o1',
          questionId: 'q1',
          content: '3',
          position: 0,
          isCorrect: false,
        },
        {
          id: 'o2',
          questionId: 'q1',
          content: '4',
          position: 1,
          isCorrect: true,
        },
      ],
    },
  ],
};

function createCache() {
  let student: CachedExamView | null = null;
  let grading: CachedExamView | null = null;
  return {
    student,
    grading,
    getStudentExam: jest.fn(async () => student),
    getGradingExam: jest.fn(async () => grading),
    setStudentExam: jest.fn(async (_id: string, view: CachedExamView) => {
      student = view;
    }),
    setGradingExam: jest.fn(async (_id: string, view: CachedExamView) => {
      grading = view;
    }),
    invalidate: jest.fn().mockResolvedValue(undefined),
    getStudentQuestions: jest.fn(async () => student?.questions ?? null),
  };
}

function createRepo(exam: any = baseExam) {
  return {
    findById: jest.fn().mockResolvedValue(exam),
    isClassroomMember: jest.fn().mockResolvedValue(true),
    update: jest.fn().mockResolvedValue(exam),
    publish: jest.fn().mockResolvedValue(exam),
    close: jest.fn().mockResolvedValue(exam),
    reopen: jest.fn().mockResolvedValue(exam),
    delete: jest.fn().mockResolvedValue(exam),
  };
}

describe('ExamsService exam cache (TV1-04)', () => {
  it('serves the student view from exam:student and never caches the answer key', async () => {
    const cache = createCache();
    const repo = createRepo();
    const service = new ExamsService(
      repo as unknown as ExamsRepository,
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
    expect(repo.findById).toHaveBeenCalledTimes(1);
  });

  it('serves the grading view with isCorrect to managers', async () => {
    const cache = createCache();
    const repo = createRepo();
    const service = new ExamsService(
      repo as unknown as ExamsRepository,
      cache as unknown as ExamCacheService,
    );

    const exam = await service.findOne('exam-1', MANAGER_ID, Role.EXAM_MANAGER);

    expect(exam.questions[0].options[1]).toMatchObject({
      isCorrect: true,
    });
    expect(cache.setGradingExam).toHaveBeenCalledTimes(1);
    expect(cache.setStudentExam).not.toHaveBeenCalled();
  });

  it('does not let a student read the grading cache', async () => {
    const cache = createCache();
    // Simulate a manager having filled the grading cache; the student key is
    // still empty, so the student must be served the sanitized view.
    await cache.setGradingExam('exam-1', {} as CachedExamView);
    const repo = createRepo();
    const service = new ExamsService(
      repo as unknown as ExamsRepository,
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
    const repo = createRepo({ ...baseExam, status });
    const service = new ExamsService(
      repo as unknown as ExamsRepository,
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
    const repo = createRepo();
    const service = new ExamsService(
      repo as unknown as ExamsRepository,
      cache as unknown as ExamCacheService,
    );

    await service.remove('exam-1', MANAGER_ID, Role.EXAM_MANAGER);

    expect(cache.invalidate).toHaveBeenCalledWith('exam-1');
  });
});
