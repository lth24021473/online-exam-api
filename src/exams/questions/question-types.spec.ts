import { BadRequestException, ConflictException } from '@nestjs/common';
import { AttemptStatus, ExamStatus, QuestionType, Role } from '@prisma/client';
import { AttemptsService } from '../../attempts/attempts.service';
import {
  deserializeBufferedAnswer,
  serializeBufferedAnswer,
} from '../../attempts/attempt-answer-buffer.service';
import { PrismaService } from '../../database/prisma.service';
import { ExamsService } from '../exams.service';
import { QuestionsService } from './questions.service';

describe('TASK-09: Question Types (SINGLE_CHOICE, MULTIPLE_CHOICE, TRUE_FALSE)', () => {
  describe('QuestionsService validation & persistence', () => {
    const examsService = { findOneOrFail: jest.fn() };
    const tx = {
      exam: {
        findUnique: jest.fn().mockResolvedValue({ updatedAt: new Date() }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      question: {
        create: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      attemptAnswer: { count: jest.fn().mockResolvedValue(0) },
    };
    const prisma = {
      question: {
        findUnique: jest.fn(),
      },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const service = new QuestionsService(
      prisma as unknown as PrismaService,
      examsService as unknown as ExamsService,
    );

    beforeEach(() => {
      jest.clearAllMocks();
      examsService.findOneOrFail.mockResolvedValue({
        id: 'exam-1',
        managerId: 'mgr-1',
        status: ExamStatus.DRAFT,
      });
      tx.exam.findUnique.mockResolvedValue({ updatedAt: new Date() });
      tx.exam.updateMany.mockResolvedValue({ count: 1 });
      tx.attemptAnswer.count.mockResolvedValue(0);
      prisma.question.findUnique.mockResolvedValue(null);
      tx.question.create.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: 'q-new', ...data }),
      );
      tx.question.update.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: 'q-1', ...data }),
      );
    });

    it('creates a MULTIPLE_CHOICE question with multiple correct options', async () => {
      await service.create(
        'exam-1',
        'mgr-1',
        {
          type: QuestionType.MULTIPLE_CHOICE,
          content: 'Chọn các số nguyên tố:',
          options: ['2', '3', '4', '5'],
          correctOptionIndices: [0, 1, 3],
          position: 1,
        },
        Role.EXAM_MANAGER,
      );

      expect(tx.question.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: QuestionType.MULTIPLE_CHOICE,
            options: {
              create: [
                { content: '2', position: 0, isCorrect: true },
                { content: '3', position: 1, isCorrect: true },
                { content: '4', position: 2, isCorrect: false },
                { content: '5', position: 3, isCorrect: true },
              ],
            },
          }),
        }),
      );
    });

    it('creates a TRUE_FALSE question with exactly 2 options and 1 correct answer', async () => {
      await service.create(
        'exam-1',
        'mgr-1',
        {
          type: QuestionType.TRUE_FALSE,
          content: 'Trái đất quay quanh Mặt trời.',
          options: ['Đúng', 'Sai'],
          correctOptionIndex: 0,
          position: 2,
        },
        Role.EXAM_MANAGER,
      );

      expect(tx.question.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: QuestionType.TRUE_FALSE,
            options: {
              create: [
                { content: 'Đúng', position: 0, isCorrect: true },
                { content: 'Sai', position: 1, isCorrect: false },
              ],
            },
          }),
        }),
      );
    });

    it('rejects TRUE_FALSE question with more than 2 options', async () => {
      await expect(
        service.create('exam-1', 'mgr-1', {
          type: QuestionType.TRUE_FALSE,
          content: 'Invalid TF',
          options: ['Đúng', 'Sai', 'Không biết'],
          correctOptionIndex: 0,
          position: 1,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects SINGLE_CHOICE question with multiple correctOptionIndices', async () => {
      await expect(
        service.create('exam-1', 'mgr-1', {
          type: QuestionType.SINGLE_CHOICE,
          content: 'Invalid single',
          options: ['A', 'B', 'C'],
          correctOptionIndices: [0, 1],
          position: 1,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects duplicate indices in correctOptionIndices', async () => {
      await expect(
        service.create('exam-1', 'mgr-1', {
          type: QuestionType.MULTIPLE_CHOICE,
          content: 'Duplicate indices',
          options: ['A', 'B', 'C'],
          correctOptionIndices: [0, 0],
          position: 1,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('allows updating a SINGLE_CHOICE question to MULTIPLE_CHOICE', async () => {
      const existing = {
        id: 'q-1',
        examId: 'exam-1',
        type: QuestionType.SINGLE_CHOICE,
        content: 'Old',
        position: 1,
        options: [
          { id: 'o1', content: 'A', position: 0, isCorrect: true },
          { id: 'o2', content: 'B', position: 1, isCorrect: false },
          { id: 'o3', content: 'C', position: 2, isCorrect: false },
        ],
      };
      prisma.question.findUnique.mockResolvedValue(existing);
      tx.question.findFirst.mockResolvedValue(existing);

      await service.update('exam-1', 'q-1', 'mgr-1', {
        type: QuestionType.MULTIPLE_CHOICE,
        correctOptionIndices: [0, 2],
      });

      expect(tx.question.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'q-1' },
          data: expect.objectContaining({
            type: QuestionType.MULTIPLE_CHOICE,
            options: {
              deleteMany: {},
              create: [
                { content: 'A', position: 0, isCorrect: true },
                { content: 'B', position: 1, isCorrect: false },
                { content: 'C', position: 2, isCorrect: true },
              ],
            },
          }),
        }),
      );
    });
  });

  describe('ExamsService.publish with mixed question types', () => {
    let draftExam: any;
    const tx: any = {
      exam: {
        findUnique: jest.fn(),
        updateMany: jest.fn(),
        update: jest.fn(),
      },
      question: {
        findMany: jest.fn(),
      },
    };
    const prisma: any = {
      exam: { findUnique: jest.fn() },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const examsService = new ExamsService(prisma as PrismaService);

    beforeEach(() => {
      jest.clearAllMocks();
      tx.exam.findUnique.mockResolvedValue({ updatedAt: new Date() });
      tx.exam.updateMany.mockResolvedValue({ count: 1 });
      tx.exam.update.mockResolvedValue({ id: 'exam-1', status: ExamStatus.PUBLISHED });
    });

    it('publishes an exam containing SINGLE_CHOICE, TRUE_FALSE, and MULTIPLE_CHOICE questions', async () => {
      draftExam = {
        id: 'exam-1',
        managerId: 'mgr-1',
        status: ExamStatus.DRAFT,
        questions: [
          {
            id: 'q1',
            type: QuestionType.SINGLE_CHOICE,
            content: 'Single',
            options: [
              { content: 'A', isCorrect: true },
              { content: 'B', isCorrect: false },
            ],
          },
          {
            id: 'q2',
            type: QuestionType.TRUE_FALSE,
            content: 'TF',
            options: [
              { content: 'True', isCorrect: true },
              { content: 'False', isCorrect: false },
            ],
          },
          {
            id: 'q3',
            type: QuestionType.MULTIPLE_CHOICE,
            content: 'Multi',
            options: [
              { content: 'A', isCorrect: true },
              { content: 'B', isCorrect: true },
              { content: 'C', isCorrect: false },
            ],
          },
        ],
      };
      prisma.exam.findUnique.mockResolvedValue(draftExam);
      tx.question.findMany.mockResolvedValue(draftExam.questions);

      await expect(
        examsService.publish('exam-1', 'mgr-1', Role.EXAM_MANAGER),
      ).resolves.toMatchObject({ status: ExamStatus.PUBLISHED });
    });

    it('rejects publishing when a TRUE_FALSE question has 3 options', async () => {
      draftExam = {
        id: 'exam-1',
        managerId: 'mgr-1',
        status: ExamStatus.DRAFT,
        questions: [
          {
            id: 'q2',
            type: QuestionType.TRUE_FALSE,
            content: 'Bad TF',
            options: [
              { content: 'True', isCorrect: true },
              { content: 'False', isCorrect: false },
              { content: 'Maybe', isCorrect: false },
            ],
          },
        ],
      };
      prisma.exam.findUnique.mockResolvedValue(draftExam);

      await expect(
        examsService.publish('exam-1', 'mgr-1', Role.EXAM_MANAGER),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('AttemptsService multi-option answer saving & Redis buffer', () => {
    it('serializes and deserializes single and multi-option buffered answers cleanly', () => {
      expect(serializeBufferedAnswer(['opt-1'])).toBe('opt-1');
      expect(deserializeBufferedAnswer('opt-1')).toEqual({
        selectedOptionId: 'opt-1',
      });

      const serializedMulti = serializeBufferedAnswer(['opt-1', 'opt-3']);
      expect(serializedMulti).toBe('["opt-1","opt-3"]');
      expect(deserializeBufferedAnswer(serializedMulti)).toEqual({
        selectedOptionId: 'opt-1',
        selectedOptionIds: ['opt-1', 'opt-3'],
      });
    });

    it('saves multiple selectedOptionIndices for MULTIPLE_CHOICE and rejects multi-select on SINGLE_CHOICE', async () => {
      const repo = {
        findById: jest.fn().mockResolvedValue({
          id: 'att-1',
          userId: 'u-1',
          examId: 'exam-1',
          status: AttemptStatus.IN_PROGRESS,
          deadlineAt: new Date(Date.now() + 60_000),
          shuffledMapping: null,
        }),
        findQuestionInExam: jest.fn(),
        upsertAnswer: jest.fn().mockResolvedValue({
          questionId: 'q-multi',
          selectedOptionId: 'o1',
          selectedOptionIds: ['o1', 'o3'],
          updatedAt: new Date(),
        }),
      };

      const attemptsService = new AttemptsService(repo as any);

      repo.findQuestionInExam.mockResolvedValue({
        id: 'q-multi',
        type: QuestionType.MULTIPLE_CHOICE,
        options: [
          { id: 'o1', position: 0 },
          { id: 'o2', position: 1 },
          { id: 'o3', position: 2 },
        ],
      });

      const saved = await attemptsService.saveAnswer('u-1', 'att-1', 'q-multi', [
        0, 2,
      ]);
      expect(repo.upsertAnswer).toHaveBeenCalledWith(
        'att-1',
        'u-1',
        'q-multi',
        'o1',
        ['o1', 'o3'],
      );
      expect(saved.selectedOptionIndices).toEqual([0, 2]);

      repo.findQuestionInExam.mockResolvedValue({
        id: 'q-single',
        type: QuestionType.SINGLE_CHOICE,
        options: [
          { id: 's1', position: 0 },
          { id: 's2', position: 1 },
        ],
      });

      await expect(
        attemptsService.saveAnswer('u-1', 'att-1', 'q-single', [0, 1]),
      ).rejects.toThrow(ConflictException);
    });
  });
});
