import { Injectable, Logger, Optional } from '@nestjs/common';
import { QuestionType } from '@prisma/client';
import { RedisService } from '../redis/redis.service';

export const EXAM_CACHE_TTL_SECONDS = 15 * 60;
export const PUBLIC_EXAM_LIST_TTL_SECONDS = 10 * 60;
export const USER_EXAM_STATS_TTL_SECONDS = 120;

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

export interface CachedPublicExamListItem {
  id: string;
  title: string;
  description: string | null;
  instructions: string | null;
  durationMinutes: number;
  maxAttempts: number;
  accessCode?: string | null;
  requiresAccessCode?: boolean;
  enableProctoring: boolean;
  maxViolations: number;
  status: string;
  managerId: string;
  classroomId: string | null;
  opensAt: Date | null;
  closesAt: Date | null;
  publishedAt: Date | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  _count: { questions: number };
}

export interface CachedUserExamStat {
  attemptsUsed: number;
  activeDeadlineAt: number | null;
}

type SerializedPublicExamListItem = Omit<
  CachedPublicExamListItem,
  | 'accessCode'
  | 'opensAt'
  | 'closesAt'
  | 'publishedAt'
  | 'closedAt'
  | 'createdAt'
  | 'updatedAt'
> & {
  requiresAccessCode: boolean;
  opensAt: string | null;
  closesAt: string | null;
  publishedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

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

  static publicListKey(): string {
    return 'exam:published:public';
  }

  static userAttemptStatsKey(userId: string): string {
    return `user:exam-stats:${userId}`;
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

  /** Drop both exam views and public list after any edit or status change. */
  async invalidate(examId: string): Promise<void> {
    const redis = this.getRedis();
    if (!redis) {
      return;
    }

    try {
      await redis.del([
        ExamCacheService.studentKey(examId),
        ExamCacheService.gradingKey(examId),
        ExamCacheService.publicListKey(),
      ]);
    } catch (error) {
      this.logger.warn(
        `Exam cache invalidation failed for ${examId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async invalidatePublicList(): Promise<void> {
    const redis = this.getRedis();
    if (!redis) {
      return;
    }

    try {
      await redis.del(ExamCacheService.publicListKey());
    } catch (error) {
      this.logger.warn(
        `Public exam list cache invalidation failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async getPublicPublishedExams(): Promise<CachedPublicExamListItem[] | null> {
    const redis = this.getRedis();
    if (!redis) {
      return null;
    }

    try {
      const raw = await redis.get(ExamCacheService.publicListKey());
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        return null;
      }
      return parsed.map((entry: SerializedPublicExamListItem) => ({
        ...entry,
        opensAt: this.toDate(entry.opensAt),
        closesAt: this.toDate(entry.closesAt),
        publishedAt: this.toDate(entry.publishedAt),
        closedAt: this.toDate(entry.closedAt),
        createdAt: this.toDate(entry.createdAt) ?? new Date(0),
        updatedAt: this.toDate(entry.updatedAt) ?? new Date(0),
      }));
    } catch (error) {
      this.logger.warn(
        `Public exam list cache read failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  async setPublicPublishedExams(
    exams: CachedPublicExamListItem[],
  ): Promise<void> {
    const redis = this.getRedis();
    if (!redis) {
      return;
    }

    try {
      const payload: SerializedPublicExamListItem[] = exams.map((exam) => {
        const { accessCode, ...rest } = exam;
        return {
          ...rest,
          requiresAccessCode:
            exam.requiresAccessCode ??
            Boolean(accessCode && accessCode.trim().length > 0),
          opensAt: exam.opensAt ? exam.opensAt.toISOString() : null,
          closesAt: exam.closesAt ? exam.closesAt.toISOString() : null,
          publishedAt: exam.publishedAt ? exam.publishedAt.toISOString() : null,
          closedAt: exam.closedAt ? exam.closedAt.toISOString() : null,
          createdAt: exam.createdAt.toISOString(),
          updatedAt: exam.updatedAt.toISOString(),
        };
      });
      await redis.set(
        ExamCacheService.publicListKey(),
        JSON.stringify(payload),
        PUBLIC_EXAM_LIST_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.warn(
        `Public exam list cache write failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async getUserAttemptStats(
    userId: string,
  ): Promise<
    Map<string, { attemptsUsed: number; hasActiveAttempt: boolean }> | null
  > {
    const redis = this.getRedis();
    if (!redis) {
      return null;
    }

    try {
      const raw = await redis.get(ExamCacheService.userAttemptStatsKey(userId));
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw) as Record<string, CachedUserExamStat>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
      }

      const now = Date.now();
      const map = new Map<
        string,
        { attemptsUsed: number; hasActiveAttempt: boolean }
      >();
      for (const [examId, entry] of Object.entries(parsed)) {
        if (!entry || typeof entry.attemptsUsed !== 'number') {
          continue;
        }
        map.set(examId, {
          attemptsUsed: entry.attemptsUsed,
          hasActiveAttempt:
            typeof entry.activeDeadlineAt === 'number' &&
            entry.activeDeadlineAt > now,
        });
      }
      return map;
    } catch (error) {
      this.logger.warn(
        `User attempt stats cache read failed for ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  async setUserAttemptStats(
    userId: string,
    stats: Record<string, CachedUserExamStat>,
  ): Promise<void> {
    const redis = this.getRedis();
    if (!redis) {
      return;
    }

    try {
      await redis.set(
        ExamCacheService.userAttemptStatsKey(userId),
        JSON.stringify(stats),
        USER_EXAM_STATS_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.warn(
        `User attempt stats cache write failed for ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async invalidateUserAttemptStats(userId: string): Promise<void> {
    const redis = this.getRedis();
    if (!redis) {
      return;
    }

    try {
      await redis.del(ExamCacheService.userAttemptStatsKey(userId));
    } catch (error) {
      this.logger.warn(
        `User attempt stats cache invalidation failed for ${userId}: ${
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
