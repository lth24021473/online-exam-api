import { AttemptStatus, ExamStatus } from '@prisma/client';
import { AttemptsRepository } from './attempts.repository';
import { AttemptsService } from './attempts.service';
import { AttemptAnswerBuffer } from './attempt-answer-buffer.service';
import { ExamCacheService } from '../exams/exam-cache.service';

describe('AttemptsService session from exam cache (TV1-04)', () => {
  const userId = 'user-1';
  const examId = 'exam-1';
  const attempt = {
    id: 'attempt-1',
    userId,
    examId,
    status: AttemptStatus.IN_PROGRESS,
    startedAt: new Date(),
    deadlineAt: new Date(Date.now() + 30 * 60 * 1000),
    submittedAt: null,
    cancelledAt: null,
    totalQuestions: 1,
    answerVersion: 0,
    violationCount: 0,
    score: null,
    correctCount: null,
    incorrectCount: null,
    terminatedReason: null,
    shuffledMapping: null,
  };

  const examInfo = {
    id: examId,
    title: 'Cloud Final',
    instructions: null,
    durationMinutes: 60,
    status: ExamStatus.PUBLISHED,
    opensAt: null,
    closesAt: null,
    maxAttempts: 1,
    enableProctoring: true,
    maxViolations: 3,
    managerId: 'manager-1',
    classroomId: null,
    _count: { questions: 1 },
  };

  const cachedQuestions = [
    {
      id: 'q1',
      content: 'Cached question',
      position: 1,
      options: [
        { id: 'o1', content: '3', position: 0 },
        { id: 'o2', content: '4', position: 1 },
      ],
    },
  ];

  const dbQuestions = [
    {
      id: 'q1',
      content: 'Database question',
      position: 1,
      options: [
        { id: 'o1', content: '3', position: 0 },
        { id: 'o2', content: '4', position: 1 },
      ],
    },
  ];

  function createService(cached: typeof cachedQuestions | null) {
    const repo = {
      findExamForStart: jest.fn().mockResolvedValue(examInfo),
      findInProgress: jest.fn().mockResolvedValue(attempt),
      listAnswers: jest.fn().mockResolvedValue([]),
      listQuestions: jest.fn().mockResolvedValue(dbQuestions),
    };
    const examCache = {
      getStudentQuestions: jest.fn().mockResolvedValue(cached),
    };
    const service = new AttemptsService(repo as unknown as AttemptsRepository, undefined, undefined, undefined, examCache as unknown as ExamCacheService);
    return { service, repo, examCache };
  }

  it('reads the sanitized student questions from exam:student:{examId}', async () => {
    const { service, repo, examCache } = createService(cachedQuestions);

    const session = await service.start(userId, examId);

    expect(examCache.getStudentQuestions).toHaveBeenCalledWith(examId);
    expect(session.questions[0].content).toBe('Cached question');
    expect(repo.listQuestions).not.toHaveBeenCalled();
  });

  it('falls back to MongoDB when the student view is not cached', async () => {
    const { service, repo } = createService(null);

    const session = await service.start(userId, examId);

    expect(repo.listQuestions).toHaveBeenCalledWith(examId);
    expect(session.questions[0].content).toBe('Database question');
  });

  it('handles saveAnswer with 0 MongoDB reads when attempt meta and exam student cache are warm', async () => {
    const repo = {
      findById: jest.fn(),
      findQuestionInExam: jest.fn(),
    };
    const answerBuffer = {
      getAttemptMeta: jest.fn().mockResolvedValue({
        id: attempt.id,
        userId,
        examId,
        status: AttemptStatus.IN_PROGRESS,
        deadlineAt: attempt.deadlineAt,
        shuffledMapping: null,
      }),
      setAttemptMeta: jest.fn(),
      save: jest.fn().mockResolvedValue({ questionId: 'q1', savedAt: new Date() }),
    };
    const examCache = {
      getStudentExam: jest.fn().mockResolvedValue({
        exam: examInfo,
        questions: cachedQuestions,
      }),
    };
    const service = new AttemptsService(
      repo as unknown as AttemptsRepository,
      undefined,
      undefined,
      answerBuffer as unknown as AttemptAnswerBuffer,
      examCache as unknown as ExamCacheService,
    );

    const res = await service.saveAnswer(userId, attempt.id, 'q1', 1);

    expect(res.selectedOptionIndex).toBe(1);
    expect(repo.findById).not.toHaveBeenCalled();
    expect(repo.findQuestionInExam).not.toHaveBeenCalled();
    expect(answerBuffer.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptId: attempt.id,
        userId,
        questionId: 'q1',
        selectedOptionIds: ['o2'],
      }),
    );
  });
});
