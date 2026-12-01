import { AttemptStatus } from '@prisma/client';
import { ExamLeaderboardService } from '../exams/materialized-views/exam-leaderboard.service';
import { AttemptsService } from './attempts.service';
import { AttemptsRepository } from './attempts.repository';

describe('AttemptsService - Grading & Leaderboard Integration', () => {
  let mockRepo: any;
  let mockLeaderboardService: any;
  let mockAttempt: any;

  beforeEach(() => {
    mockAttempt = {
      id: 'attempt-1',
      userId: 'user-1',
      examId: 'exam-1',
      status: AttemptStatus.IN_PROGRESS,
      startedAt: new Date(Date.now() - 300_000),
      deadlineAt: new Date(Date.now() + 60_000),
      totalQuestions: 1,
      exam: { id: 'exam-1', title: 'Test Exam', maxViolations: 3 },
    };

    mockRepo = {
      findById: jest.fn().mockResolvedValue(mockAttempt),
      submitInProgress: jest.fn().mockImplementation(
        async (
          _attemptId: string,
          _userId: string,
          grader: (questions: any[], answers: any[], current: any) => any,
        ) => {
          const questions = [
            {
              id: 'q1',
              options: [
                { id: 'opt1', isCorrect: true },
                { id: 'opt2', isCorrect: false },
              ],
            },
          ];
          const answers = [{ questionId: 'q1', selectedOptionId: 'opt1' }];
          const gradeResult = grader(questions, answers, mockAttempt);
          return {
            ...mockAttempt,
            ...gradeResult,
            status: AttemptStatus.SUBMITTED,
          };
        },
      ),
      listQuestionsWithKey: jest.fn().mockResolvedValue([]),
      listAnswers: jest.fn().mockResolvedValue([]),
    };

    mockLeaderboardService = {
      updateLeaderboardOnSubmission: jest.fn().mockResolvedValue({}),
      recalculateSummaryStats: jest.fn().mockResolvedValue({}),
    };
  });

  it('grades submission via in-process attempt-paper and updates leaderboard', async () => {
    const service = new AttemptsService(
      mockRepo as unknown as AttemptsRepository,
      mockLeaderboardService as unknown as ExamLeaderboardService,
    );

    const result = await service.submit('user-1', 'attempt-1');

    expect(result.attempt.status).toBe(AttemptStatus.SUBMITTED);
    expect(result.summary.score).toBe(10);
    expect(result.summary.correctCount).toBe(1);
    expect(result.summary.incorrectCount).toBe(0);
    expect(result.summary.terminatedReason).toBe('NORMAL_SUBMIT');
    expect(
      mockLeaderboardService.updateLeaderboardOnSubmission,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'attempt-1',
        examId: 'exam-1',
        userId: 'user-1',
        status: AttemptStatus.SUBMITTED,
      }),
    );

    await new Promise((resolve) => setImmediate(resolve));
    expect(
      mockLeaderboardService.recalculateSummaryStats,
    ).not.toHaveBeenCalled();
  });

  it('successfully completes submission even when ExamLeaderboardService throws or rejects', async () => {
    mockLeaderboardService.updateLeaderboardOnSubmission.mockRejectedValue(
      new Error('Leaderboard service database error'),
    );
    mockLeaderboardService.recalculateSummaryStats.mockRejectedValue(
      new Error('Summary stats calculation error'),
    );

    const service = new AttemptsService(
      mockRepo as unknown as AttemptsRepository,
      mockLeaderboardService as unknown as ExamLeaderboardService,
    );

    const result = await service.submit('user-1', 'attempt-1');

    expect(result.attempt.status).toBe(AttemptStatus.SUBMITTED);
    expect(
      mockLeaderboardService.updateLeaderboardOnSubmission,
    ).toHaveBeenCalled();
  });

  it('triggers leaderboard update when finalizing an expired attempt', async () => {
    const service = new AttemptsService(
      mockRepo as unknown as AttemptsRepository,
      mockLeaderboardService as unknown as ExamLeaderboardService,
    );

    const finalized = await service.finalizeExpiredAttempt(mockAttempt);

    expect(finalized.status).toBe(AttemptStatus.SUBMITTED);
    expect(
      mockLeaderboardService.updateLeaderboardOnSubmission,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'attempt-1',
        examId: 'exam-1',
        userId: 'user-1',
      }),
    );
  });

  it('successfully finalizes expired attempt even when ExamLeaderboardService rejects', async () => {
    mockLeaderboardService.updateLeaderboardOnSubmission.mockRejectedValue(
      new Error('Async error during expiration finalization'),
    );

    const service = new AttemptsService(
      mockRepo as unknown as AttemptsRepository,
      mockLeaderboardService as unknown as ExamLeaderboardService,
    );

    const finalized = await service.finalizeExpiredAttempt(mockAttempt);

    expect(finalized.status).toBe(AttemptStatus.SUBMITTED);
  });
});
