import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  forwardRef,
} from '@nestjs/common';
import {
  Attempt,
  AttemptStatus,
  ExamStatus,
  Prisma,
  Role,
} from '@prisma/client';
import { ExamLeaderboardService } from '../exams/materialized-views/exam-leaderboard.service';
import { RecordViolationDto } from './dto/record-violation.dto';
import { AttemptsRepository } from './attempts.repository';
import { AttemptAnswerBuffer } from './attempt-answer-buffer.service';
import { AttemptExpiryService } from './attempt-expiry.service';
import {
  MAX_SCORE,
  buildResultReview,
  buildSessionPaper,
  calculateAttemptScore,
  resolveSelectionToOptionIds,
} from './attempt-paper';
import { ClassroomsService } from '../classrooms/classrooms.service';
import { ExamCacheService } from '../exams/exam-cache.service';
import { ExamProctorService } from '../proctoring/exam-proctor.service';

export { MAX_SCORE };

type ExamInfo = {
  id: string;
  title: string;
  instructions: string | null;
  durationMinutes: number;
  enableProctoring?: boolean;
  maxViolations?: number;
};

type OwnedAttempt = NonNullable<
  Awaited<ReturnType<AttemptsRepository['findById']>>
>;

@Injectable()
export class AttemptsService {
  private readonly logger = new Logger(AttemptsService.name);

  constructor(
    private readonly repo: AttemptsRepository,
    @Optional()
    private readonly leaderboardService?: ExamLeaderboardService,
    @Optional()
    @Inject(forwardRef(() => AttemptExpiryService))
    private readonly attemptExpiry?: AttemptExpiryService,
    @Optional()
    private readonly answerBuffer?: AttemptAnswerBuffer,
    @Optional()
    private readonly examCache?: ExamCacheService,
    @Optional()
    private readonly classroomsService?: ClassroomsService,
    @Optional()
    @Inject(forwardRef(() => ExamProctorService))
    private readonly proctorService?: ExamProctorService,
  ) {}

  async start(
    userId: string,
    examId: string,
    userRole?: Role,
    accessCode?: string,
  ): Promise<
    { resumed: boolean } &
      Awaited<ReturnType<AttemptsService['buildSession']>>
  > {
    const exam = await this.repo.findExamForStart(examId);
    if (!exam || exam.status === ExamStatus.DRAFT) {
      throw new NotFoundException('Exam not found');
    }

    if (exam.classroomId) {
      const isMember = this.classroomsService
        ? await this.classroomsService.isMember(exam.classroomId, userId)
        : false;
      const isOwner = exam.managerId === userId;
      let isAdmin = false;
      if (!isMember && !isOwner) {
        if (userRole !== undefined) {
          isAdmin = userRole === Role.ADMIN;
        } else {
          isAdmin = await this.repo.isUserAdmin(userId);
        }
      }
      if (!isMember && !isOwner && !isAdmin) {
        throw new ForbiddenException(
          'Đề thi này chỉ dành cho học sinh trong lớp',
        );
      }
    }
    const existing = await this.repo.findInProgress(userId, examId);
    if (existing) {
      if (existing.deadlineAt.getTime() > Date.now()) {
        await this.answerBuffer?.setAttemptMeta?.(existing);
        return { resumed: true, ...(await this.buildSession(existing, exam)) };
      }
      await this.finalize(existing);
    }

    if (exam.status !== ExamStatus.PUBLISHED) {
      throw new ConflictException('Exam is closed');
    }

    if (exam.opensAt && Date.now() < exam.opensAt.getTime()) {
      throw new ConflictException('Exam is not open yet');
    }

    if (exam.closesAt && Date.now() >= exam.closesAt.getTime()) {
      throw new ConflictException('Exam is closed');
    }

    if (exam.accessCode && exam.accessCode.trim().length > 0) {
      const providedCode = (accessCode ?? '').trim();
      if (!providedCode || providedCode !== exam.accessCode.trim()) {
        throw new ForbiddenException('Invalid or missing exam access code');
      }
    }

    const maxAttempts = exam.maxAttempts ?? 1;
    const submittedCount = await this.repo.countSubmitted(userId, examId);
    if (submittedCount >= maxAttempts) {
      throw new ConflictException(
        `Maximum attempts reached (${submittedCount}/${maxAttempts})`,
      );
    }

    const totalQuestions = exam._count.questions;
    if (totalQuestions === 0) {
      throw new ConflictException('Exam has no questions');
    }

    let deadlineAt = new Date(Date.now() + exam.durationMinutes * 60_000);
    if (exam.closesAt && exam.closesAt.getTime() < deadlineAt.getTime()) {
      deadlineAt = exam.closesAt;
    }

    const { attempt, resumed } = await this.repo.createOrResume({
      userId,
      examId,
      totalQuestions,
      deadlineAt,
    });
    if (resumed && attempt.deadlineAt.getTime() <= Date.now()) {
      await this.finalize(attempt);
      return this.start(userId, examId, userRole, accessCode);
    }

    if (!resumed) {
      await this.examCache?.invalidateUserAttemptStats?.(userId);
      await this.attemptExpiry?.scheduleExpiry(
        attempt.id,
        attempt.examId,
        attempt.deadlineAt,
      );
      this.triggerStatsRecalculation(attempt.examId);
    }
    await this.answerBuffer?.setAttemptMeta?.(attempt);

    return { resumed, ...(await this.buildSession(attempt, exam)) };
  }

  async saveAnswer(
    userId: string,
    attemptId: string,
    questionId: string,
    selection: number | number[],
  ) {
    let attempt = await this.answerBuffer?.getAttemptMeta?.(attemptId);
    if (attempt) {
      if (attempt.userId !== userId) {
        throw new NotFoundException('Attempt not found');
      }
    } else {
      const dbAttempt = await this.getOwnedAttempt(userId, attemptId);
      attempt = dbAttempt;
      if (
        dbAttempt.status === AttemptStatus.IN_PROGRESS &&
        dbAttempt.deadlineAt.getTime() > Date.now()
      ) {
        await this.answerBuffer?.setAttemptMeta?.(dbAttempt);
      }
    }

    if (attempt.status !== AttemptStatus.IN_PROGRESS) {
      throw new ConflictException('Attempt is no longer in progress');
    }
    if (attempt.deadlineAt.getTime() <= Date.now()) {
      throw new ConflictException('Time is over for this attempt');
    }

    const cachedExam = await this.examCache?.getStudentExam?.(attempt.examId);
    const cachedQuestion = cachedExam?.questions?.find(
      (item) => item.id === questionId,
    );
    const question =
      cachedQuestion ??
      (await this.repo.findQuestionInExam(attempt.examId, questionId));
    if (!question) throw new NotFoundException('Question not found in exam');

    const { selectedOptionIds, selectedOptionIndices, isMulti } =
      resolveSelectionToOptionIds(
        question,
        selection,
        attempt.shuffledMapping,
      );

    const selectedOptionId = selectedOptionIds[0];
    const selectedOptionIndex = selectedOptionIndices[0];

    if (this.answerBuffer) {
      const saved = await this.answerBuffer.save({
        attemptId,
        userId,
        questionId,
        selectedOptionIds,
        isMulti,
      });
      return {
        questionId: saved.questionId,
        selectedOptionIndex,
        selectedOptionIndices,
        savedAt: saved.savedAt,
      };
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
      selectedOptionIndex,
      selectedOptionIndices,
      savedAt: answer.updatedAt,
    };
  }

  async submit(userId: string, attemptId: string) {
    const attempt = await this.getOwnedAttempt(userId, attemptId);
    if (attempt.status === AttemptStatus.CANCELLED) {
      throw new ConflictException('Cancelled attempts cannot be submitted');
    }
    if (attempt.status === AttemptStatus.SUBMITTED) {
      return this.buildResult(attempt);
    }

    const submitted = await this.finalize(attempt);
    return this.buildResult(submitted);
  }

  async cancel(userId: string, attemptId: string) {
    const attempt = await this.getOwnedAttempt(userId, attemptId);
    if (attempt.status !== AttemptStatus.IN_PROGRESS) {
      throw new ConflictException('Only in-progress attempts can be cancelled');
    }
    if (attempt.deadlineAt.getTime() <= Date.now()) {
      throw new ConflictException('Time is over for this attempt');
    }
    const cancelled = await this.repo.cancelInProgress(attemptId, userId);
    if (cancelled === 0) {
      throw new ConflictException('Attempt was already submitted or cancelled');
    }
    await this.answerBuffer?.invalidateAttemptMeta?.(attemptId);
    await this.examCache?.invalidateUserAttemptStats?.(userId);
    await this.attemptExpiry?.cancelExpiry(attemptId);
    this.triggerStatsRecalculation(attempt.examId);
  }

  async getResult(userId: string, attemptId: string) {
    let attempt = await this.getOwnedAttempt(userId, attemptId);
    if (attempt.status === AttemptStatus.CANCELLED) {
      throw new ConflictException('Cancelled attempts have no graded result');
    }
    if (attempt.status === AttemptStatus.IN_PROGRESS) {
      if (attempt.deadlineAt.getTime() > Date.now()) {
        throw new ConflictException('Attempt has not been submitted yet');
      }
      attempt = await this.finalize(attempt);
    }
    return this.buildResult(attempt);
  }

  /** Finalize a single expired attempt (used by the expiry module). */
  async finalizeExpiredAttempt(attempt: Attempt) {
    return this.finalize(attempt, 'TIME_EXPIRED');
  }

  async getHistory(
    userId: string,
    query: {
      page: number;
      limit: number;
      examId?: string;
      status?: AttemptStatus;
    },
  ) {
    const page = Math.max(1, query.page);
    const limit = Math.min(Math.max(1, query.limit), 50);
    const where: Prisma.AttemptWhereInput = {
      userId,
      ...(query.examId && { examId: query.examId }),
      ...(query.status && { status: query.status }),
    };

    const { items, total } = await this.repo.history(
      where,
      (page - 1) * limit,
      limit,
    );
    const now = Date.now();
    return {
      items: items.map((a) => ({
        ...a,
        maxScore: MAX_SCORE,
        expired:
          a.status === AttemptStatus.IN_PROGRESS &&
          a.deadlineAt.getTime() <= now,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  private async getOwnedAttempt(userId: string, attemptId: string) {
    const attempt = await this.repo.findById(attemptId);
    if (!attempt || attempt.userId !== userId) {
      throw new NotFoundException('Attempt not found');
    }
    return attempt;
  }

  private async buildSession(attempt: Attempt, exam: ExamInfo) {
    const cachedQuestions = this.examCache
      ? (await this.examCache.getStudentQuestions?.(attempt.examId)) ?? null
      : null;
    const [questions, dbAnswers] = await Promise.all([
      cachedQuestions ?? this.repo.listQuestions(attempt.examId),
      this.repo.listAnswers(attempt.id),
    ]);

    const answers = this.answerBuffer
      ? await this.answerBuffer.overlaySessionAnswers(
          attempt.id,
          dbAnswers,
          questions,
        )
      : dbAnswers;

    const paper = buildSessionPaper(questions, answers, attempt.shuffledMapping);

    return {
      attempt: {
        id: attempt.id,
        examId: attempt.examId,
        status: attempt.status,
        startedAt: attempt.startedAt,
        deadlineAt: attempt.deadlineAt,
        totalQuestions: attempt.totalQuestions,
        violationCount: attempt.violationCount,
        terminatedReason: attempt.terminatedReason,
      },
      exam: {
        id: exam.id,
        title: exam.title,
        instructions: exam.instructions,
        durationMinutes: exam.durationMinutes,
        enableProctoring: exam.enableProctoring ?? true,
        maxViolations: exam.maxViolations ?? 3,
      },
      questions: paper.questions,
      answers: paper.answers,
    };
  }

  private async finalize(attempt: Attempt, terminatedReason?: string) {
    await this.answerBuffer?.invalidateAttemptMeta?.(attempt.id);
    await this.answerBuffer?.flush(attempt.id, attempt.userId);

    const finalized = await this.repo.submitInProgress(
      attempt.id,
      attempt.userId,
      (questions, answers, current) => {
        const { score, correctCount, incorrectCount } = calculateAttemptScore(
          questions,
          answers,
          current.totalQuestions,
        );
        const now = new Date();
        const reason =
          terminatedReason ??
          (now > current.deadlineAt ? 'TIME_EXPIRED' : 'NORMAL_SUBMIT');
        return {
          submittedAt:
            reason === 'TIME_EXPIRED' || now > current.deadlineAt
              ? current.deadlineAt
              : now,
          correctCount,
          incorrectCount,
          score,
          terminatedReason: reason,
        };
      },
    );

    await this.examCache?.invalidateUserAttemptStats?.(attempt.userId);
    await this.attemptExpiry?.cancelExpiry(finalized.id);
    this.triggerLeaderboardUpdate(finalized);
    this.proctorService?.notifyAttemptSubmitted({
      examId: finalized.examId,
      attemptId: finalized.id,
      userId: finalized.userId,
      terminatedReason: finalized.terminatedReason,
      submittedAt: finalized.submittedAt,
      score: finalized.score,
    });

    return finalized;
  }

  private triggerStatsRecalculation(examId: string): void {
    const leaderboardService = this.leaderboardService;
    if (
      !leaderboardService ||
      typeof leaderboardService.scheduleSummaryStatsRecalculation !== 'function'
    ) {
      return;
    }

    (async () => {
      try {
        await leaderboardService.scheduleSummaryStatsRecalculation(examId);
      } catch (error) {
        this.logger.warn(
          `Failed to schedule summary stats recalculation for exam ${examId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })().catch(() => undefined);
  }

  private triggerLeaderboardUpdate(attempt: Attempt): void {
    const leaderboardService = this.leaderboardService;
    if (
      !leaderboardService ||
      attempt.score === null ||
      attempt.score === undefined
    ) {
      return;
    }

    (async () => {
      try {
        await leaderboardService.updateLeaderboardOnSubmission(attempt);
      } catch (error) {
        this.logger.error(
          `Failed to update leaderboard or summary stats for attempt ${attempt.id}: ${error instanceof Error ? error.message : String(error)}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    })().catch((unhandled) => {
      this.logger.error(
        `Unhandled error in leaderboard background task for attempt ${attempt.id}: ${unhandled instanceof Error ? unhandled.message : String(unhandled)}`,
        unhandled instanceof Error ? unhandled.stack : undefined,
      );
    });
  }

  private async buildResult(attempt: OwnedAttempt) {
    const [questions, answers] = await Promise.all([
      this.repo.listQuestionsWithKey(attempt.examId),
      this.repo.listAnswers(attempt.id),
    ]);

    const resultQuestions = buildResultReview(
      questions,
      answers,
      attempt.shuffledMapping,
    );

    return {
      attempt: {
        id: attempt.id,
        examId: attempt.examId,
        examTitle: attempt.exam.title,
        status: attempt.status,
        startedAt: attempt.startedAt,
        deadlineAt: attempt.deadlineAt,
        submittedAt: attempt.submittedAt,
      },
      summary: {
        score: attempt.score,
        maxScore: MAX_SCORE,
        totalQuestions: attempt.totalQuestions,
        violationCount: attempt.violationCount,
        terminatedReason: attempt.terminatedReason,
        correctCount: attempt.correctCount,
        incorrectCount: attempt.incorrectCount,
        unansweredCount: attempt.totalQuestions - answers.length,
      },
      questions: resultQuestions,
    };
  }

  async recordViolation(
    userId: string,
    attemptId: string,
    dto: RecordViolationDto,
  ) {
    const res = await this.repo.recordViolation(
      attemptId,
      userId,
      dto.type,
      dto.detail,
    );

    let submitted = false;
    let result: any = null;
    const attempt =
      res.shouldTerminate || this.proctorService
        ? await this.repo.findById(attemptId)
        : null;
    if (res.shouldTerminate) {
      if (attempt) {
        const finalized =
          attempt.status === AttemptStatus.IN_PROGRESS
            ? await this.finalize(attempt, 'EXCEEDED_VIOLATIONS')
            : attempt;
        if (finalized) {
          submitted = finalized.status === AttemptStatus.SUBMITTED;
          result = await this.buildResult(finalized);
        }
      }
    }

    if (attempt && this.proctorService) {
      this.proctorService.notifyViolation({
        id: res.violation.id,
        attemptId,
        examId: attempt.examId,
        userId,
        type: res.violation.type,
        detail: res.violation.detail ?? null,
        violationCount: res.violationCount,
        maxViolations: res.maxViolations,
        terminated: res.shouldTerminate,
        createdAt: res.violation.createdAt.toISOString(),
      });
    }

    return {
      violation: res.violation,
      violationCount: res.violationCount,
      maxViolations: res.maxViolations,
      terminated: res.shouldTerminate,
      submitted,
      result,
    };
  }

  async getViolations(userId: string, role: Role, attemptId: string) {
    if (role === Role.STUDENT) {
      await this.getOwnedAttempt(userId, attemptId);
    } else {
      const attempt = await this.repo.findById(attemptId);
      if (!attempt) {
        throw new NotFoundException('Attempt not found');
      }

      if (role === Role.EXAM_MANAGER) {
        if (attempt.exam.managerId !== userId) {
          throw new ForbiddenException(
            'Bạn không sở hữu đề thi của lượt làm bài này',
          );
        }
      }
    }

    const violations = await this.repo.findViolations(attemptId);
    return {
      attemptId,
      violations,
    };
  }
}
