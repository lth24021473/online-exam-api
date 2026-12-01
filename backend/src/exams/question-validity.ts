import { BadRequestException } from '@nestjs/common';
import { QuestionType } from '@prisma/client';

export interface PublishableQuestion {
  type?: QuestionType | null;
  content: string;
  options: Array<{ content: string; isCorrect: boolean }>;
}

/**
 * Single source of truth for question completeness & answer-key invariants
 * enforced both before and inside the publish transaction.
 */
export function validateQuestionForPublish(
  question: PublishableQuestion,
): boolean {
  if (
    !question.content.trim() ||
    question.options.some((option) => !option.content.trim())
  ) {
    return false;
  }

  const type = question.type ?? QuestionType.SINGLE_CHOICE;
  const correctCount = question.options.filter(
    (option) => option.isCorrect,
  ).length;

  if (type === QuestionType.TRUE_FALSE) {
    return question.options.length === 2 && correctCount === 1;
  }
  if (type === QuestionType.MULTIPLE_CHOICE) {
    return question.options.length >= 2 && correctCount >= 1;
  }
  return question.options.length >= 2 && correctCount === 1;
}

export function resolveValidCorrectIndices(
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
