import { ConflictException, Injectable } from '@nestjs/common';
import { QuestionType } from '@prisma/client';
import {
  GradingAnswer,
  GradingQuestion,
  GradingResult,
  GradingStrategy,
  MAX_SCORE,
} from './grading-strategy.interface';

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

@Injectable()
export class StandardGradingStrategy implements GradingStrategy {
  calculateScore(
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
      const { credit, isCorrect } = evaluateQuestionCredit(
        question,
        selectedIds,
      );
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
}

