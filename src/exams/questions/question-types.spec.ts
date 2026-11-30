import { BadRequestException, ConflictException } from '@nestjs/common';
import { AttemptStatus, ExamStatus, QuestionType, Role } from '@prisma/client';
import { QuestionsService } from './questions.service';
import { ExamsService } from '../exams.service';
import { AttemptsService } from '../../attempts/attempts.service';
import {
  deserializeBufferedAnswer,
  serializeBufferedAnswer,
} from '../../attempts/answer-save.worker';

describe('TASK-09: Question Types (SINGLE_CHOICE, MULTIPLE_CHOICE, TRUE_FALSE)', () => {
  describe('QuestionsService validation & persistence', () => {
    const examsService = {
      findOneOrFail: jest.fn(),
    };
    const questionsRepo = {
      existsByPosition: jest.fn(),
      create: jest.fn(),
      findById: jest.fn(),
      update: jest.fn(),
    };
    const service = new QuestionsService(
      questionsRepo as any,
      examsService as any,
    );

    beforeEach(() => {
      jest.clearAllMocks();
      examsService.findOneOrFail.mockResolvedValue({
        id: 'exam-1',
        managerId: 'mgr-1',
        status: ExamStatus.DRAFT,
      });
      questionsRepo.existsByPosition.mockResolvedValue(null);
      questionsRepo.create.mockImplementation((_examId, data) =>
        Promise.resolve({ id: 'q-new', ...data }),
      );
      questionsRepo.update.mockImplementation((_examId, _id, data) =>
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

      expect(questionsRepo.create).toHaveBeenCalledWith(
        'exam-1',
        expect.objectContaining({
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

      expect(questionsRepo.create).toHaveBeenCalledWith(
        'exam-1',
        expect.objectContaining({
          type: QuestionType.TRUE_FALSE,
          options: {
            create: [
              { content: 'Đúng', position: 0, isCorrect: true },
              { content: 'Sai', position: 1, isCorrect: false },
            ],
          },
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
      questionsRepo.findById.mockResolvedValue({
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
      });

      await service.update('exam-1', 'q-1', 'mgr-1', {
        type: QuestionType.MULTIPLE_CHOICE,
        correctOptionIndices: [0, 2],
      });

      expect(questionsRepo.update).toHaveBeenCalledWith(
        'exam-1',
        'q-1',
        expect.objectContaining({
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
      );
    });
  });

  describe('ExamsService.publish with mixed question types', () => {
    const examsRepo = {
      findById: jest.fn(),
      publish: jest.fn(),
    };
    const examsService = new ExamsService(examsRepo as any);

    beforeEach(() => {
      jest.clearAllMocks();
      examsRepo.publish.mockResolvedValue({ id: 'exam-1', status: ExamStatus.PUBLISHED });
    });

    it('publishes an exam containing SINGLE_CHOICE, TRUE_FALSE, and MULTIPLE_CHOICE questions', async () => {
      examsRepo.findById.mockResolvedValue({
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
      });

      await expect(
        examsService.publish('exam-1', 'mgr-1', Role.EXAM_MANAGER),
      ).resolves.toMatchObject({ status: ExamStatus.PUBLISHED });
    });

    it('rejects publishing when a TRUE_FALSE question has 3 options', async () => {
      examsRepo.findById.mockResolvedValue({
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
      });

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

      // 1. MULTIPLE_CHOICE accepts [0, 2]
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

      // 2. SINGLE_CHOICE rejects [0, 1]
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
