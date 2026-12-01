import { BadRequestException } from '@nestjs/common';
import { ExamStatus, QuestionType, Role } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { ExamsService } from './exams.service';
import {
  resolveValidCorrectIndices,
  validateQuestionForPublish,
} from './question-validity';

describe('QuestionValidity & ExamsService.publish transaction', () => {
  describe('validateQuestionForPublish', () => {
    it('accepts MULTIPLE_CHOICE with >=2 options and >=1 correct option', () => {
      expect(
        validateQuestionForPublish({
          type: QuestionType.MULTIPLE_CHOICE,
          content: 'Pick primes',
          options: [
            { content: '2', isCorrect: true },
            { content: '3', isCorrect: true },
            { content: '4', isCorrect: false },
          ],
        }),
      ).toBe(true);
    });

    it('rejects SINGLE_CHOICE and TRUE_FALSE with !=1 correct option or blank content', () => {
      expect(
        validateQuestionForPublish({
          type: QuestionType.SINGLE_CHOICE,
          content: 'Q',
          options: [
            { content: 'A', isCorrect: true },
            { content: 'B', isCorrect: true },
          ],
        }),
      ).toBe(false);

      expect(
        validateQuestionForPublish({
          type: QuestionType.TRUE_FALSE,
          content: 'TF',
          options: [
            { content: 'T', isCorrect: true },
            { content: 'F', isCorrect: false },
            { content: 'M', isCorrect: false },
          ],
        }),
      ).toBe(false);

      expect(
        validateQuestionForPublish({
          type: QuestionType.MULTIPLE_CHOICE,
          content: '   ',
          options: [
            { content: 'A', isCorrect: true },
            { content: 'B', isCorrect: false },
          ],
        }),
      ).toBe(false);
    });
  });

  describe('resolveValidCorrectIndices', () => {
    it('validates duplicates, bounds, and type-specific rules', () => {
      expect(
        resolveValidCorrectIndices(
          QuestionType.MULTIPLE_CHOICE,
          3,
          undefined,
          [0, 2],
        ),
      ).toEqual([0, 2]);
      expect(() =>
        resolveValidCorrectIndices(QuestionType.SINGLE_CHOICE, 3, undefined, [0, 1]),
      ).toThrow(BadRequestException);
      expect(() =>
        resolveValidCorrectIndices(QuestionType.MULTIPLE_CHOICE, 3, undefined, [1, 1]),
      ).toThrow(BadRequestException);
      expect(() =>
        resolveValidCorrectIndices(QuestionType.SINGLE_CHOICE, 2, 5),
      ).toThrow(BadRequestException);
    });
  });

  describe('ExamsService.publish transactional enforcement', () => {
    it('publishes a DRAFT exam with a multi-correct MULTIPLE_CHOICE question inside lockExamStatus tx', async () => {
      const multiQuestion = {
        id: 'q1',
        type: QuestionType.MULTIPLE_CHOICE,
        content: 'Even numbers?',
        options: [
          { content: '2', isCorrect: true },
          { content: '3', isCorrect: false },
          { content: '4', isCorrect: true },
        ],
      };
      const draftExam = {
        id: 'exam-1',
        managerId: 'mgr-1',
        status: ExamStatus.DRAFT,
        updatedAt: new Date(),
        questions: [multiQuestion],
      };

      const tx = {
        exam: {
          findUnique: jest.fn().mockResolvedValue({ updatedAt: draftExam.updatedAt }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue({ ...draftExam, status: ExamStatus.PUBLISHED }),
        },
        question: {
          findMany: jest.fn().mockResolvedValue([multiQuestion]),
        },
      };

      const prisma = {
        exam: {
          findUnique: jest.fn().mockResolvedValue(draftExam),
        },
        $transaction: jest.fn((cb) => cb(tx)),
      } as unknown as PrismaService;

      const service = new ExamsService(prisma);
      const published = await service.publish('exam-1', 'mgr-1', Role.EXAM_MANAGER);

      expect(published.status).toBe(ExamStatus.PUBLISHED);
      expect(tx.exam.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'exam-1', status: ExamStatus.DRAFT } }),
      );
    });
  });
});
