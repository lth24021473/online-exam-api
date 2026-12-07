import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import {
  Attempt,
  AttemptStatus,
  ExamLeaderboard,
  ExamSummaryStats,
} from '@prisma/client';
import { Queue } from 'bullmq';
import { PrismaService } from '../../database/prisma.service';
import {
  JOB_RECALCULATE_EXAM_STATS,
  QUEUE_EXAM_STATS,
} from '../../queue/queue.constants';
import { RedisService } from '../../redis/redis.service';

export const EXAM_STATS_DEBOUNCE_MS = 3000;

export type AttemptForLeaderboard = Pick<
  Attempt,
  'id' | 'examId' | 'userId' | 'startedAt'
> & {
  score?: number | null;
  submittedAt?: Date | null;
  user?: {
    fullName?: string;
    avatar?: string | null;
  };
};

@Injectable()
export class ExamLeaderboardService {
  private readonly logger = new Logger(ExamLeaderboardService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @InjectQueue(QUEUE_EXAM_STATS)
    private readonly statsQueue?: Queue,
    @Optional()
    private readonly redis?: RedisService,
  ) {}

  async scheduleSummaryStatsRecalculation(
    examId: string,
  ): Promise<ExamSummaryStats | null | void> {
    if (this.statsQueue && this.redis?.isConfigured?.()) {
      try {
        await this.statsQueue.add(
          JOB_RECALCULATE_EXAM_STATS,
          { examId },
          {
            delay: EXAM_STATS_DEBOUNCE_MS,
            deduplication: {
              id: `stats:${examId}`,
              ttl: EXAM_STATS_DEBOUNCE_MS,
            },
          },
        );
        return;
      } catch (error) {
        this.logger.warn(
          `Failed to enqueue debounced stats recalculation for ${examId}, computing inline: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    return this.recalculateSummaryStats(examId);
  }

  async updateLeaderboardOnSubmission(
    attempt: AttemptForLeaderboard,
  ): Promise<ExamLeaderboard | null> {
    if (attempt.score === null || attempt.score === undefined) {
      return null;
    }

    if (!this.prisma?.examLeaderboard || !this.prisma?.examSummaryStats) {
      return null;
    }

    const startedAt = attempt.startedAt ? new Date(attempt.startedAt) : null;
    const submittedAt = attempt.submittedAt
      ? new Date(attempt.submittedAt)
      : new Date();
    const durationSeconds =
      startedAt && submittedAt
        ? Math.max(
            0,
            Math.floor((submittedAt.getTime() - startedAt.getTime()) / 1000),
          )
        : 0;

    const existing = await this.prisma.examLeaderboard.findUnique({
      where: {
        examId_userId: {
          examId: attempt.examId,
          userId: attempt.userId,
        },
      },
    });

    const shouldUpsertLeaderboard =
      !existing ||
      attempt.score > existing.bestScore ||
      (attempt.score === existing.bestScore &&
        durationSeconds < existing.durationSeconds);

    let result: ExamLeaderboard | null = existing;

    if (shouldUpsertLeaderboard) {
      let fullName = attempt.user?.fullName;
      let avatar = attempt.user?.avatar;

      if (!fullName) {
        const user = this.prisma.user
          ? await this.prisma.user.findUnique({
              where: { id: attempt.userId },
              select: { fullName: true, avatar: true },
            })
          : null;
        fullName = user?.fullName ?? 'Thí sinh';
        avatar = user?.avatar ?? avatar ?? null;
      }

      result = await this.prisma.examLeaderboard.upsert({
        where: {
          examId_userId: {
            examId: attempt.examId,
            userId: attempt.userId,
          },
        },
        create: {
          examId: attempt.examId,
          userId: attempt.userId,
          fullName,
          avatar: avatar ?? null,
          bestScore: attempt.score,
          durationSeconds,
          submittedAt,
        },
        update: {
          fullName,
          avatar: avatar ?? null,
          bestScore: attempt.score,
          durationSeconds,
          submittedAt,
        },
      });
    }

    // Always recalculate summary stats on submission even if the student did
    // not beat their personal best on the leaderboard.
    await this.scheduleSummaryStatsRecalculation(attempt.examId);

    return result;
  }

  async recalculateSummaryStats(
    examId: string,
  ): Promise<ExamSummaryStats | null> {
    if (
      !this.prisma?.examLeaderboard ||
      !this.prisma?.examSummaryStats ||
      !this.prisma?.attempt
    ) {
      return null;
    }

    const [
      totalAttempts,
      submittedCount,
      inProgressCount,
      cancelledCount,
      scoreAgg,
    ] = await Promise.all([
      this.prisma.attempt.count({
        where: { examId },
      }),
      this.prisma.attempt.count({
        where: { examId, status: AttemptStatus.SUBMITTED },
      }),
      this.prisma.attempt.count({
        where: { examId, status: AttemptStatus.IN_PROGRESS },
      }),
      this.prisma.attempt.count({
        where: { examId, status: AttemptStatus.CANCELLED },
      }),
      this.prisma.attempt.aggregate({
        where: { examId, status: AttemptStatus.SUBMITTED },
        _avg: { score: true },
        _min: { score: true },
        _max: { score: true },
      }),
    ]);

    const averageScore = scoreAgg._avg?.score ?? 0;
    const highestScore = scoreAgg._max?.score ?? 0;
    const lowestScore = scoreAgg._min?.score ?? 0;

    return this.prisma.examSummaryStats.upsert({
      where: { examId },
      create: {
        examId,
        totalAttempts,
        submittedCount,
        inProgressCount,
        cancelledCount,
        averageScore,
        highestScore,
        lowestScore,
      },
      update: {
        totalAttempts,
        submittedCount,
        inProgressCount,
        cancelledCount,
        averageScore,
        highestScore,
        lowestScore,
      },
    });
  }
}
