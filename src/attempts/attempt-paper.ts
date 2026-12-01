import { ConflictException } from '@nestjs/common';
import { QuestionType } from '@prisma/client';
import { randomInt } from 'node:crypto';

export const MAX_SCORE = 10;

export interface ShuffledQuestionOrder {
  questionId: string;
  optionIds: string[];
}

export type ShuffledMapping = ShuffledQuestionOrder[];

export interface PaperOption {
  id: string;
  content: string;
  position: number;
  isCorrect?: boolean;
}

export interface PaperQuestion {
  id: string;
  type?: QuestionType | null;
  content: string;
  position: number;
  options: PaperOption[];
}

export interface GradingQuestion {
  id: string;
  type?: QuestionType | null;
  content?: string;
  position?: number;
  options: {
    id: string;
    content?: string;
    position?: number;
    isCorrect: boolean;
  }[];
}

export interface GradingAnswer {
  questionId: string;
  selectedOptionId: string;
  selectedOptionIds?: string[];
  selectedOption?: { position: number };
}

export interface GradingResult {
  score: number;
  correctCount: number;
  incorrectCount: number;
}

export function shuffleArray<T>(items: readonly T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function generateShuffledMapping(
  questions: { id: string; options: { id: string }[] }[],
): ShuffledMapping {
  const shuffledQuestions = shuffleArray(questions);
  return shuffledQuestions.map((q) => ({
    questionId: q.id,
    optionIds: shuffleArray(q.options).map((o) => o.id),
  }));
}

export function isShuffledMapping(value: unknown): value is ShuffledMapping {
  if (!Array.isArray(value) || value.length === 0) return false;
  return value.every(
    (item) =>
      item &&
      typeof item === 'object' &&
      typeof (item as any).questionId === 'string' &&
      Array.isArray((item as any).optionIds) &&
      (item as any).optionIds.every((id: unknown) => typeof id === 'string'),
  );
}

export function resolveSelectedOptionIds(answer?: GradingAnswer): string[] {
  if (!answer) return [];
  if (
    Array.isArray(answer.selectedOptionIds) &&
    answer.selectedOptionIds.length > 0
  ) {
    return Array.from(new Set(answer.selectedOptionIds));
  }
  return answer.selectedOptionId ? [answer.selectedOptionId] : [];
}

/**
 * Evaluates a single question and returns a credit in [0, 1].
 * - SINGLE_CHOICE / TRUE_FALSE: 1 if exact match with the single correct option, else 0.
 * - MULTIPLE_CHOICE (Partial Credit): max(0, (rightSelected - wrongSelected) / totalCorrect).
 */
export function evaluateQuestionCredit(
  question: GradingQuestion,
  selectedIds: string[],
): { credit: number; isCorrect: boolean } {
  const type = question.type ?? QuestionType.SINGLE_CHOICE;
  const correctIds = question.options
    .filter((o) => o.isCorrect)
    .map((o) => o.id);

  if (type === QuestionType.MULTIPLE_CHOICE) {
    if (correctIds.length < 1) {
      throw new ConflictException(
        'Each multiple-choice question must have at least one correct option',
      );
    }
    if (selectedIds.length === 0) {
      return { credit: 0, isCorrect: false };
    }
    const correctSet = new Set(correctIds);
    const uniqueSelected = Array.from(new Set(selectedIds));
    let rightSelected = 0;
    let wrongSelected = 0;
    for (const id of uniqueSelected) {
      if (correctSet.has(id)) {
        rightSelected += 1;
      } else {
        wrongSelected += 1;
      }
    }
    const rawCredit = (rightSelected - wrongSelected) / correctIds.length;
    const credit = Math.max(0, Math.min(1, rawCredit));
    return {
      credit,
      isCorrect: rightSelected === correctIds.length && wrongSelected === 0,
    };
  }

  if (correctIds.length !== 1) {
    throw new ConflictException('Each question must have one correct option');
  }

  const isExact =
    selectedIds.length === 1 && selectedIds[0] === correctIds[0];
  return {
    credit: isExact ? 1 : 0,
    isCorrect: isExact,
  };
}

export function calculateAttemptScore(
  questions: GradingQuestion[],
  answers: GradingAnswer[],
  totalQuestions?: number,
): GradingResult {
  const answerByQuestion = new Map<string, GradingAnswer>();
  for (const answer of answers) {
    answerByQuestion.set(answer.questionId, answer);
  }

  let earnedPoints = 0;
  let correctCount = 0;

  for (const question of questions) {
    const selectedIds = resolveSelectedOptionIds(
      answerByQuestion.get(question.id),
    );
    const { credit, isCorrect } = evaluateQuestionCredit(question, selectedIds);
    earnedPoints += credit;
    if (isCorrect) {
      correctCount += 1;
    }
  }

  const total = totalQuestions ?? questions.length;
  const incorrectCount = total ? total - correctCount : 0;
  const score = total
    ? Math.round((earnedPoints / total) * MAX_SCORE * 100) / 100
    : 0;

  return {
    score,
    correctCount,
    incorrectCount,
  };
}

export function resolveSelectionToOptionIds(
  question: {
    id: string;
    type?: QuestionType | null;
    options: { id: string; position: number }[];
  },
  selection: number | number[],
  shuffledMapping?: unknown,
): {
  selectedOptionIds: string[];
  selectedOptionIndices: number[];
  isMulti: boolean;
} {
  const questionType = question.type ?? QuestionType.SINGLE_CHOICE;
  const rawIndices = Array.isArray(selection) ? selection : [selection];
  const selectedOptionIndices = Array.from(new Set(rawIndices));

  if (selectedOptionIndices.length === 0) {
    throw new ConflictException('Selected option does not exist');
  }

  if (
    questionType !== QuestionType.MULTIPLE_CHOICE &&
    selectedOptionIndices.length !== 1
  ) {
    throw new ConflictException(
      'Single-choice question accepts only one selected option',
    );
  }

  const orderedOptionIds = resolveOrderedOptionIdsForQuestion(
    question,
    shuffledMapping,
  );
  const selectedOptionIds: string[] = [];

  for (const idx of selectedOptionIndices) {
    if (!Number.isInteger(idx) || idx < 0) {
      throw new ConflictException('Selected option does not exist');
    }
    const optId = orderedOptionIds(idx);
    if (!optId) {
      throw new ConflictException('Selected option does not exist');
    }
    selectedOptionIds.push(optId);
  }

  const isMulti =
    questionType === QuestionType.MULTIPLE_CHOICE ||
    selectedOptionIds.length > 1;

  return { selectedOptionIds, selectedOptionIndices, isMulti };
}

function resolveOrderedOptionIdsForQuestion(
  question: { id: string; options: { id: string; position: number }[] },
  shuffledMapping?: unknown,
): (displayIndex: number) => string | undefined {
  if (isShuffledMapping(shuffledMapping)) {
    const qMap = shuffledMapping.find((m) => m.questionId === question.id);
    if (!qMap) {
      throw new ConflictException('Selected option does not exist');
    }
    const validIds = new Set(question.options.map((o) => o.id));
    return (displayIndex: number) => {
      if (displayIndex >= qMap.optionIds.length) return undefined;
      const optId = qMap.optionIds[displayIndex];
      return validIds.has(optId) ? optId : undefined;
    };
  }

  const byPosition = new Map(question.options.map((o) => [o.position, o.id]));
  return (displayIndex: number) => byPosition.get(displayIndex);
}

interface NormalizedPaperEntry<Q extends PaperQuestion> {
  question: Q;
  displayPosition: number;
  orderedOptions: Q['options'];
  toDisplayIndices: (optionIds: string[]) => number[];
}

function normalizePaperEntries<Q extends PaperQuestion>(
  questions: Q[],
  shuffledMapping?: unknown,
): {
  entries: NormalizedPaperEntry<Q>[];
  toDisplayIndicesForQuestion: (
    questionId: string,
    optionIds: string[],
  ) => number[];
} {
  const questionDict = new Map(questions.map((q) => [q.id, q]));

  if (isShuffledMapping(shuffledMapping)) {
    const mappingDict = new Map(
      shuffledMapping.map((m) => [m.questionId, m.optionIds]),
    );
    const entries: NormalizedPaperEntry<Q>[] = [];

    shuffledMapping.forEach((m, index) => {
      const q = questionDict.get(m.questionId);
      if (!q) return;
      const optDict = new Map(q.options.map((o) => [o.id, o]));
      const orderedOptions = m.optionIds
        .map((optId) => optDict.get(optId))
        .filter((o): o is Q['options'][number] => o !== undefined) as Q['options'];

      entries.push({
        question: q,
        displayPosition: index + 1,
        orderedOptions,
        toDisplayIndices: (optionIds: string[]) =>
          optionIds
            .map((id) => m.optionIds.indexOf(id))
            .filter((idx) => idx !== -1),
      });
    });

    return {
      entries,
      toDisplayIndicesForQuestion: (questionId: string, optionIds: string[]) => {
        const optionIdsOrder = mappingDict.get(questionId);
        if (!optionIdsOrder) return [];
        return optionIds
          .map((id) => optionIdsOrder.indexOf(id))
          .filter((idx) => idx !== -1);
      },
    };
  }

  const entries: NormalizedPaperEntry<Q>[] = questions.map((q) => {
    const posById = new Map(q.options.map((o) => [o.id, o.position]));
    return {
      question: q,
      displayPosition: q.position,
      orderedOptions: q.options,
      toDisplayIndices: (optionIds: string[]) =>
        optionIds
          .map((id) => posById.get(id))
          .filter((pos): pos is number => pos !== undefined),
    };
  });

  return {
    entries,
    toDisplayIndicesForQuestion: (questionId: string, optionIds: string[]) => {
      const q = questionDict.get(questionId);
      if (!q) return [];
      const posById = new Map(q.options.map((o) => [o.id, o.position]));
      return optionIds
        .map((id) => posById.get(id))
        .filter((pos): pos is number => pos !== undefined);
    },
  };
}

export function buildSessionPaper(
  questions: PaperQuestion[],
  answers: Array<GradingAnswer & { selectedOption: { position: number } }>,
  shuffledMapping?: unknown,
): {
  questions: Array<{
    id: string;
    type: QuestionType;
    content: string;
    position: number;
    options: string[];
  }>;
  answers: Array<{
    questionId: string;
    selectedOptionIndex: number;
    selectedOptionIndices: number[];
  }>;
} {
  const { entries, toDisplayIndicesForQuestion } = normalizePaperEntries(
    questions,
    shuffledMapping,
  );

  const sessionQuestions = entries.map((entry) => ({
    id: entry.question.id,
    type: entry.question.type ?? QuestionType.SINGLE_CHOICE,
    content: entry.question.content,
    position: entry.displayPosition,
    options: entry.orderedOptions.map((o) => o.content),
  }));

  const sessionAnswers = answers.map((answer) => {
    const selectedIds = resolveSelectedOptionIds(answer);
    const mapped = toDisplayIndicesForQuestion(answer.questionId, selectedIds);
    const finalIndices =
      mapped.length > 0 ? mapped : [answer.selectedOption.position];

    return {
      questionId: answer.questionId,
      selectedOptionIndex: finalIndices[0],
      selectedOptionIndices: finalIndices,
    };
  });

  return { questions: sessionQuestions, answers: sessionAnswers };
}

export function buildResultReview(
  questionsWithKey: GradingQuestion[],
  answers: GradingAnswer[],
  shuffledMapping?: unknown,
): Array<{
  id: string;
  type: QuestionType;
  position: number;
  content: string;
  options: string[];
  selectedOptionIndex: number | null;
  selectedOptionIndices: number[];
  correctOptionIndex: number | null;
  correctOptionIndices: number[];
  earnedCredit: number;
  isCorrect: boolean;
}> {
  const answerByQuestion = new Map(answers.map((a) => [a.questionId, a]));
  const normalizedQuestions: PaperQuestion[] = questionsWithKey.map((q, i) => ({
    id: q.id,
    type: q.type,
    content: q.content ?? '',
    position: q.position ?? i + 1,
    options: q.options.map((o, optIdx) => ({
      id: o.id,
      content: o.content ?? '',
      position: o.position ?? optIdx,
      isCorrect: o.isCorrect,
    })),
  }));

  const { entries } = normalizePaperEntries(
    normalizedQuestions,
    shuffledMapping,
  );

  return entries.map((entry) => {
    const q = entry.question;
    const selectedIds = resolveSelectedOptionIds(answerByQuestion.get(q.id));
    const selectedOptionIndices = entry.toDisplayIndices(selectedIds);
    const correctOptionIndices = entry.toDisplayIndices(
      q.options.filter((o) => o.isCorrect).map((o) => o.id),
    );
    const { credit, isCorrect } = evaluateQuestionCredit(
      q as GradingQuestion,
      selectedIds,
    );

    return {
      id: q.id,
      type: q.type ?? QuestionType.SINGLE_CHOICE,
      position: entry.displayPosition,
      content: q.content,
      options: entry.orderedOptions.map((o) => o.content),
      selectedOptionIndex:
        selectedOptionIndices.length > 0 ? selectedOptionIndices[0] : null,
      selectedOptionIndices,
      correctOptionIndex:
        correctOptionIndices.length > 0 ? correctOptionIndices[0] : null,
      correctOptionIndices,
      earnedCredit: Math.round(credit * 100) / 100,
      isCorrect,
    };
  });
}
