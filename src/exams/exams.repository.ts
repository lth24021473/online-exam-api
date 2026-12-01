import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AttemptStatus, ExamStatus, Prisma, Role } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { ExamResultsQueryDto } from './dto/exam-results-query.dto';
import { lockExamStatus, retryExamWrite } from './exam-write-conflict';

@Injectable()
export class ExamsRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(data: Prisma.ExamCreateInput) {
    return this.prisma.exam.create({ data });
  }

  findById(id: string) {
    return this.prisma.exam.findUnique({
      where: { id },
      include: {
        questions: {
          orderBy: { position: 'asc' },
          include: { options: { orderBy: { position: 'asc' } } },
        },
      },
    });
  }

  findAll(role?: Role) {
    const where: Prisma.ExamWhereInput = {};
    if (role === Role.STUDENT) {
      where.status = ExamStatus.PUBLISHED;
      where.OR = [{ classroomId: null }, { classroomId: { isSet: false } }];
    } else if (role === Role.EXAM_MANAGER) {
      where.OR = [{ classroomId: null }, { classroomId: { isSet: false } }];
    }
    return this.prisma.exam.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { questions: true, attempts: true } } },
    });
  }

  findManyByManager(managerId: string) {
    return this.prisma.exam.findMany({
      where: {
        managerId,
        OR: [{ classroomId: null }, { classroomId: { isSet: false } }],
      },
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { questions: true, attempts: true } } },
    });
  }

  findManyPublished() {
    return this.prisma.exam.findMany({
      where: {
        status: ExamStatus.PUBLISHED,
        OR: [{ classroomId: null }, { classroomId: { isSet: false } }],
      },
      orderBy: { publishedAt: 'desc' },
      include: { _count: { select: { questions: true } } },
    });
  }

  findByClassroom(classroomId: string, userRole?: Role) {
    const where: Prisma.ExamWhereInput = {
      classroomId,
      ...(userRole === Role.STUDENT ? { status: ExamStatus.PUBLISHED } : {}),
    };
    return this.prisma.exam.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: {
            questions: true,
            attempts: true,
          },
        },
      },
    });
  }

  async findClassroomById(id: string) {
    return this.prisma.classroom.findUnique({
      where: { id },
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

  async getStudentAttemptStatsForExams(
    userId: string,
    examIds: string[],
  ): Promise<Map<string, { attemptsUsed: number; hasActiveAttempt: boolean }>> {
    const result = new Map<
      string,
      { attemptsUsed: number; hasActiveAttempt: boolean }
    >();
    if (examIds.length === 0) return result;

    const attempts = await this.prisma.attempt.findMany({
      where: {
        userId,
        examId: { in: examIds },
        status: { in: [AttemptStatus.SUBMITTED, AttemptStatus.IN_PROGRESS] },
      },
      select: {
        examId: true,
        status: true,
        deadlineAt: true,
      },
    });

    const now = Date.now();
    for (const attempt of attempts) {
      const current = result.get(attempt.examId) ?? {
        attemptsUsed: 0,
        hasActiveAttempt: false,
      };
      if (attempt.status === AttemptStatus.SUBMITTED) {
        current.attemptsUsed += 1;
      } else if (
        attempt.status === AttemptStatus.IN_PROGRESS &&
        attempt.deadlineAt.getTime() > now
      ) {
        current.hasActiveAttempt = true;
      }
      result.set(attempt.examId, current);
    }

    return result;
  }

  update(id: string, data: Prisma.ExamUpdateInput, expectedStatus?: ExamStatus) {
    return retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        if (expectedStatus) {
          await lockExamStatus(tx, id, expectedStatus);
        }
        return tx.exam.update({ where: { id }, data });
      }),
    );
  }

  reopen(id: string, closesAt?: Date | null) {
    return retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        await lockExamStatus(tx, id, ExamStatus.CLOSED);
        const data: Prisma.ExamUpdateInput = {
          status: ExamStatus.PUBLISHED,
          closedAt: null,
        };
        if (closesAt !== undefined) {
          data.closesAt = closesAt;
        }
        return tx.exam.update({
          where: { id },
          data,
        });
      }),
    );
  }

  delete(id: string) {
    return retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        const exam = await tx.exam.findUnique({
          where: { id },
          select: { status: true },
        });
        if (!exam) throw new NotFoundException('Exam not found');
        // Serialize deletion with edits, status changes and new attempts.
        await lockExamStatus(tx, id, exam.status);
        const questions = await tx.question.findMany({
          where: { examId: id },
          select: { id: true },
        });
        const questionIds = questions.map((question) => question.id);
        const attempts = await tx.attempt.findMany({
          where: { examId: id },
          select: { id: true },
        });
        const attemptIds = attempts.map((attempt) => attempt.id);
        // Refuse inconsistent cross-exam references rather than deleting
        // answers belonging to another exam.
        if (
          await tx.attemptAnswer.count({
            where: {
              attemptId: { notIn: attemptIds },
              OR: [
                { questionId: { in: questionIds } },
                { selectedOption: { questionId: { in: questionIds } } },
              ],
            },
          })
        ) {
          throw new ConflictException(
            'Exam content is referenced by another exam attempt',
          );
        }
        await tx.attemptAnswer.deleteMany({
          where: { attemptId: { in: attemptIds } },
        });
        await tx.attempt.deleteMany({ where: { examId: id } });
        await tx.option.deleteMany({
          where: { questionId: { in: questionIds } },
        });
        await tx.question.deleteMany({ where: { examId: id } });
        return tx.exam.delete({ where: { id } });
      }),
    );
  }

  publish(id: string) {
    return retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        await lockExamStatus(tx, id, ExamStatus.DRAFT);
        const questions = await tx.question.findMany({
          where: { examId: id },
          include: { options: true },
        });
        if (
          !questions.length ||
          questions.some(
            (question) =>
              !question.content.trim() ||
              question.options.length < 2 ||
              question.options.some((option) => !option.content.trim()) ||
              question.options.filter((option) => option.isCorrect).length !==
                1,
          )
        ) {
          throw new BadRequestException(
            'Each exam needs at least one question, two non-empty options per question and exactly one correct option',
          );
        }
        return tx.exam.update({
          where: { id },
          data: { status: ExamStatus.PUBLISHED, publishedAt: new Date() },
        });
      }),
    );
  }

  close(id: string) {
    return retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        await lockExamStatus(tx, id, ExamStatus.PUBLISHED);
        return tx.exam.update({
          where: { id },
          data: { status: ExamStatus.CLOSED, closedAt: new Date() },
        });
      }),
    );
  }

  async listResults(examId: string, query: ExamResultsQueryDto) {
    const page = query?.page ?? 1;
    const limit = query?.limit ?? 10;
    const skip =
      (query as { skip?: number })?.skip !== undefined
        ? (query as { skip?: number }).skip!
        : (page - 1) * limit;
    const take =
      (query as { take?: number })?.take !== undefined
        ? (query as { take?: number }).take!
        : limit;

    const [items, total, stats] = await Promise.all([
      this.prisma.examLeaderboard.findMany({
        where: { examId },
        skip,
        take,
        orderBy: [{ bestScore: 'desc' }, { durationSeconds: 'asc' }],
      }),
      this.prisma.examLeaderboard.count({ where: { examId } }),
      this.prisma.examSummaryStats.findUnique({ where: { examId } }),
    ]);

    const itemsWithRank = items.map((item, idx) => ({
      rank: skip + idx + 1,
      ...item,
    }));

    const statsFallback = {
      totalAttempts: 0,
      submittedCount: 0,
      inProgressCount: 0,
      cancelledCount: 0,
      averageScore: null,
      highestScore: null,
      lowestScore: null,
    };

    const safeStats = stats
      ? {
          ...stats,
          inProgressCount: 0,
          cancelledCount: 0,
        }
      : statsFallback;

    return {
      items: itemsWithRank,
      total,
      stats: safeStats,
      data: itemsWithRank,
      leaderboard: itemsWithRank,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 0,
      },
      summary: safeStats,
    };
  }
}
