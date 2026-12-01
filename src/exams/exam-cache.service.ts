import { Injectable, Logger, Optional } from '@nestjs/common';
import { QuestionType } from '@prisma/client';
import { RedisService } from '../redis/redis.service';

export const EXAM_CACHE_TTL_SECONDS = 15 * 60;

/** Fields shared by both cached exam views. */
export interface CachedExam {
  id: string;
  title: string;
  description: string | null;
  instructions: string | null;
  durationMinutes: number;
  maxAttempts: number;
  enableProctoring: boolean;
  maxViolations: number;
  status: string;
  managerId: string;
  classroomId: string | null;
  requiresAccessCode?: boolean;
  opensAt: Date | null;
  closesAt: Date | null;
  publishedAt: Date | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CachedOption {
  id: string;
  questionId?: string;
  content: string;
  position: number;
  isCorrect?: boolean;
}

export interface CachedQuestion {
  id: string;
  examId?: string;
  type?: QuestionType;
  content: string;
  position: number;
  options: CachedOption[];
}

export interface CachedExamView {
  exam: CachedExam;
  questions: CachedQuestion[];
}

type SerializedExam = Omit<
  CachedExam,
  'opensAt' | 'closesAt' | 'publishedAt' | 'closedAt' | 'createdAt' | 'updatedAt'
> & {
  opensAt: string | null;
  closesAt: string | null;
  publishedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/**
 * Two cache-aside views of an exam:
 *   - exam:student:{examId}  questions WITHOUT the answer key
 *   - exam:grading:{examId}  questions WITH isCorrect
 *
 * Keeping them separate is what prevents a cached manager payload from ever
 * leaking answers to a student. Every write path touching the exam or its
 * questions invalidates both keys.
 */
@Injectable()
export class ExamCacheService {
  private readonly logger = new Logger(ExamCacheService.name);

  constructor(@Optional() private readonly redis?: RedisService) {}

  static studentKey(examId: string): string {
    return `exam:student:${examId}`;
  }

  static gradingKey(examId: string): string {
    return `exam:grading:${examId}`;
  }

  private getRedis(): RedisService | null {
    try {
      return this.redis?.isConfigured?.() === true ? this.redis : null;
    } catch {
      return null;
    }
  }

  async getStudentExam(examId: string): Promise<CachedExamView | null> {
    return this.read(ExamCacheService.studentKey(examId));
  }

  async getGradingExam(examId: string): Promise<CachedExamView | null> {
    return this.read(ExamCacheService.gradingKey(examId));
  }

  /** Questions without the answer key, consumed by the student session. */
  async getStudentQuestions(examId: string): Promise<CachedQuestion[] | null> {
    const view = await this.getStudentExam(examId);
    return view?.questions ?? null;
  }

  async setStudentExam(examId: string, view: CachedExamView): Promise<void> {
    await this.write(ExamCacheService.studentKey(examId), view);
  }

  async setGradingExam(examId: string, view: CachedExamView): Promise<void> {
    await this.write(ExamCacheService.gradingKey(examId), view);
  }

  /** Drop both views after any edit or status change. */
  async invalidate(examId: string): Promise<void> {
    const redis = this.getRedis();
    if (!redis) {
      return;
    }

    try {
      await redis.del([
        ExamCacheService.studentKey(examId),
        ExamCacheService.gradingKey(examId),
      ]);
    } catch (error) {
      this.logger.warn(
        `Exam cache invalidation failed for ${examId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async read(key: string): Promise<CachedExamView | null> {
    const redis = this.getRedis();
    if (!redis) {
      return null;
    }

    try {
      const raw = await redis.get(key);
      if (!raw) {
        return null;
      }
      return this.deserialize(JSON.parse(raw));
    } catch (error) {
      this.logger.warn(
        `Exam cache read failed for ${key}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  private async write(key: string, view: CachedExamView): Promise<void> {
    const redis = this.getRedis();
    if (!redis) {
      return;
    }

    try {
      await redis.set(key, JSON.stringify(view), EXAM_CACHE_TTL_SECONDS);
    } catch (error) {
      this.logger.warn(
        `Exam cache write failed for ${key}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private deserialize(value: unknown): CachedExamView | null {
    if (
      !value ||
      typeof value !== 'object' ||
      !('exam' in value) ||
      !('questions' in value)
    ) {
      return null;
    }
    const entry = value as { exam: Partial<SerializedExam>; questions: unknown };
    if (
      !entry.exam ||
      typeof entry.exam.id !== 'string' ||
      !Array.isArray(entry.questions)
    ) {
      return null;
    }

    return {
      exam: {
        ...(entry.exam as Omit<SerializedExam, 'id'>),
        id: entry.exam.id,
        opensAt: this.toDate(entry.exam.opensAt),
        closesAt: this.toDate(entry.exam.closesAt),
        publishedAt: this.toDate(entry.exam.publishedAt),
        closedAt: this.toDate(entry.exam.closedAt),
        createdAt: this.toDate(entry.exam.createdAt) ?? new Date(0),
        updatedAt: this.toDate(entry.exam.updatedAt) ?? new Date(0),
      },
      questions: entry.questions as CachedQuestion[],
    };
  }

  private toDate(value: string | null | undefined): Date | null {
    if (!value) {
      return null;
    }
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
}
