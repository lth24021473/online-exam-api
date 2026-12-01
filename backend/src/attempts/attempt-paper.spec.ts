import { ConflictException } from '@nestjs/common';
import { QuestionType } from '@prisma/client';
import {
  buildResultReview,
  buildSessionPaper,
  calculateAttemptScore,
  generateShuffledMapping,
  isShuffledMapping,
  resolveSelectionToOptionIds,
  shuffleArray,
  type GradingQuestion,
  type PaperQuestion,
} from './attempt-paper';

describe('attempt-paper (pure in-process paper presentation, selection & grading)', () => {
  describe('shuffleArray, generateShuffledMapping & isShuffledMapping', () => {
    it('handles empty and single-element arrays without mutating input', () => {
      expect(shuffleArray([])).toEqual([]);
      expect(shuffleArray(['a'])).toEqual(['a']);

      const original = [1, 2, 3, 4, 5, 6, 7, 8];
      const copy = [...original];
      const shuffled = shuffleArray(original);
      expect(original).toEqual(copy);
      expect([...shuffled].sort((a, b) => a - b)).toEqual(original);
    });

    it('produces distinct permutations across runs', () => {
      const items = Array.from({ length: 20 }, (_, i) => i + 1);
      const seen = new Set<string>();
      for (let i = 0; i < 10; i++) {
        seen.add(shuffleArray(items).join(','));
      }
      expect(seen.size).toBeGreaterThan(1);
    });

    it('generates and validates ShuffledMapping structures', () => {
      const mapping = generateShuffledMapping([
        { id: 'q1', options: [{ id: 'o1' }, { id: 'o2' }, { id: 'o3' }] },
        { id: 'q2', options: [{ id: 'o4' }, { id: 'o5' }] },
      ]);
      expect(isShuffledMapping(mapping)).toBe(true);
      expect(mapping.map((m) => m.questionId).sort()).toEqual(['q1', 'q2']);
      expect(mapping.find((m) => m.questionId === 'q1')!.optionIds.sort()).toEqual([
        'o1',
        'o2',
        'o3',
      ]);

      expect(isShuffledMapping(null)).toBe(false);
      expect(isShuffledMapping([])).toBe(false);
      expect(isShuffledMapping([{ questionId: 123, optionIds: [] }])).toBe(false);
      expect(isShuffledMapping([{ questionId: 'q1', optionIds: [123] }])).toBe(false);
    });
  });

  describe('resolveSelectionToOptionIds', () => {
    const qSingle = {
      id: 'q1',
      type: QuestionType.SINGLE_CHOICE,
      options: [
        { id: 'opt1-a', position: 0 },
        { id: 'opt1-b', position: 1 },
        { id: 'opt1-c', position: 2 },
      ],
    };

    it('resolves display indices in shuffled and unshuffled modes', () => {
      const mapping = [
        { questionId: 'q1', optionIds: ['opt1-c', 'opt1-a', 'opt1-b'] },
      ];
      expect(resolveSelectionToOptionIds(qSingle, 1, mapping)).toEqual({
        selectedOptionIds: ['opt1-a'],
        selectedOptionIndices: [1],
        isMulti: false,
      });
      expect(resolveSelectionToOptionIds(qSingle, 1, null)).toEqual({
        selectedOptionIds: ['opt1-b'],
        selectedOptionIndices: [1],
        isMulti: false,
      });
    });

    it('enforces single-choice vs multi-choice and bounds validation', () => {
      expect(() => resolveSelectionToOptionIds(qSingle, [0, 1], null)).toThrow(
        ConflictException,
      );
      expect(() => resolveSelectionToOptionIds(qSingle, 5, null)).toThrow(
        ConflictException,
      );

      const qMulti = {
        ...qSingle,
        type: QuestionType.MULTIPLE_CHOICE,
      };
      expect(resolveSelectionToOptionIds(qMulti, [2, 0, 2], null)).toEqual({
        selectedOptionIds: ['opt1-c', 'opt1-a'],
        selectedOptionIndices: [2, 0],
        isMulti: true,
      });
    });
  });

  describe('calculateAttemptScore', () => {
    const mockQuestions: GradingQuestion[] = [
      {
        id: 'q1',
        options: [
          { id: 'opt1_1', isCorrect: true },
          { id: 'opt1_2', isCorrect: false },
        ],
      },
      {
        id: 'q2',
        options: [
          { id: 'opt2_1', isCorrect: false },
          { id: 'opt2_2', isCorrect: true },
        ],
      },
    ];

    it('calculates full, partial, unanswered, rounded, and zero scores', () => {
      expect(
        calculateAttemptScore(mockQuestions, [
          { questionId: 'q1', selectedOptionId: 'opt1_1' },
          { questionId: 'q2', selectedOptionId: 'opt2_2' },
        ]),
      ).toEqual({ score: 10, correctCount: 2, incorrectCount: 0 });

      expect(
        calculateAttemptScore(mockQuestions, [
          { questionId: 'q1', selectedOptionId: 'opt1_1' },
        ]),
      ).toEqual({ score: 5, correctCount: 1, incorrectCount: 1 });

      expect(
        calculateAttemptScore(
          mockQuestions,
          [{ questionId: 'q1', selectedOptionId: 'opt1_1' }],
          4,
        ),
      ).toEqual({ score: 2.5, correctCount: 1, incorrectCount: 3 });

      expect(calculateAttemptScore([], [])).toEqual({
        score: 0,
        correctCount: 0,
        incorrectCount: 0,
      });

      const three: GradingQuestion[] = [
        { id: '1', options: [{ id: 'a', isCorrect: true }] },
        { id: '2', options: [{ id: 'b', isCorrect: true }] },
        { id: '3', options: [{ id: 'c', isCorrect: true }] },
      ];
      expect(
        calculateAttemptScore(three, [{ questionId: '1', selectedOptionId: 'a' }]),
      ).toEqual({ score: 3.33, correctCount: 1, incorrectCount: 2 });
    });

    it('grades MULTIPLE_CHOICE with partial credit and penalty clamped to 0', () => {
      const multi: GradingQuestion = {
        id: 'q_multi',
        type: QuestionType.MULTIPLE_CHOICE,
        options: [
          { id: 'm1', isCorrect: true },
          { id: 'm2', isCorrect: true },
          { id: 'm3', isCorrect: false },
          { id: 'm4', isCorrect: false },
        ],
      };

      expect(
        calculateAttemptScore([multi], [
          { questionId: 'q_multi', selectedOptionId: 'm1', selectedOptionIds: ['m1', 'm2'] },
        ]),
      ).toEqual({ score: 10, correctCount: 1, incorrectCount: 0 });

      expect(
        calculateAttemptScore([multi], [
          { questionId: 'q_multi', selectedOptionId: 'm1', selectedOptionIds: ['m1'] },
        ]),
      ).toEqual({ score: 5, correctCount: 0, incorrectCount: 1 });

      expect(
        calculateAttemptScore([multi], [
          { questionId: 'q_multi', selectedOptionId: 'm1', selectedOptionIds: ['m1', 'm2', 'm3'] },
        ]),
      ).toEqual({ score: 5, correctCount: 0, incorrectCount: 1 });

      expect(
        calculateAttemptScore([multi], [
          { questionId: 'q_multi', selectedOptionId: 'm3', selectedOptionIds: ['m3'] },
        ]),
      ).toEqual({ score: 0, correctCount: 0, incorrectCount: 1 });
    });

    it('throws ConflictException when a question has invalid answer key configuration', () => {
      expect(() =>
        calculateAttemptScore(
          [{ id: 'bad', options: [{ id: 'a', isCorrect: false }] }],
          [],
        ),
      ).toThrow('Each question must have one correct option');

      expect(() =>
        calculateAttemptScore(
          [
            {
              id: 'bad_multi',
              type: QuestionType.MULTIPLE_CHOICE,
              options: [{ id: 'a', isCorrect: false }],
            },
          ],
          [],
        ),
      ).toThrow(ConflictException);
    });
  });

  describe('buildSessionPaper & buildResultReview', () => {
    const questions: (PaperQuestion & GradingQuestion)[] = [
      {
        id: 'q1',
        type: QuestionType.SINGLE_CHOICE,
        content: '1 + 1?',
        position: 1,
        options: [
          { id: 'o1a', content: '2', position: 0, isCorrect: true },
          { id: 'o1b', content: '3', position: 1, isCorrect: false },
        ],
      },
      {
        id: 'q2',
        type: QuestionType.TRUE_FALSE,
        content: '2 > 1?',
        position: 2,
        options: [
          { id: 'o2a', content: 'False', position: 0, isCorrect: false },
          { id: 'o2b', content: 'True', position: 1, isCorrect: true },
        ],
      },
    ];

    it('presents shuffled session and graded review with aligned display indices', () => {
      const mapping = [
        { questionId: 'q2', optionIds: ['o2b', 'o2a'] },
        { questionId: 'q1', optionIds: ['o1b', 'o1a'] },
      ];
      const answers = [
        {
          questionId: 'q1',
          selectedOptionId: 'o1a',
          selectedOption: { position: 0 },
        },
      ];

      const session = buildSessionPaper(questions, answers, mapping);
      expect(session.questions.map((q) => q.id)).toEqual(['q2', 'q1']);
      expect(session.questions[0].options).toEqual(['True', 'False']);
      expect(session.answers).toEqual([
        { questionId: 'q1', selectedOptionIndex: 1, selectedOptionIndices: [1] },
      ]);

      const review = buildResultReview(questions, answers, mapping);
      expect(review[0]).toMatchObject({
        id: 'q2',
        position: 1,
        selectedOptionIndex: null,
        correctOptionIndex: 0,
        isCorrect: false,
      });
      expect(review[1]).toMatchObject({
        id: 'q1',
        position: 2,
        selectedOptionIndex: 1,
        correctOptionIndex: 1,
        earnedCredit: 1,
        isCorrect: true,
      });
    });

    it('presents unshuffled session and review using DB positions', () => {
      const answers = [
        {
          questionId: 'q2',
          selectedOptionId: 'o2b',
          selectedOption: { position: 1 },
        },
      ];
      const review = buildResultReview(questions, answers, null);
      expect(review[1]).toMatchObject({
        id: 'q2',
        position: 2,
        selectedOptionIndex: 1,
        correctOptionIndex: 1,
        isCorrect: true,
      });
    });
  });
});
