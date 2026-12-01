import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AttemptStatus, ExamStatus, Prisma, Role, ViolationType } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { retryWithWriteConflict } from '../database/mongo-conflict-retry';
import { lockExamStatus } from '../exams/exam-write-conflict';
import { generateShuffledMapping } from './shuffling';

const examInfo = { select: { id: true, title: true, enableProctoring: true, maxViolations: true, managerId: true } } as const;

const gradingQuestionSelect = {
  id: true,
  type: true,
  content: true,
  position: true,
  options: {
    orderBy: { position: 'asc' },
    select: { id: true, content: true, position: true, isCorrect: true },
  },
} as const;

const gradingAnswerSelect = {
  questionId: true,
  selectedOptionId: true,
  selectedOptionIds: true,
  updatedAt: true,
  selectedOption: { select: { position: true } },
} as const;

export type GradingQuestion = Prisma.QuestionGetPayload<{
  select: typeof gradingQuestionSelect;
}>;

export type GradingAnswer = Prisma.AttemptAnswerGetPayload<{
  select: typeof gradingAnswerSelect;
}>;

export type AttemptWithExam = Prisma.AttemptGetPayload<{
  include: { exam: typeof examInfo };
}>;

type GradeAttempt = (
  questions: GradingQuestion[],
  answers: GradingAnswer[],
  attempt: AttemptWithExam,
) => {
  submittedAt: Date;
  score: number;
  correctCount: number;
  incorrectCount: number;
  terminatedReason?: string | null;
};

@Injectable()
export class AttemptsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findExamForStart(examId: string) {
    return this.prisma.exam.findUnique({
      where: { id: examId },
      select: {
        id: true,
        title: true,
        instructions: true,
        durationMinutes: true,
        status: true,
        opensAt: true,
        closesAt: true,
        maxAttempts: true,
        accessCode: true,
        enableProctoring: true,
        maxViolations: true,
        managerId: true,
        classroomId: true,
        _count: { select: { questions: true } },
      },
    });
  }

  async isClassroomMember(classroomId: string, userId: string): Promise<boolean> {
    const member = await this.prisma.classroomMember.findUnique({
      where: {
        classroomId_userId: {
          classroomId,
          userId,
        },
      },
    });
    return !!member;
  }

  async isUserAdmin(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    return user?.role === Role.ADMIN;
  }

  countSubmitted(userId: string, examId: string) {
    return this.prisma.attempt.count({
      where: { userId, examId, status: AttemptStatus.SUBMITTED },
    });
  }

  findInProgress(userId: string, examId: string) {
    return this.prisma.attempt.findFirst({
      where: { userId, examId, status: AttemptStatus.IN_PROGRESS },
      orderBy: { startedAt: 'desc' },
    });
  }

  createOrResume(data: {
    userId: string;
    examId: string;
    deadlineAt: Date;
    totalQuestions: number;
    shuffledMapping?: Prisma.InputJsonValue;
  }) {
    return this.withWriteConflictRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const where = {
          userId: data.userId,
          examId: data.examId,
          status: AttemptStatus.IN_PROGRESS,
        };
        const existing = await tx.attempt.findFirst({
          where,
          orderBy: { startedAt: 'desc' },
        });
        if (existing) return { attempt: existing, resumed: true };

        const user = await tx.user.findUnique({
          where: { id: data.userId },
          select: { updatedAt: true },
        });
        if (!user) throw new NotFoundException('User not found');
        // Serialize new attempts for the same account across API processes.
        // A strictly later timestamp guarantees an actual write, even when
        // concurrent requests arrive in the same millisecond. No JWT version
        // changes, so starting an exam preserves every current session.
        await tx.user.update({
          where: { id: data.userId },
          data: {
            updatedAt: new Date(
              Math.max(Date.now(), user.updatedAt.getTime() + 1),
            ),
          },
        });

        // Share the exam write lock with publish/close so a stale service
        // snapshot cannot create a new attempt after closure has committed.
        try {
          await lockExamStatus(tx, data.examId, ExamStatus.PUBLISHED);
        } catch (error) {
          if (error instanceof BadRequestException) {
            throw new ConflictException('Exam is closed');
          }
          throw error;
        }

        const running = await tx.attempt.findFirst({
          where,
          orderBy: { startedAt: 'desc' },
        });
        if (running) return { attempt: running, resumed: true };

        let shuffledMapping = data.shuffledMapping;
        if (!shuffledMapping && tx.question?.findMany) {
          const questions = await tx.question.findMany({
            where: { examId: data.examId },
            orderBy: { position: 'asc' },
            select: {
              id: true,
              options: {
                orderBy: { position: 'asc' },
                select: { id: true },
              },
            },
          });
          if (questions && questions.length > 0) {
            shuffledMapping = generateShuffledMapping(
              questions,
            ) as unknown as Prisma.InputJsonValue;
          }
        }

        return {
          attempt: await tx.attempt.create({
            data: {
              ...data,
              ...(shuffledMapping ? { shuffledMapping } : {}),
            },
          }),
          resumed: false,
        };
      }),
    );
  }

  findById(id: string) {
    return this.prisma.attempt.findUnique({
      where: { id },
      include: { exam: examInfo },
    });
  }

  findExpired(take = 50, excludeIds: string[] = []) {
    if (!this.prisma?.attempt) {
      return Promise.resolve([]);
    }
    return this.prisma.attempt.findMany({
      where: {
        status: AttemptStatus.IN_PROGRESS,
        deadlineAt: { lte: new Date() },
        ...(excludeIds.length > 0 ? { id: { notIn: excludeIds } } : {}),
      },
      orderBy: { deadlineAt: 'asc' },
      take,
      include: { exam: examInfo },
    });
  }

  /** Questions without the answer key (safe to send to students while taking the exam). */
  listQuestions(examId: string) {
    return this.prisma.question.findMany({
      where: { examId },
      orderBy: { position: 'asc' },
      select: {
        id: true,
        type: true,
        content: true,
        position: true,
        options: {
          orderBy: { position: 'asc' },
          select: { id: true, content: true, position: true },
        },
      },
    });
  }

  /** Questions including the answer key (grading / result review only). */
  listQuestionsWithKey(examId: string) {
    return this.prisma.question.findMany({
      where: { examId },
      orderBy: { position: 'asc' },
      select: gradingQuestionSelect,
    });
  }

  findQuestionInExam(examId: string, questionId: string) {
    return this.prisma.question.findFirst({
      where: { id: questionId, examId },
      select: {
        id: true,
        type: true,
        options: {
          orderBy: { position: 'asc' },
          select: { id: true, position: true },
        },
      },
    });
  }

  listAnswers(attemptId: string) {
    return this.prisma.attemptAnswer.findMany({
      where: { attemptId },
      select: gradingAnswerSelect,
    });
  }

  upsertAnswer(
    attemptId: string,
    userId: string,
    questionId: string,
    selectedOptionId: string,
    selectedOptionIds?: string[],
  ) {
    const multiField =
      selectedOptionIds && selectedOptionIds.length > 0
        ? { selectedOptionIds }
        : {};
    return this.withWriteConflictRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const { count } = await tx.attempt.updateMany({
          where: {
            id: attemptId,
            userId,
            status: AttemptStatus.IN_PROGRESS,
            deadlineAt: { gt: new Date() },
          },
          data: { answerVersion: { increment: 1 } },
        });
        if (count === 0) {
          throw new ConflictException('Attempt is no longer active');
        }

        return tx.attemptAnswer.upsert({
          where: { attemptId_questionId: { attemptId, questionId } },
          create: {
            attemptId,
            questionId,
            selectedOptionId,
            ...multiField,
          },
          update: { selectedOptionId, ...multiField },
          select: gradingAnswerSelect,
        });
      }),
    );
  }

  /**
   * Persists a buffered answer from Redis to MongoDB.
   * Tolerates jobs executed right as or after the deadline as long as the attempt is still IN_PROGRESS (not finalized).
   */
  upsertAnswerFromBuffer(
    attemptId: string,
    userId: string,
    questionId: string,
    selectedOptionId: string,
    selectedOptionIds?: string[],
  ) {
    const multiField =
      selectedOptionIds && selectedOptionIds.length > 0
        ? { selectedOptionIds }
        : {};
    return this.withWriteConflictRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const attempt = await tx.attempt.findFirst({
          where: { id: attemptId, userId },
          select: { id: true, status: true },
        });

        if (!attempt) {
          throw new NotFoundException('Attempt not found');
        }

        if (attempt.status !== AttemptStatus.IN_PROGRESS) {
          throw new ConflictException('Attempt is no longer active');
        }

        await tx.attempt.updateMany({
          where: {
            id: attemptId,
            userId,
            status: AttemptStatus.IN_PROGRESS,
          },
          data: { answerVersion: { increment: 1 } },
        });

        return tx.attemptAnswer.upsert({
          where: { attemptId_questionId: { attemptId, questionId } },
          create: {
            attemptId,
            questionId,
            selectedOptionId,
            ...multiField,
          },
          update: { selectedOptionId, ...multiField },
          select: gradingAnswerSelect,
        });
      }),
    );
  }

  /**
   * Batch upserts multiple answers in a single MongoDB transaction (Write-Behind Load Leveling).
   */
  upsertAnswersBatch(
    attemptId: string,
    userId: string,
    answers: Array<{
      questionId: string;
      selectedOptionId: string;
      selectedOptionIds?: string[];
    }>,
  ) {
    if (!answers || answers.length === 0) {
      return Promise.resolve([]);
    }

    return this.withWriteConflictRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const attempt = await tx.attempt.findFirst({
          where: { id: attemptId, userId },
          select: { id: true, status: true },
        });

        if (!attempt) {
          throw new NotFoundException('Attempt not found');
        }

        if (attempt.status !== AttemptStatus.IN_PROGRESS) {
          throw new ConflictException('Attempt is no longer active');
        }

        await tx.attempt.updateMany({
          where: {
            id: attemptId,
            userId,
            status: AttemptStatus.IN_PROGRESS,
          },
          data: { answerVersion: { increment: 1 } },
        });

        const results = [];
        for (const ans of answers) {
          const multiField =
            ans.selectedOptionIds && ans.selectedOptionIds.length > 0
              ? { selectedOptionIds: ans.selectedOptionIds }
              : {};
          const res = await tx.attemptAnswer.upsert({
            where: {
              attemptId_questionId: {
                attemptId,
                questionId: ans.questionId,
              },
            },
            create: {
              attemptId,
              questionId: ans.questionId,
              selectedOptionId: ans.selectedOptionId,
              ...multiField,
            },
            update: {
              selectedOptionId: ans.selectedOptionId,
              ...multiField,
            },
            select: gradingAnswerSelect,
          });
          results.push(res);
        }

        return results;
      }),
    );
  }

  /** Save grading and transition status using the same answer snapshot. */
  submitInProgress(attemptId: string, userId: string, grade: GradeAttempt) {
    return this.withWriteConflictRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const attempt = await tx.attempt.findFirst({
          where: { id: attemptId, userId },
          include: { exam: examInfo },
        });
        if (!attempt) throw new NotFoundException('Attempt not found');
        if (attempt.status === AttemptStatus.CANCELLED) {
          throw new ConflictException('Cancelled attempts cannot be submitted');
        }
        if (attempt.status === AttemptStatus.SUBMITTED) return attempt;

        const { count } = await tx.attempt.updateMany({
          where: { id: attemptId, userId, status: AttemptStatus.IN_PROGRESS },
          data: { status: AttemptStatus.SUBMITTED },
        });
        if (count === 0) {
          throw new ConflictException('Attempt is no longer active');
        }

        const [questions, answers] = await Promise.all([
          tx.question.findMany({
            where: { examId: attempt.examId },
            orderBy: { position: 'asc' },
            select: gradingQuestionSelect,
          }),
          tx.attemptAnswer.findMany({
            where: { attemptId },
            select: gradingAnswerSelect,
          }),
        ]);

        return tx.attempt.update({
          where: { id: attemptId },
          data: grade(questions, answers, attempt),
          include: { exam: examInfo },
        });
      }),
    );
  }

  /** Preserve a cancelled attempt and its answers for history. */
  async cancelInProgress(attemptId: string, userId: string) {
    const { count } = await this.withWriteConflictRetry(() =>
      this.prisma.attempt.updateMany({
        where: {
          id: attemptId,
          userId,
          status: AttemptStatus.IN_PROGRESS,
          deadlineAt: { gt: new Date() },
        },
        data: { status: AttemptStatus.CANCELLED, cancelledAt: new Date() },
      }),
    );
    return count;
  }

  async history(where: Prisma.AttemptWhereInput, skip: number, take: number) {
    const [items, total] = await Promise.all([
      this.prisma.attempt.findMany({
        where,
        orderBy: { startedAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          status: true,
          startedAt: true,
          deadlineAt: true,
          submittedAt: true,
          cancelledAt: true,
          score: true,
          totalQuestions: true,
          correctCount: true,
          incorrectCount: true,
          exam: { select: { id: true, title: true } },
        },
      }),
      this.prisma.attempt.count({ where }),
    ]);
    return { items, total };
  }

  recordViolation(
    attemptId: string,
    userId: string,
    type: ViolationType,
    detail?: string,
  ) {
    return this.withWriteConflictRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const attempt = await tx.attempt.findFirst({
          where: { id: attemptId, userId },
          include: {
            exam: {
              select: { id: true, maxViolations: true, enableProctoring: true },
            },
          },
        });
        if (!attempt) throw new NotFoundException('Attempt not found');
        if (attempt.status !== AttemptStatus.IN_PROGRESS) {
          throw new ConflictException('Attempt is not in progress');
        }

        const violation = await tx.attemptViolation.create({
          data: {
            attemptId,
            type,
            detail: detail ? detail.trim() : null,
          },
        });

        const updated = await tx.attempt.update({
          where: { id: attemptId },
          data: {
            violationCount: { increment: 1 },
          },
        });

        return {
          violation,
          violationCount: updated.violationCount,
          maxViolations: attempt.exam.maxViolations,
          shouldTerminate: updated.violationCount >= attempt.exam.maxViolations,
        };
      }),
    );
  }

  async findViolations(attemptId: string) {
    return this.prisma.attemptViolation.findMany({
      where: { attemptId },
      orderBy: { createdAt: 'asc' },
    });
  }

  private withWriteConflictRetry<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    return retryWithWriteConflict(operation, 'Attempt');
  }
}
