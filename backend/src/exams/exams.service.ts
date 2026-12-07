import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { ClassroomsService } from '../classrooms/classrooms.service';
import {
  AttemptStatus,
  ClassroomMemberStatus,
  ExamStatus,
  Prisma,
  QuestionType,
  Role,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { CreateExamDto } from './dto/create-exam.dto';
import { ExamResultsQueryDto } from './dto/exam-results-query.dto';
import {
  AssignmentTaskStatus,
  ListAssignmentsQueryDto,
} from './dto/list-assignments-query.dto';
import { ReopenExamDto } from './dto/reopen-exam.dto';
import { UpdateExamDto } from './dto/update-exam.dto';
import {
  CachedExamView,
  CachedPublicExamListItem,
  CachedUserExamStat,
  ExamCacheService,
} from './exam-cache.service';
import { lockExamStatus, retryExamWrite } from './exam-write-conflict';
import { validateQuestionForPublish } from './question-validity';

@Injectable()
export class ExamsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly examCache?: ExamCacheService,
    @Optional()
    @Inject(forwardRef(() => ClassroomsService))
    private readonly classroomsService?: ClassroomsService,
  ) {}

  private findExamById(id: string) {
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

  async findOneOrFail(id: string) {
    const exam = await this.findExamById(id);
    if (!exam) throw new NotFoundException('Exam not found');
    return exam;
  }

  private assertOwner(exam: { managerId: string }, userId: string, role: Role) {
    if (role === Role.ADMIN) return;
    if (exam.managerId !== userId) {
      throw new ForbiddenException('You do not own this exam');
    }
  }

  private validateSchedule(
    opensAt: Date | null | undefined,
    closesAt: Date | null | undefined,
  ) {
    if (opensAt && Number.isNaN(opensAt.getTime())) {
      throw new BadRequestException('Invalid opensAt date');
    }
    if (closesAt && Number.isNaN(closesAt.getTime())) {
      throw new BadRequestException('Invalid closesAt date');
    }
    if (opensAt && closesAt && opensAt.getTime() >= closesAt.getTime()) {
      throw new BadRequestException('opensAt must be before closesAt');
    }
  }

  private normalizeAccessCode(accessCode?: string | null): string | null {
    if (typeof accessCode !== 'string') return null;
    const trimmed = accessCode.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private sanitizeExamForStudent<
    T extends {
      id: string;
      maxAttempts?: number | null;
      accessCode?: string | null;
      requiresAccessCode?: boolean;
    },
  >(
    exam: T,
    stats?: { attemptsUsed: number; hasActiveAttempt: boolean },
  ): Omit<T, 'accessCode'> & {
    requiresAccessCode: boolean;
    attemptsUsed: number;
    remainingAttempts: number;
    hasActiveAttempt: boolean;
  } {
    const { accessCode, ...rest } = exam;
    const requiresAccessCode = exam.requiresAccessCode;
    const maxAttempts = exam.maxAttempts ?? 1;
    const attemptsUsed = stats?.attemptsUsed ?? 0;
    const remainingAttempts = Math.max(0, maxAttempts - attemptsUsed);
    const hasActiveAttempt = stats?.hasActiveAttempt ?? false;
    return {
      ...rest,
      requiresAccessCode:
        requiresAccessCode ?? Boolean(accessCode && accessCode.trim().length > 0),
      attemptsUsed,
      remainingAttempts,
      hasActiveAttempt,
    };
  }

  private async getStudentAttemptStatsForExams(
    userId: string,
    examIds: string[],
  ): Promise<Map<string, { attemptsUsed: number; hasActiveAttempt: boolean }>> {
    const result = new Map<
      string,
      { attemptsUsed: number; hasActiveAttempt: boolean }
    >();
    if (examIds.length === 0) {
      return result;
    }

    const cachedStats = await this.examCache?.getUserAttemptStats?.(userId);
    if (cachedStats) {
      return cachedStats;
    }

    if (!this.prisma.attempt?.findMany) {
      return result;
    }

    const attempts = await this.prisma.attempt.findMany({
      where: {
        userId,
        status: { in: [AttemptStatus.SUBMITTED, AttemptStatus.IN_PROGRESS] },
      },
      select: {
        examId: true,
        status: true,
        deadlineAt: true,
      },
    });
    if (!Array.isArray(attempts)) {
      return result;
    }

    const now = Date.now();
    const cachePayload: Record<string, CachedUserExamStat> = {};
    for (const attempt of attempts) {
      const current = result.get(attempt.examId) ?? {
        attemptsUsed: 0,
        hasActiveAttempt: false,
      };
      const rawEntry = cachePayload[attempt.examId] ?? {
        attemptsUsed: 0,
        activeDeadlineAt: null,
      };

      if (attempt.status === AttemptStatus.SUBMITTED) {
        current.attemptsUsed += 1;
        rawEntry.attemptsUsed += 1;
      } else if (attempt.status === AttemptStatus.IN_PROGRESS) {
        const deadlineMs = attempt.deadlineAt.getTime();
        if (deadlineMs > now) {
          current.hasActiveAttempt = true;
        }
        if (
          rawEntry.activeDeadlineAt === null ||
          deadlineMs > rawEntry.activeDeadlineAt
        ) {
          rawEntry.activeDeadlineAt = deadlineMs;
        }
      }
      result.set(attempt.examId, current);
      cachePayload[attempt.examId] = rawEntry;
    }

    await this.examCache?.setUserAttemptStats?.(userId, cachePayload);
    return result;
  }

  private async isClassroomMemberFallback(
    classroomId: string,
    userId: string,
  ): Promise<boolean> {
    const member = await this.prisma.classroomMember.findUnique({
      where: {
        classroomId_userId: {
          classroomId,
          userId,
        },
      },
      select: { id: true, status: true },
    });
    if (!member) {
      return false;
    }
    return (
      member.status !== ClassroomMemberStatus.PENDING &&
      member.status !== ClassroomMemberStatus.REJECTED
    );
  }

  private async assertCanAssignClassroom(
    classroomId: string,
    managerId: string,
    role?: Role,
  ): Promise<void> {
    const classroom = this.classroomsService
      ? await this.classroomsService.findOwner(classroomId)
      : await this.prisma.classroom.findUnique({
          where: { id: classroomId },
          select: { id: true, managerId: true },
        });
    if (!classroom) {
      throw new NotFoundException('Lớp học không tồn tại');
    }
    if (role !== Role.ADMIN && classroom.managerId !== managerId) {
      throw new ForbiddenException('Bạn không quản lý lớp học này');
    }
  }

  async create(managerId: string, dto: CreateExamDto, role?: Role) {
    if (dto.classroomId) {
      await this.assertCanAssignClassroom(dto.classroomId, managerId, role);
    }

    const opensAt = dto.opensAt ? new Date(dto.opensAt) : null;
    const closesAt = dto.closesAt ? new Date(dto.closesAt) : null;
    this.validateSchedule(opensAt, closesAt);

    const accessCode = this.normalizeAccessCode(dto.accessCode);

    const commonData = {
      title: dto.title,
      description: dto.description,
      instructions: dto.instructions,
      durationMinutes: dto.durationMinutes,
      maxAttempts: dto.maxAttempts ?? 1,
      ...(accessCode !== null ? { accessCode } : {}),
      enableProctoring: dto.enableProctoring ?? true,
      maxViolations: dto.maxViolations ?? 3,
      opensAt,
      closesAt,
    };

    return this.prisma.exam.create({
      data: dto.classroomId
        ? {
            ...commonData,
            manager: { connect: { id: managerId } },
            classroom: { connect: { id: dto.classroomId } },
          }
        : {
            ...commonData,
            managerId,
            classroomId: null,
          },
    });
  }

  async findAll(userId: string, role: Role) {
    if (role === Role.ADMIN) {
      return this.prisma.exam.findMany({
        where: {},
        orderBy: { createdAt: 'desc' },
        include: { _count: { select: { questions: true, attempts: true } } },
      });
    }
    if (role === Role.EXAM_MANAGER) {
      return this.prisma.exam.findMany({
        where: {
          managerId: userId,
          classroomId: null,
        },
        orderBy: { createdAt: 'desc' },
        include: { _count: { select: { questions: true, attempts: true } } },
      });
    }

    let exams: CachedPublicExamListItem[] | null =
      (await this.examCache?.getPublicPublishedExams?.()) ?? null;
    if (!exams) {
      const dbExams = await this.prisma.exam.findMany({
        where: {
          status: ExamStatus.PUBLISHED,
          classroomId: null,
        },
        orderBy: { publishedAt: 'desc' },
        include: { _count: { select: { questions: true } } },
      });
      exams = dbExams as unknown as CachedPublicExamListItem[];
      await this.examCache?.setPublicPublishedExams?.(exams);
    }

    const statsMap = await this.getStudentAttemptStatsForExams(
      userId,
      exams.map((exam) => exam.id),
    );
    return exams.map((exam) =>
      this.sanitizeExamForStudent(exam, statsMap.get(exam.id)),
    );
  }

  async findByClassroom(
    classroomId: string,
    userRole: Role,
    userId?: string,
  ) {
    const exams = await this.prisma.exam.findMany({
      where: {
        classroomId,
        ...(userRole === Role.STUDENT ? { status: ExamStatus.PUBLISHED } : {}),
      },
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
    if (userRole !== Role.STUDENT) {
      return exams;
    }

    const statsMap = userId
      ? await this.getStudentAttemptStatsForExams(
          userId,
          exams.map((exam) => exam.id),
        )
      : new Map();
    return exams.map((exam) =>
      this.sanitizeExamForStudent(exam, statsMap.get(exam.id)),
    );
  }

  async listStudentAssignments(
    userId: string,
    query?: ListAssignmentsQueryDto,
  ) {
    const emptySummary = {
      total: 0,
      todo: 0,
      inProgress: 0,
      completed: 0,
      overdue: 0,
      upcoming: 0,
    };

    const memberships = await this.prisma.classroomMember.findMany({
      where: { userId },
      select: { classroomId: true, status: true },
    });

    let approvedClassroomIds = memberships
      .filter(
        (m) =>
          m.status !== ClassroomMemberStatus.PENDING &&
          m.status !== ClassroomMemberStatus.REJECTED,
      )
      .map((m) => m.classroomId);

    if (query?.classroomId) {
      approvedClassroomIds = approvedClassroomIds.filter(
        (id) => id === query.classroomId,
      );
    }

    if (approvedClassroomIds.length === 0) {
      return { summary: emptySummary, items: [] };
    }

    const exams = await this.prisma.exam.findMany({
      where: {
        status: ExamStatus.PUBLISHED,
        classroomId: { in: approvedClassroomIds },
      },
      orderBy: { publishedAt: 'desc' },
      include: {
        classroom: {
          select: {
            id: true,
            name: true,
            code: true,
            manager: {
              select: {
                id: true,
                fullName: true,
                email: true,
                avatar: true,
              },
            },
          },
        },
        _count: {
          select: { questions: true },
        },
      },
    });

    if (exams.length === 0) {
      return { summary: emptySummary, items: [] };
    }

    const attempts = this.prisma.attempt?.findMany
      ? await this.prisma.attempt.findMany({
          where: {
            userId,
            examId: { in: exams.map((exam) => exam.id) },
            status: { in: [AttemptStatus.SUBMITTED, AttemptStatus.IN_PROGRESS] },
          },
          select: {
            id: true,
            examId: true,
            status: true,
            score: true,
            submittedAt: true,
            deadlineAt: true,
          },
        })
      : [];

    const nowMs = Date.now();
    const attemptSummaryByExam = new Map<
      string,
      {
        attemptsUsed: number;
        hasActiveAttempt: boolean;
        activeAttemptId: string | null;
        bestScore: number | null;
        lastSubmittedAt: Date | null;
      }
    >();

    for (const attempt of attempts) {
      const entry = attemptSummaryByExam.get(attempt.examId) ?? {
        attemptsUsed: 0,
        hasActiveAttempt: false,
        activeAttemptId: null,
        bestScore: null,
        lastSubmittedAt: null,
      };
      if (attempt.status === AttemptStatus.SUBMITTED) {
        entry.attemptsUsed += 1;
        if (
          typeof attempt.score === 'number' &&
          (entry.bestScore === null || attempt.score > entry.bestScore)
        ) {
          entry.bestScore = attempt.score;
        }
        if (
          attempt.submittedAt &&
          (!entry.lastSubmittedAt ||
            attempt.submittedAt.getTime() > entry.lastSubmittedAt.getTime())
        ) {
          entry.lastSubmittedAt = attempt.submittedAt;
        }
      } else if (
        attempt.status === AttemptStatus.IN_PROGRESS &&
        attempt.deadlineAt.getTime() > nowMs
      ) {
        entry.hasActiveAttempt = true;
        entry.activeAttemptId = attempt.id;
      }
      attemptSummaryByExam.set(attempt.examId, entry);
    }

    const summary = { ...emptySummary };
    const statusPriority: Record<AssignmentTaskStatus, number> = {
      IN_PROGRESS: 0,
      TODO: 1,
      UPCOMING: 2,
      COMPLETED: 3,
      OVERDUE: 4,
    };

    const items = exams.map((exam) => {
      const stats = attemptSummaryByExam.get(exam.id) ?? {
        attemptsUsed: 0,
        hasActiveAttempt: false,
        activeAttemptId: null,
        bestScore: null,
        lastSubmittedAt: null,
      };

      let taskStatus: AssignmentTaskStatus;
      if (stats.hasActiveAttempt) {
        taskStatus = 'IN_PROGRESS';
        summary.inProgress += 1;
      } else if (stats.attemptsUsed > 0) {
        taskStatus = 'COMPLETED';
        summary.completed += 1;
      } else if (exam.opensAt && exam.opensAt.getTime() > nowMs) {
        taskStatus = 'UPCOMING';
        summary.upcoming += 1;
      } else if (exam.closesAt && exam.closesAt.getTime() < nowMs) {
        taskStatus = 'OVERDUE';
        summary.overdue += 1;
      } else {
        taskStatus = 'TODO';
        summary.todo += 1;
      }
      summary.total += 1;

      const sanitized = this.sanitizeExamForStudent(exam, {
        attemptsUsed: stats.attemptsUsed,
        hasActiveAttempt: stats.hasActiveAttempt,
      });

      return {
        ...sanitized,
        taskStatus,
        activeAttemptId: stats.activeAttemptId,
        bestScore: stats.bestScore,
        lastSubmittedAt: stats.lastSubmittedAt,
      };
    });

    items.sort((a, b) => {
      const priorityDiff =
        statusPriority[a.taskStatus] - statusPriority[b.taskStatus];
      if (priorityDiff !== 0) return priorityDiff;
      const aClose = a.closesAt ? a.closesAt.getTime() : Number.MAX_SAFE_INTEGER;
      const bClose = b.closesAt ? b.closesAt.getTime() : Number.MAX_SAFE_INTEGER;
      if (aClose !== bClose) return aClose - bClose;
      const aPub = a.publishedAt ? a.publishedAt.getTime() : 0;
      const bPub = b.publishedAt ? b.publishedAt.getTime() : 0;
      return bPub - aPub;
    });

    const filteredItems = query?.taskStatus
      ? items.filter((item) => item.taskStatus === query.taskStatus)
      : items;

    return {
      summary,
      items: filteredItems,
    };
  }

  async assignToClassroom(
    examId: string,
    classroomId: string | null,
    managerId: string,
    role: Role,
  ) {
    const exam = await this.findOneOrFail(examId);
    this.assertOwner(exam, managerId, role);

    if (classroomId !== null) {
      await this.assertCanAssignClassroom(classroomId, managerId, role);
    }

    const updateData: Prisma.ExamUpdateInput =
      classroomId === null
        ? { classroom: { disconnect: true } }
        : { classroom: { connect: { id: classroomId } } };

    const updated = await this.updateWithLock(examId, updateData, exam.status);
    await this.examCache?.invalidate?.(examId);
    return updated;
  }

  async findOne(id: string, userId: string, role: Role) {
    const isStudent = role === Role.STUDENT;
    const cached = isStudent
      ? await this.examCache?.getStudentExam?.(id)
      : await this.examCache?.getGradingExam?.(id);

    const exam = cached
      ? this.fromCachedView(cached)
      : await this.findOneOrFail(id);
    if (!cached) {
      if (isStudent) {
        await this.examCache?.setStudentExam?.(
          id,
          this.toCachedView(exam as any, true),
        );
      } else {
        await this.examCache?.setGradingExam?.(
          id,
          this.toCachedView(exam as any, false),
        );
      }
    }

    if (exam.classroomId) {
      const isOwner = exam.managerId === userId;
      const isAdmin = role === Role.ADMIN;
      const isMember = this.classroomsService
        ? await this.classroomsService.isMember(exam.classroomId, userId)
        : await this.isClassroomMemberFallback(exam.classroomId, userId);
      if (!isOwner && !isAdmin && !isMember) {
        throw new ForbiddenException(
          'Đề thi này chỉ dành cho học sinh trong lớp',
        );
      }
    }

    if (role === Role.ADMIN) return exam;
    if (role === Role.EXAM_MANAGER) {
      this.assertOwner(exam, userId, role);
      return exam;
    }
    if (exam.status !== ExamStatus.PUBLISHED) {
      throw new ForbiddenException('Exam is not published');
    }

    const statsMap = await this.getStudentAttemptStatsForExams(userId, [id]);
    return this.sanitizeExamForStudent(
      this.toStudentView(exam),
      statsMap.get(id),
    );
  }

  private toStudentView<
    T extends {
      questions: Array<{
        id: string;
        content: string;
        position: number;
        options: Array<{ id: string; content: string; position: number }>;
      }>;
    },
  >(exam: T) {
    return {
      ...exam,
      questions: exam.questions.map((question) => ({
        ...question,
        options: question.options.map((option) => ({
          id: option.id,
          content: option.content,
          position: option.position,
        })),
      })),
    };
  }

  private toCachedView(
    exam: NonNullable<Awaited<ReturnType<ExamsService['findExamById']>>>,
    studentView: boolean,
  ): CachedExamView {
    return {
      exam: {
        id: exam.id,
        title: exam.title,
        description: exam.description,
        instructions: exam.instructions,
        durationMinutes: exam.durationMinutes,
        maxAttempts: exam.maxAttempts,
        enableProctoring: exam.enableProctoring,
        maxViolations: exam.maxViolations,
        status: exam.status,
        managerId: exam.managerId,
        classroomId: exam.classroomId,
        requiresAccessCode: Boolean(
          exam.accessCode && exam.accessCode.trim().length > 0,
        ),
        opensAt: exam.opensAt,
        closesAt: exam.closesAt,
        publishedAt: exam.publishedAt,
        closedAt: exam.closedAt,
        createdAt: exam.createdAt,
        updatedAt: exam.updatedAt,
      },
      questions: exam.questions.map((question) => ({
        id: question.id,
        examId: question.examId,
        type: question.type ?? QuestionType.SINGLE_CHOICE,
        content: question.content,
        position: question.position,
        options: question.options.map((option) =>
          studentView
            ? {
                id: option.id,
                content: option.content,
                position: option.position,
              }
            : {
                id: option.id,
                questionId: option.questionId,
                content: option.content,
                position: option.position,
                isCorrect: option.isCorrect,
              },
        ),
      })),
    };
  }

  private fromCachedView(view: CachedExamView) {
    return {
      ...view.exam,
      questions: view.questions,
    };
  }

  async update(id: string, managerId: string, dto: UpdateExamDto, role: Role) {
    const exam = await this.findOneOrFail(id);
    this.assertOwner(exam, managerId, role);

    const nextOpensAt =
      dto.opensAt !== undefined
        ? dto.opensAt
          ? new Date(dto.opensAt)
          : null
        : exam.opensAt;
    const nextClosesAt =
      dto.closesAt !== undefined
        ? dto.closesAt
          ? new Date(dto.closesAt)
          : null
        : exam.closesAt;
    this.validateSchedule(nextOpensAt, nextClosesAt);

    const updateData: Prisma.ExamUpdateInput = {};
    if (dto.title !== undefined) updateData.title = dto.title;
    if (dto.description !== undefined) updateData.description = dto.description;
    if (dto.instructions !== undefined) updateData.instructions = dto.instructions;
    if (dto.maxAttempts !== undefined) updateData.maxAttempts = dto.maxAttempts;
    if (dto.accessCode !== undefined) {
      updateData.accessCode = this.normalizeAccessCode(dto.accessCode);
    }
    if (dto.opensAt !== undefined) updateData.opensAt = nextOpensAt;
    if (dto.closesAt !== undefined) updateData.closesAt = nextClosesAt;
    if (dto.enableProctoring !== undefined) {
      updateData.enableProctoring = dto.enableProctoring;
    }
    if (dto.maxViolations !== undefined) {
      updateData.maxViolations = dto.maxViolations;
    }
    if (dto.classroomId !== undefined) {
      if (dto.classroomId === null) {
        updateData.classroom = { disconnect: true };
      } else {
        await this.assertCanAssignClassroom(dto.classroomId, managerId, role);
        updateData.classroom = { connect: { id: dto.classroomId } };
      }
    }

    if (exam.status === ExamStatus.DRAFT) {
      if (dto.durationMinutes !== undefined) {
        updateData.durationMinutes = dto.durationMinutes;
      }
      const updated = await this.updateWithLock(id, updateData, ExamStatus.DRAFT);
      await this.examCache?.invalidate?.(id);
      return updated;
    }
    if (dto.durationMinutes !== undefined) {
      throw new BadRequestException('Duration cannot be modified after publish');
    }
    const updated = await this.updateWithLock(id, updateData, exam.status);
    await this.examCache?.invalidate?.(id);
    return updated;
  }

  private updateWithLock(
    id: string,
    data: Prisma.ExamUpdateInput,
    expectedStatus?: ExamStatus,
  ) {
    return retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        if (expectedStatus) {
          await lockExamStatus(tx, id, expectedStatus);
        }
        return tx.exam.update({ where: { id }, data });
      }),
    );
  }

  async remove(id: string, managerId: string, role: Role) {
    const exam = await this.findOneOrFail(id);
    this.assertOwner(exam, managerId, role);
    await retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        const current = await tx.exam.findUnique({
          where: { id },
          select: { status: true },
        });
        if (!current) throw new NotFoundException('Exam not found');
        await lockExamStatus(tx, id, current.status);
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
    await this.examCache?.invalidate?.(id);
  }

  async publish(id: string, managerId: string, role: Role) {
    const exam = await this.findOneOrFail(id);
    this.assertOwner(exam, managerId, role);
    if (exam.status !== ExamStatus.DRAFT) {
      throw new BadRequestException('Only DRAFT exams can be published');
    }
    if (exam.questions.length === 0) {
      throw new BadRequestException(
        'Exam must have at least one question before publishing',
      );
    }
    if (exam.questions.some((q) => !validateQuestionForPublish(q))) {
      throw new BadRequestException(
        'Each question must have valid options and correct answer(s) for its question type',
      );
    }

    const published = await retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        await lockExamStatus(tx, id, ExamStatus.DRAFT);
        const questions = await tx.question.findMany({
          where: { examId: id },
          include: { options: true },
        });
        if (
          !questions.length ||
          questions.some((q) => !validateQuestionForPublish(q))
        ) {
          throw new BadRequestException(
            'Each question must have valid options and correct answer(s) for its question type',
          );
        }
        return tx.exam.update({
          where: { id },
          data: { status: ExamStatus.PUBLISHED, publishedAt: new Date() },
        });
      }),
    );
    await this.examCache?.invalidate?.(id);
    return published;
  }

  async close(id: string, managerId: string, role: Role) {
    const exam = await this.findOneOrFail(id);
    this.assertOwner(exam, managerId, role);
    if (exam.status !== ExamStatus.PUBLISHED) {
      throw new BadRequestException('Only PUBLISHED exams can be closed');
    }
    const closed = await retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        await lockExamStatus(tx, id, ExamStatus.PUBLISHED);
        return tx.exam.update({
          where: { id },
          data: { status: ExamStatus.CLOSED, closedAt: new Date() },
        });
      }),
    );
    await this.examCache?.invalidate?.(id);
    return closed;
  }

  async reopen(
    id: string,
    managerId: string,
    role: Role,
    dto?: ReopenExamDto,
  ) {
    const exam = await this.findOneOrFail(id);
    this.assertOwner(exam, managerId, role);
    if (exam.status !== ExamStatus.CLOSED) {
      throw new BadRequestException('Only CLOSED exams can be reopened');
    }
    const closesAt = dto?.closesAt ? new Date(dto.closesAt) : undefined;
    if (closesAt !== undefined) {
      this.validateSchedule(exam.opensAt, closesAt);
    }
    const reopened = await retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        await lockExamStatus(tx, id, ExamStatus.CLOSED);
        const data: Prisma.ExamUpdateInput = {
          status: ExamStatus.PUBLISHED,
          closedAt: null,
        };
        if (closesAt !== undefined) {
          data.closesAt = closesAt;
        }
        return tx.exam.update({ where: { id }, data });
      }),
    );
    await this.examCache?.invalidate?.(id);
    return reopened;
  }

  async results(
    id: string,
    userId: string,
    role: Role,
    query: ExamResultsQueryDto,
  ) {
    const exam = await this.findOneOrFail(id);
    this.assertOwner(exam, userId, role);

    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const rawQuery = query as ExamResultsQueryDto & { skip?: number; take?: number };
    const skip = rawQuery.skip ?? (page - 1) * limit;
    const take = rawQuery.take ?? limit;

    const statsFallback = {
      totalAttempts: 0,
      submittedCount: 0,
      inProgressCount: 0,
      cancelledCount: 0,
      averageScore: null,
      highestScore: null,
      lowestScore: null,
    };

    if (query.status) {
      const [attempts, total, summaryStats] = await Promise.all([
        this.prisma.attempt.findMany({
          where: { examId: id, status: query.status },
          skip,
          take,
          orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
          include: {
            user: {
              select: { id: true, email: true, fullName: true, avatar: true },
            },
          },
        }),
        this.prisma.attempt.count({
          where: { examId: id, status: query.status },
        }),
        this.prisma.examSummaryStats.findUnique({ where: { examId: id } }),
      ]);

      const filteredItems = attempts.map((attempt, idx) => ({
        rank: skip + idx + 1,
        id: attempt.id,
        examId: attempt.examId,
        userId: attempt.userId,
        fullName: attempt.user?.fullName ?? 'Thí sinh',
        avatar: attempt.user?.avatar ?? null,
        status: attempt.status,
        score: attempt.score,
        bestScore: attempt.score ?? 0,
        startedAt: attempt.startedAt,
        submittedAt: attempt.submittedAt,
        durationSeconds:
          attempt.submittedAt && attempt.startedAt
            ? Math.max(
                0,
                Math.floor(
                  (attempt.submittedAt.getTime() -
                    attempt.startedAt.getTime()) /
                    1000,
                ),
              )
            : 0,
      }));

      const stats = summaryStats ?? statsFallback;
      const meta = {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      };

      return {
        exam: {
          id: exam.id,
          title: exam.title,
          status: exam.status,
          durationMinutes: exam.durationMinutes,
          enableProctoring: exam.enableProctoring,
          maxViolations: exam.maxViolations,
        },
        items: filteredItems,
        data: filteredItems,
        leaderboard: filteredItems,
        total,
        meta,
        stats,
        summary: stats,
      };
    }

    const [items, total, summaryStats] = await Promise.all([
      this.prisma.examLeaderboard.findMany({
        where: { examId: id },
        skip,
        take,
        orderBy: [{ bestScore: 'desc' }, { durationSeconds: 'asc' }],
      }),
      this.prisma.examLeaderboard.count({ where: { examId: id } }),
      this.prisma.examSummaryStats.findUnique({ where: { examId: id } }),
    ]);

    const rankedItems = items.map((item, idx) => ({
      rank: skip + idx + 1,
      ...item,
    }));

    const stats = summaryStats ?? statsFallback;

    const meta = {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    };

    return {
      exam: {
        id: exam.id,
        title: exam.title,
        status: exam.status,
        durationMinutes: exam.durationMinutes,
        enableProctoring: exam.enableProctoring,
        maxViolations: exam.maxViolations,
      },
      items: rankedItems,
      data: rankedItems,
      leaderboard: rankedItems,
      total,
      meta,
      stats,
      summary: stats,
    };
  }
}
