import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ExamStatus, Prisma, QuestionType, Role } from '@prisma/client';
import { ExamsRepository } from './exams.repository';
import {
  CachedExamView,
  ExamCacheService,
} from './exam-cache.service';
import { CreateExamDto } from './dto/create-exam.dto';
import { UpdateExamDto } from './dto/update-exam.dto';
import { ReopenExamDto } from './dto/reopen-exam.dto';
import { ExamResultsQueryDto } from './dto/exam-results-query.dto';

type ExamWithQuestions = NonNullable<
  Awaited<ReturnType<ExamsRepository['findById']>>
>;

@Injectable()
export class ExamsService {
  constructor(
    private readonly examsRepository: ExamsRepository,
    @Optional()
    private readonly examCache?: ExamCacheService,
  ) {}

  async findOneOrFail(id: string) {
    const exam = await this.examsRepository.findById(id);
    if (!exam) throw new NotFoundException('Exam not found');
    return exam;
  }

  private assertOwner(exam: { managerId: string }, userId: string, role: Role) {
    if (role === Role.ADMIN) return; // ADMIN bypasses ownership
    if (exam.managerId !== userId)
      throw new ForbiddenException('You do not own this exam');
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
    const maxAttempts = exam.maxAttempts ?? 1;
    const attemptsUsed = stats?.attemptsUsed ?? 0;
    const remainingAttempts = Math.max(0, maxAttempts - attemptsUsed);
    const hasActiveAttempt = stats?.hasActiveAttempt ?? false;
    return {
      ...rest,
      requiresAccessCode: Boolean(accessCode && accessCode.trim().length > 0),
      attemptsUsed,
      remainingAttempts,
      hasActiveAttempt,
    };
  }

  async create(managerId: string, dto: CreateExamDto, role?: Role) {
    if (dto.classroomId) {
      const classroom = await this.examsRepository.findClassroomById(
        dto.classroomId,
      );
      if (!classroom) {
        throw new NotFoundException('Lớp học không tồn tại');
      }
      if (role !== Role.ADMIN && classroom.managerId !== managerId) {
        throw new ForbiddenException('Bạn không quản lý lớp học này');
      }
    }

    const opensAt = dto.opensAt ? new Date(dto.opensAt) : null;
    const closesAt = dto.closesAt ? new Date(dto.closesAt) : null;
    this.validateSchedule(opensAt, closesAt);

    const accessCode = this.normalizeAccessCode(dto.accessCode);

    return this.examsRepository.create({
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
      manager: { connect: { id: managerId } },
      ...(dto.classroomId
        ? { classroom: { connect: { id: dto.classroomId } } }
        : {}),
    });
  }

  async findAll(userId: string, role: Role) {
    if (role === Role.ADMIN) return this.examsRepository.findAll();
    if (role === Role.EXAM_MANAGER)
      return this.examsRepository.findManyByManager(userId);
    const exams = await this.examsRepository.findManyPublished();
    if (typeof this.examsRepository.getStudentAttemptStatsForExams === 'function') {
      const statsMap =
        await this.examsRepository.getStudentAttemptStatsForExams(
          userId,
          exams.map((exam) => exam.id),
        );
      return exams.map((exam) =>
        this.sanitizeExamForStudent(exam, statsMap.get(exam.id)),
      );
    }
    return exams.map((exam) => {
      if ('accessCode' in exam) {
        return this.sanitizeExamForStudent(exam);
      }
      return exam;
    });
  }

  async findByClassroom(
    classroomId: string,
    userRole: Role,
    userId?: string,
  ) {
    const exams = await this.examsRepository.findByClassroom(
      classroomId,
      userRole,
    );
    if (userRole !== Role.STUDENT) {
      return exams;
    }
    if (
      userId &&
      typeof this.examsRepository.getStudentAttemptStatsForExams === 'function'
    ) {
      const statsMap =
        await this.examsRepository.getStudentAttemptStatsForExams(
          userId,
          exams.map((exam) => exam.id),
        );
      return exams.map((exam) =>
        this.sanitizeExamForStudent(exam, statsMap.get(exam.id)),
      );
    }
    return exams.map((exam) => {
      if ('accessCode' in exam) {
        return this.sanitizeExamForStudent(exam);
      }
      return exam;
    });
  }

  async findOne(id: string, userId: string, role: Role) {
    const isStudent = role === Role.STUDENT;
    const cached = isStudent
      ? await this.examCache?.getStudentExam?.(id)
      : await this.examCache?.getGradingExam?.(id);

    const exam = cached ? this.fromCachedView(cached) : await this.findOneOrFail(id);
    if (!cached) {
      // Students only ever fill the sanitized view; managers/admins fill the
      // grading view. Never mix the two or cached answers could leak.
      if (isStudent) {
        await this.examCache?.setStudentExam?.(
          id,
          this.toCachedView(exam as ExamWithQuestions, true),
        );
      } else {
        await this.examCache?.setGradingExam?.(
          id,
          this.toCachedView(exam as ExamWithQuestions, false),
        );
      }
    }

    if (exam.classroomId) {
      const isOwner = exam.managerId === userId;
      const isAdmin = role === Role.ADMIN;
      const isMember = await this.examsRepository.isClassroomMember(
        exam.classroomId,
        userId,
      );
      if (!isOwner && !isAdmin && !isMember) {
        throw new ForbiddenException(
          'Đề thi này chỉ dành cho học sinh trong lớp',
        );
      }
    }

    if (role === Role.ADMIN) return exam;
    if (role === Role.EXAM_MANAGER) {
      this.assertOwner(exam, userId, role);
    } else if (exam.status !== ExamStatus.PUBLISHED) {
      throw new ForbiddenException('Exam is not published');
    }
    if (isStudent) {
      return this.toStudentView(exam);
    }
    return exam;
  }

  /** Strip the answer key from every question before it leaves the service. */
  private toStudentView(exam: {
    questions: Array<{
      id: string;
      content: string;
      position: number;
      options: Array<{ id: string; content: string; position: number }>;
    }>;
  }) {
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
    exam: ExamWithQuestions,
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
    if (dto.enableProctoring !== undefined) updateData.enableProctoring = dto.enableProctoring;
    if (dto.maxViolations !== undefined) updateData.maxViolations = dto.maxViolations;

    if (exam.status === ExamStatus.DRAFT) {
      if (dto.durationMinutes !== undefined) updateData.durationMinutes = dto.durationMinutes;
      const updated = await this.examsRepository.update(
        id,
        updateData,
        ExamStatus.DRAFT,
      );
      await this.examCache?.invalidate?.(id);
      return updated;
    }
    if (dto.durationMinutes !== undefined) {
      throw new BadRequestException('Duration cannot be modified after publish');
    }
    const updated = await this.examsRepository.update(
      id,
      updateData,
      exam.status,
    );
    await this.examCache?.invalidate?.(id);
    return updated;
  }

  async remove(id: string, managerId: string, role: Role) {
    const exam = await this.findOneOrFail(id);
    this.assertOwner(exam, managerId, role);
    await this.examsRepository.delete(id);
    await this.examCache?.invalidate?.(id);
  }

  async publish(id: string, managerId: string, role: Role) {
    const exam = await this.findOneOrFail(id);
    this.assertOwner(exam, managerId, role);
    if (exam.status !== ExamStatus.DRAFT)
      throw new BadRequestException('Only DRAFT exams can be published');
    if (exam.questions.length === 0)
      throw new BadRequestException(
        'Exam must have at least one question before publishing',
      );
    if (
      exam.questions.some((question) => {
        const type = question.type ?? QuestionType.SINGLE_CHOICE;
        const correctCount = question.options.filter(
          (option) => option.isCorrect,
        ).length;
        if (
          !question.content.trim() ||
          question.options.some((option) => !option.content.trim())
        ) {
          return true;
        }
        if (type === QuestionType.TRUE_FALSE) {
          return question.options.length !== 2 || correctCount !== 1;
        }
        if (type === QuestionType.MULTIPLE_CHOICE) {
          return question.options.length < 2 || correctCount < 1;
        }
        return question.options.length < 2 || correctCount !== 1;
      })
    ) {
      throw new BadRequestException(
        'Each question must have valid options and correct answer(s) for its question type',
      );
    }
    const published = await this.examsRepository.publish(id);
    await this.examCache?.invalidate?.(id);
    return published;
  }

  async close(id: string, managerId: string, role: Role) {
    const exam = await this.findOneOrFail(id);
    this.assertOwner(exam, managerId, role);
    if (exam.status !== ExamStatus.PUBLISHED)
      throw new BadRequestException('Only PUBLISHED exams can be closed');
    const closed = await this.examsRepository.close(id);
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
    if (exam.status !== ExamStatus.CLOSED)
      throw new BadRequestException('Only CLOSED exams can be reopened');
    const closesAt = dto?.closesAt ? new Date(dto.closesAt) : undefined;
    const reopened = await this.examsRepository.reopen(id, closesAt);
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
    return {
      exam: {
        id: exam.id,
        title: exam.title,
        status: exam.status,
        durationMinutes: exam.durationMinutes,
        enableProctoring: exam.enableProctoring,
        maxViolations: exam.maxViolations,
      },
      ...(await this.examsRepository.listResults(id, query)),
    };
  }
}
