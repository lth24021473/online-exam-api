import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  Attempt,
  AttemptStatus,
  ExamStatus,
  Prisma,
  QuestionType,
  Role,
} from '@prisma/client';
import { ExamLeaderboardService } from '../exams/materialized-views/exam-leaderboard.service';
import { RecordViolationDto } from './dto/record-violation.dto';
import { AttemptsRepository } from './attempts.repository';
import { isShuffledMapping } from './shuffling';
import {
  GRADING_STRATEGY,
  StandardGradingStrategy,
  MAX_SCORE,
} from './grading';
import {
  evaluateQuestionCredit,
  resolveSelectedOptionIds,
} from './grading/standard-grading.strategy';
import type { GradingStrategy } from './grading';
import {
  deserializeBufferedAnswer,
  serializeBufferedAnswer,
} from './answer-save.worker';
import {
  QUEUE_ATTEMPT_EXPIRY,
  QUEUE_ANSWER_SAVE,
  JOB_EXPIRE_ATTEMPT,
  JOB_SAVE_ANSWER,
} from '../queue/queue.constants';
import { RedisService } from '../redis/redis.service';
import { ExamCacheService } from '../exams/exam-cache.service';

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
  private readonly gradingStrategy: GradingStrategy;

  constructor(
    private readonly repo: AttemptsRepository,
    @Optional()
    @Inject(GRADING_STRATEGY)
    gradingStrategy?: GradingStrategy,
    @Optional()
    private readonly leaderboardService?: ExamLeaderboardService,
    @Optional()
    @InjectQueue(QUEUE_ATTEMPT_EXPIRY)
    private readonly attemptExpiryQueue?: Queue,
    @Optional()
    @InjectQueue(QUEUE_ANSWER_SAVE)
    private readonly answerSaveQueue?: Queue,
    @Optional()
    private readonly redisService?: RedisService,
    @Optional()
    private readonly examCache?: ExamCacheService,
  ) {
    this.gradingStrategy = gradingStrategy ?? new StandardGradingStrategy();
  }

  getGradingStrategy(): GradingStrategy {
    return this.gradingStrategy;
  }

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
      const isMember = await this.repo.isClassroomMember(
        exam.classroomId,
        userId,
      );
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
        // Resume the running attempt instead of creating a duplicate.
        return { resumed: true, ...(await this.buildSession(existing, exam)) };
      }
      await this.finalize(existing);
    }

    // Closing an exam prevents new attempts while allowing a student to
    // reload and finish the active attempt they already started.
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

    if (!resumed && this.attemptExpiryQueue) {
      const delay = Math.max(0, attempt.deadlineAt.getTime() - Date.now());
      await this.attemptExpiryQueue.add(
        JOB_EXPIRE_ATTEMPT,
        {
          attemptId: attempt.id,
          examId: attempt.examId,
        },
        {
          delay,
          jobId: `expire-${attempt.id}`,
        },
      );
    }

    return { resumed, ...(await this.buildSession(attempt, exam)) };
  }

  async saveAnswer(
    userId: string,
    attemptId: string,
    questionId: string,
    selection: number | number[],
  ) {
    const attempt = await this.getOwnedAttempt(userId, attemptId);
    if (attempt.status !== AttemptStatus.IN_PROGRESS) {
      throw new ConflictException('Attempt is no longer in progress');
    }
    if (attempt.deadlineAt.getTime() <= Date.now()) {
      throw new ConflictException('Time is over for this attempt');
    }

    const question = await this.repo.findQuestionInExam(
      attempt.examId,
      questionId,
    );
    if (!question) throw new NotFoundException('Question not found in exam');

    const questionType = question.type ?? QuestionType.SINGLE_CHOICE;
    const rawIndices = Array.isArray(selection) ? selection : [selection];
    const selectedOptionIndices = Array.from(new Set(rawIndices));

    if (selectedOptionIndices.length === 0) {
      throw new ConflictException('Selected option does not exist');
    }

    if (
      questionType !== QuestionType.MULTIPLE_CHOICE &&
      selectedOptionIndices.length !== 1
    ) {
      throw new ConflictException(
        'Single-choice question accepts only one selected option',
      );
    }

    const selectedOptionIds: string[] = [];
    if (isShuffledMapping(attempt.shuffledMapping)) {
      const qMap = attempt.shuffledMapping.find(
        (m) => m.questionId === questionId,
      );
      if (!qMap) {
        throw new ConflictException('Selected option does not exist');
      }
      for (const idx of selectedOptionIndices) {
        if (!Number.isInteger(idx) || idx < 0 || idx >= qMap.optionIds.length) {
          throw new ConflictException('Selected option does not exist');
        }
        const optId = qMap.optionIds[idx];
        const optionExists = question.options.some((o) => o.id === optId);
        if (!optionExists) {
          throw new ConflictException('Selected option does not exist');
        }
        selectedOptionIds.push(optId);
      }
    } else {
      for (const idx of selectedOptionIndices) {
        const option = question.options.find((o) => o.position === idx);
        if (!Number.isInteger(idx) || idx < 0 || !option) {
          throw new ConflictException('Selected option does not exist');
        }
        selectedOptionIds.push(option.id);
      }
    }

    const selectedOptionId = selectedOptionIds[0];
    const selectedOptionIndex = selectedOptionIndices[0];
    const isMulti =
      questionType === QuestionType.MULTIPLE_CHOICE ||
      selectedOptionIds.length > 1;
    const savedAt = new Date();

    // TV2-04: Write-Behind Buffer via Redis Hash (< 5ms latency)
    if (this.redisService) {
      try {
        const hashKey = `attempt:${attemptId}:answers`;
        await this.redisService.hset(
          hashKey,
          questionId,
          serializeBufferedAnswer(selectedOptionIds),
        );
        // Retain Redis Hash buffer for 24 hours
        await this.redisService.expire(hashKey, 86400);

        // Dispatch background job for batch database persistence (Load Leveling)
        if (this.answerSaveQueue) {
          await this.answerSaveQueue.add(JOB_SAVE_ANSWER, {
            attemptId,
            userId,
            questionId,
            selectedOptionId,
            ...(isMulti ? { selectedOptionIds } : {}),
            savedAt: savedAt.getTime(),
          });
        }

        return {
          questionId,
          selectedOptionIndex,
          selectedOptionIndices,
          savedAt,
        };
      } catch {
        // Fallback to direct synchronous persistence if Redis is unreachable
      }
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
    // Idempotent: submitting twice just returns the existing result.
    if (attempt.status === AttemptStatus.SUBMITTED) {
      return this.buildResult(attempt);
    }

    // TV2-05: Flush Redis Hash buffer → MongoDB before grading (data consistency)
    await this.flushAnswerBuffer(attempt.id, attempt.userId);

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

  /** Finalize a single expired attempt (used by the background auto-finalizer & worker). */
  async finalizeExpiredAttempt(attempt: Attempt) {
    // TV2-05: Flush Redis buffer before auto-grading expired attempt
    await this.flushAnswerBuffer(attempt.id, attempt.userId);
    return this.finalize(attempt, 'TIME_EXPIRED');
  }

  /**
   * TV2-05: Flush all buffered answers from Redis Hash → MongoDB,
   * then delete the Redis Hash to reclaim memory.
   * - Redis errors (unavailable / ECONNREFUSED): swallowed silently — MongoDB already has
   *   whatever was persisted synchronously via the write-behind worker.
   * - Database errors that are NOT "attempt inactive" (concurrent submit/cancel): re-thrown so
   *   the caller is notified of unexpected failures.
   */
  async flushAnswerBuffer(attemptId: string, userId: string): Promise<void> {
    if (!this.redisService) return;

    const hashKey = `attempt:${attemptId}:answers`;

    // --- Step 1: Read Redis Hash (Redis errors → silent fallback) ---
    let entries: [string, string][] = [];
    try {
      const buffered = await this.redisService.hgetall(hashKey);
      entries = Object.entries(buffered ?? {});
    } catch {
      // Redis unavailable — proceed without flushing; MongoDB retains whatever the
      // write-behind worker already persisted.
      return;
    }

    // --- Step 2: Persist to MongoDB (DB errors → propagate unless attempt is inactive) ---
    if (entries.length > 0) {
      const answers = entries.map(([questionId, rawValue]) => ({
        questionId,
        ...deserializeBufferedAnswer(rawValue),
      }));
      try {
        await this.repo.upsertAnswersBatch(attemptId, userId, answers);
      } catch (dbErr: any) {
        // Concurrent submit/cancel race — attempt is no longer active; skip gracefully
        const isInactive =
          dbErr?.message?.includes('no longer active') ||
          dbErr?.message?.includes('not active') ||
          dbErr?.constructor?.name === 'ConflictException';
        if (!isInactive) throw dbErr;
        // Inactive attempt: skip cleanup as well (attempt already finalized)
        return;
      }
    }

    // --- Step 3: Cleanup — delete Redis Hash to reclaim RAM (best-effort) ---
    try {
      await this.redisService.del(hashKey);
    } catch {
      // Non-fatal if Redis is degraded at this point
    }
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
    // The student view of the exam (answer key stripped) is cached by
    // ExamsService.findOne; reuse its questions when available.
    const cachedQuestions = this.examCache
      ? await this.examCache.getStudentQuestions?.(attempt.examId) ?? null
      : null;
    const [questions, dbAnswers] = await Promise.all([
      cachedQuestions ?? this.repo.listQuestions(attempt.examId),
      this.repo.listAnswers(attempt.id),
    ]);

    let answers = dbAnswers;
    if (this.redisService) {
      try {
        const buffered = await this.redisService.hgetall(
          `attempt:${attempt.id}:answers`,
        );
        if (buffered && Object.keys(buffered).length > 0) {
          const answerMap = new Map(
            dbAnswers.map((a) => [a.questionId, { ...a }]),
          );
          for (const [qId, rawVal] of Object.entries(buffered)) {
            const { selectedOptionId: optId, selectedOptionIds: optIds } =
              deserializeBufferedAnswer(rawVal);
            const existing = answerMap.get(qId);
            if (existing) {
              existing.selectedOptionId = optId;
              existing.selectedOptionIds = optIds ?? [optId];
            } else {
              const q = questions.find((item) => item.id === qId);
              const opt = q?.options.find((o) => o.id === optId);
              answerMap.set(qId, {
                attemptId: attempt.id,
                questionId: qId,
                selectedOptionId: optId,
                selectedOptionIds: optIds ?? [optId],
                updatedAt: new Date(),
                selectedOption: { position: opt ? opt.position : 0 },
              } as any);
            }
          }
          answers = Array.from(answerMap.values());
        }
      } catch {
        // Fallback to db answers if Redis lookup fails
      }
    }

    let sessionQuestions: {
      id: string;
      type: QuestionType;
      content: string;
      position: number;
      options: string[];
    }[];

    let sessionAnswers: {
      questionId: string;
      selectedOptionIndex: number;
      selectedOptionIndices: number[];
    }[];

    if (isShuffledMapping(attempt.shuffledMapping)) {
      const mapping = attempt.shuffledMapping;
      const questionDict = new Map(questions.map((q) => [q.id, q]));

      sessionQuestions = mapping
        .map((m, index) => {
          const q = questionDict.get(m.questionId);
          if (!q) return null;
          const optDict = new Map(q.options.map((o) => [o.id, o]));
          const shuffledOptions = m.optionIds
            .map((optId) => optDict.get(optId)?.content)
            .filter((c): c is string => c !== undefined);

          return {
            id: q.id,
            type: q.type ?? QuestionType.SINGLE_CHOICE,
            content: q.content,
            position: index + 1,
            options: shuffledOptions,
          };
        })
        .filter((q): q is NonNullable<typeof q> => q !== null);

      const mappingDict = new Map(
        mapping.map((m) => [m.questionId, m.optionIds]),
      );

      sessionAnswers = answers.map((answer) => {
        const { questionId, selectedOption } = answer;
        const selectedIds = resolveSelectedOptionIds(answer);
        const optionIds = mappingDict.get(questionId);
        if (optionIds) {
          const indices = selectedIds
            .map((id) => optionIds.indexOf(id))
            .filter((idx) => idx !== -1);
          if (indices.length > 0) {
            return {
              questionId,
              selectedOptionIndex: indices[0],
              selectedOptionIndices: indices,
            };
          }
        }
        return {
          questionId,
          selectedOptionIndex: selectedOption.position,
          selectedOptionIndices: [selectedOption.position],
        };
      });
    } else {
      const questionDict = new Map(questions.map((q) => [q.id, q]));
      sessionQuestions = questions.map((q) => ({
        id: q.id,
        type: q.type ?? QuestionType.SINGLE_CHOICE,
        content: q.content,
        position: q.position,
        options: q.options.map((o) => o.content),
      }));

      sessionAnswers = answers.map((answer) => {
        const { questionId, selectedOption } = answer;
        const q = questionDict.get(questionId);
        const selectedIds = resolveSelectedOptionIds(answer);
        const indices = q
          ? selectedIds
              .map((id) => q.options.find((o) => o.id === id)?.position)
              .filter((pos): pos is number => pos !== undefined)
          : [];
        const finalIndices =
          indices.length > 0 ? indices : [selectedOption.position];
        return {
          questionId,
          selectedOptionIndex: finalIndices[0],
          selectedOptionIndices: finalIndices,
        };
      });
    }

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
      questions: sessionQuestions,
      answers: sessionAnswers,
    };
  }

  private async finalize(attempt: Attempt, terminatedReason?: string) {
    const finalized = await this.repo.submitInProgress(
      attempt.id,
      attempt.userId,
      (questions, answers, current) => {
        const { score, correctCount, incorrectCount } =
          this.gradingStrategy.calculateScore(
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

    this.triggerLeaderboardUpdate(finalized);

    return finalized;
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
        await leaderboardService.recalculateSummaryStats(attempt.examId);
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
    const answerByQuestion = new Map(answers.map((a) => [a.questionId, a]));

    let resultQuestions: {
      id: string;
      type: QuestionType;
      position: number;
      content: string;
      options: string[];
      selectedOptionIndex: number | null;
      selectedOptionIndices: number[];
      correctOptionIndex: number | null;
      correctOptionIndices: number[];
      earnedCredit: number;
      isCorrect: boolean;
    }[];

    if (isShuffledMapping(attempt.shuffledMapping)) {
      const mapping = attempt.shuffledMapping;
      const questionDict = new Map(questions.map((q) => [q.id, q]));

      resultQuestions = mapping
        .map((m, index) => {
          const q = questionDict.get(m.questionId);
          if (!q) return null;
          const optDict = new Map(q.options.map((o) => [o.id, o]));
          const selectedIds = resolveSelectedOptionIds(
            answerByQuestion.get(q.id),
          );
          const correctOptions = q.options.filter((o) => o.isCorrect);

          const shuffledOptions = m.optionIds
            .map((optId) => optDict.get(optId))
            .filter((o): o is NonNullable<typeof o> => o !== undefined);

          const selectedOptionIndices = selectedIds
            .map((id) => m.optionIds.indexOf(id))
            .filter((idx) => idx !== -1);
          const correctOptionIndices = correctOptions
            .map((o) => m.optionIds.indexOf(o.id))
            .filter((idx) => idx !== -1);

          const { credit, isCorrect } = evaluateQuestionCredit(q, selectedIds);

          return {
            id: q.id,
            type: q.type ?? QuestionType.SINGLE_CHOICE,
            position: index + 1,
            content: q.content,
            options: shuffledOptions.map((o) => o.content),
            selectedOptionIndex:
              selectedOptionIndices.length > 0
                ? selectedOptionIndices[0]
                : null,
            selectedOptionIndices,
            correctOptionIndex:
              correctOptionIndices.length > 0 ? correctOptionIndices[0] : null,
            correctOptionIndices,
            earnedCredit: Math.round(credit * 100) / 100,
            isCorrect,
          };
        })
        .filter((q): q is NonNullable<typeof q> => q !== null);
    } else {
      resultQuestions = questions.map((q) => {
        const selectedIds = resolveSelectedOptionIds(
          answerByQuestion.get(q.id),
        );
        const selectedOptionIndices = selectedIds
          .map((id) => q.options.find((o) => o.id === id)?.position)
          .filter((pos): pos is number => pos !== undefined);
        const correctOptionIndices = q.options
          .filter((o) => o.isCorrect)
          .map((o) => o.position);
        const { credit, isCorrect } = evaluateQuestionCredit(q, selectedIds);

        return {
          id: q.id,
          type: q.type ?? QuestionType.SINGLE_CHOICE,
          position: q.position,
          content: q.content,
          options: q.options.map((o) => o.content),
          selectedOptionIndex:
            selectedOptionIndices.length > 0 ? selectedOptionIndices[0] : null,
          selectedOptionIndices,
          correctOptionIndex:
            correctOptionIndices.length > 0 ? correctOptionIndices[0] : null,
          correctOptionIndices,
          earnedCredit: Math.round(credit * 100) / 100,
          isCorrect,
        };
      });
    }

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
    if (res.shouldTerminate) {
      const attempt = await this.repo.findById(attemptId);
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
