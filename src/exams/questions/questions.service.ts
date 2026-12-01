import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ExamStatus, Prisma, QuestionType, Role } from '@prisma/client';

import { ExamsService } from '../exams.service';
import { ExamCacheService } from '../exam-cache.service';
import { QuestionsRepository } from './questions.repository';
import { CreateQuestionDto } from './dto/create-question.dto';
import { UpdateQuestionDto } from './dto/update-question.dto';

@Injectable()
export class QuestionsService {
  constructor(
    private readonly questionsRepository: QuestionsRepository,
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

  async findAll(
    examId: string,
    managerId: string,
    role: Role = Role.EXAM_MANAGER,
  ) {
    await this.assertAccessibleExam(examId, managerId, role);

    return this.questionsRepository.findByExam(examId);
  }

  async findOne(
    examId: string,
    id: string,
    managerId: string,
    role: Role = Role.EXAM_MANAGER,
  ) {
    await this.assertAccessibleExam(examId, managerId, role);

    const question = await this.questionsRepository.findById(id);

    if (!question || question.examId !== examId) {
      throw new NotFoundException('Question not found');
    }

    return question;
  }

  private resolveCorrectIndices(
    type: QuestionType,
    optionsLength: number,
    correctOptionIndex?: number,
    correctOptionIndices?: number[],
    fallbackIndices?: number[],
  ): number[] {
    let rawIndices: number[];

    if (correctOptionIndices !== undefined) {
      rawIndices = correctOptionIndices;
    } else if (correctOptionIndex !== undefined) {
      rawIndices = [correctOptionIndex];
    } else if (fallbackIndices !== undefined && fallbackIndices.length > 0) {
      rawIndices = fallbackIndices;
    } else {
      throw new BadRequestException(
        'correctOptionIndex or correctOptionIndices is required',
      );
    }

    const uniqueIndices = Array.from(new Set(rawIndices));
    if (uniqueIndices.length !== rawIndices.length) {
      throw new BadRequestException(
        'correctOptionIndices must not contain duplicate values',
      );
    }

    if (uniqueIndices.some((idx) => idx < 0 || idx >= optionsLength)) {
      throw new BadRequestException('correctOptionIndex is out of range');
    }

    if (type === QuestionType.TRUE_FALSE) {
      if (optionsLength !== 2) {
        throw new BadRequestException(
          'TRUE_FALSE question must have exactly 2 options',
        );
      }
      if (uniqueIndices.length !== 1) {
        throw new BadRequestException(
          'TRUE_FALSE question must have exactly one correct option',
        );
      }
    } else if (type === QuestionType.SINGLE_CHOICE) {
      if (optionsLength < 2) {
        throw new BadRequestException(
          'SINGLE_CHOICE question must have at least 2 options',
        );
      }
      if (uniqueIndices.length !== 1) {
        throw new BadRequestException(
          'SINGLE_CHOICE question must have exactly one correct option',
        );
      }
    } else if (type === QuestionType.MULTIPLE_CHOICE) {
      if (optionsLength < 2) {
        throw new BadRequestException(
          'MULTIPLE_CHOICE question must have at least 2 options',
        );
      }
      if (uniqueIndices.length < 1) {
        throw new BadRequestException(
          'MULTIPLE_CHOICE question must have at least one correct option',
        );
      }
    }

    return uniqueIndices;
  }

  async create(
    examId: string,
    managerId: string,
    dto: CreateQuestionDto,
    role: Role = Role.EXAM_MANAGER,
  ) {
    await this.assertAccessibleExam(examId, managerId, role, true);

    const type = dto.type ?? QuestionType.SINGLE_CHOICE;
    const correctIndices = this.resolveCorrectIndices(
      type,
      dto.options.length,
      dto.correctOptionIndex,
      dto.correctOptionIndices,
    );
    const correctIndexSet = new Set(correctIndices);

    const existing = await this.questionsRepository.existsByPosition(
      examId,
      dto.position,
    );

    if (existing) {
      throw new BadRequestException(
        'A question with this position already exists',
      );
    }

    const created = await this.questionsRepository.create(examId, {
      exam: {
        connect: {
          id: examId,
        },
      },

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
    });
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

    const question = await this.questionsRepository.findById(id);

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

    const finalCorrectIndices = this.resolveCorrectIndices(
      finalType,
      finalOptions.length,
      dto.correctOptionIndex,
      dto.correctOptionIndices,
      currentCorrectIndices,
    );
    const correctIndexSet = new Set(finalCorrectIndices);

    if (dto.position !== undefined && dto.position !== question.position) {
      const conflict = await this.questionsRepository.existsByPosition(
        examId,
        dto.position,
      );

      if (conflict) {
        throw new BadRequestException('Position already taken');
      }
    }

    const data: Prisma.QuestionUpdateInput = {};

    if (dto.type !== undefined) {
      data.type = dto.type;
    }

    if (dto.content !== undefined) {
      data.content = dto.content;
    }

    if (dto.position !== undefined) {
      data.position = dto.position;
    }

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

    const updated = await this.questionsRepository.update(examId, id, data);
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

    const question = await this.questionsRepository.findById(id);

    if (!question || question.examId !== examId) {
      throw new NotFoundException('Question not found');
    }

    await this.questionsRepository.delete(examId, id);
    await this.examCache?.invalidate?.(examId);
  }
}
