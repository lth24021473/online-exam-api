import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ExamStatus, Prisma, QuestionType, Role } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { lockExamStatus, retryExamWrite } from '../exam-write-conflict';
import { ExamCacheService } from '../exam-cache.service';
import { ExamsService } from '../exams.service';
import { resolveValidCorrectIndices } from '../question-validity';
import { CreateQuestionDto } from './dto/create-question.dto';
import { UpdateQuestionDto } from './dto/update-question.dto';

@Injectable()
export class QuestionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly examsService: ExamsService,
    @Optional()
    private readonly examCache?: ExamCacheService,
  ) {}

  private async assertAccessibleExam(
    examId: string,
    managerId: string,
    role: Role,
    editable = false,
  ) {
    const exam = await this.examsService.findOneOrFail(examId);

    if (role !== Role.ADMIN && exam.managerId !== managerId) {
      throw new ForbiddenException('You do not own this exam');
    }

    if (editable && exam.status !== ExamStatus.DRAFT) {
      throw new BadRequestException('Only DRAFT exams can be modified');
    }

    return exam;
  }

  private findQuestionById(id: string) {
    return this.prisma.question.findUnique({
      where: { id },
      include: {
        options: {
          orderBy: { position: 'asc' },
        },
      },
    });
  }

  private existsByPosition(examId: string, position: number) {
    return this.prisma.question.findUnique({
      where: {
        examId_position: { examId, position },
      },
    });
  }

  async findAll(
    examId: string,
    managerId: string,
    role: Role = Role.EXAM_MANAGER,
  ) {
    await this.assertAccessibleExam(examId, managerId, role);

    return this.prisma.question.findMany({
      where: { examId },
      include: {
        options: {
          orderBy: { position: 'asc' },
        },
      },
      orderBy: { position: 'asc' },
    });
  }

  async findOne(
    examId: string,
    id: string,
    managerId: string,
    role: Role = Role.EXAM_MANAGER,
  ) {
    await this.assertAccessibleExam(examId, managerId, role);

    const question = await this.findQuestionById(id);
    if (!question || question.examId !== examId) {
      throw new NotFoundException('Question not found');
    }

    return question;
  }

  async create(
    examId: string,
    managerId: string,
    dto: CreateQuestionDto,
    role: Role = Role.EXAM_MANAGER,
  ) {
    await this.assertAccessibleExam(examId, managerId, role, true);

    const type = dto.type ?? QuestionType.SINGLE_CHOICE;
    const correctIndices = resolveValidCorrectIndices(
      type,
      dto.options.length,
      dto.correctOptionIndex,
      dto.correctOptionIndices,
    );
    const correctIndexSet = new Set(correctIndices);

    const existing = await this.existsByPosition(examId, dto.position);
    if (existing) {
      throw new BadRequestException(
        'A question with this position already exists',
      );
    }

    const created = await retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        await lockExamStatus(tx, examId, ExamStatus.DRAFT);
        return tx.question.create({
          data: {
            exam: { connect: { id: examId } },
            type,
            content: dto.content,
            position: dto.position,
            options: {
              create: dto.options.map((content, position) => ({
                content,
                position,
                isCorrect: correctIndexSet.has(position),
              })),
            },
          },
          include: {
            options: {
              orderBy: { position: 'asc' },
            },
          },
        });
      }),
    );
    await this.examCache?.invalidate?.(examId);
    return created;
  }

  async update(
    examId: string,
    id: string,
    managerId: string,
    dto: UpdateQuestionDto,
    role: Role = Role.EXAM_MANAGER,
  ) {
    await this.assertAccessibleExam(examId, managerId, role, true);

    const question = await this.findQuestionById(id);
    if (!question || question.examId !== examId) {
      throw new NotFoundException('Question not found');
    }

    const currentCorrectIndices = question.options
      .filter((option) => option.isCorrect)
      .map((option) => option.position);

    if (
      currentCorrectIndices.length === 0 &&
      dto.correctOptionIndex === undefined &&
      dto.correctOptionIndices === undefined
    ) {
      throw new BadRequestException('Question has no correct option');
    }

    const finalType = dto.type ?? question.type ?? QuestionType.SINGLE_CHOICE;
    const finalOptions =
      dto.options ?? question.options.map((option) => option.content);

    const finalCorrectIndices = resolveValidCorrectIndices(
      finalType,
      finalOptions.length,
      dto.correctOptionIndex,
      dto.correctOptionIndices,
      currentCorrectIndices,
    );
    const correctIndexSet = new Set(finalCorrectIndices);

    if (dto.position !== undefined && dto.position !== question.position) {
      const conflict = await this.existsByPosition(examId, dto.position);
      if (conflict) {
        throw new BadRequestException('Position already taken');
      }
    }

    const data: Prisma.QuestionUpdateInput = {};
    if (dto.type !== undefined) data.type = dto.type;
    if (dto.content !== undefined) data.content = dto.content;
    if (dto.position !== undefined) data.position = dto.position;

    if (
      dto.options !== undefined ||
      dto.correctOptionIndex !== undefined ||
      dto.correctOptionIndices !== undefined
    ) {
      data.options = {
        deleteMany: {},
        create: finalOptions.map((content, position) => ({
          content,
          position,
          isCorrect: correctIndexSet.has(position),
        })),
      };
    }

    const updated = await retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        await lockExamStatus(tx, examId, ExamStatus.DRAFT);
        const current = await tx.question.findFirst({ where: { id, examId } });
        if (!current) throw new NotFoundException('Question not found');
        if (
          data.options &&
          (await tx.attemptAnswer.count({ where: { questionId: id } }))
        ) {
          throw new ConflictException(
            'Options referenced by answers cannot be replaced',
          );
        }
        return tx.question.update({
          where: { id },
          data,
          include: {
            options: {
              orderBy: { position: 'asc' },
            },
          },
        });
      }),
    );
    await this.examCache?.invalidate?.(examId);
    return updated;
  }

  async remove(
    examId: string,
    id: string,
    managerId: string,
    role: Role = Role.EXAM_MANAGER,
  ) {
    await this.assertAccessibleExam(examId, managerId, role, true);

    const question = await this.findQuestionById(id);
    if (!question || question.examId !== examId) {
      throw new NotFoundException('Question not found');
    }

    await retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        await lockExamStatus(tx, examId, ExamStatus.DRAFT);
        const current = await tx.question.findFirst({ where: { id, examId } });
        if (!current) throw new NotFoundException('Question not found');
        if (await tx.attemptAnswer.count({ where: { questionId: id } })) {
          throw new ConflictException(
            'Questions referenced by answers cannot be deleted',
          );
        }
        await tx.option.deleteMany({ where: { questionId: id } });
        return tx.question.delete({ where: { id } });
      }),
    );
    await this.examCache?.invalidate?.(examId);
  }
}
