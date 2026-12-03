import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AttemptStatus, Role, ViolationType } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import {
  HeartbeatPayload,
  ProctorConnectionStatus,
  ProctorExamLiveSnapshot,
  ProctorRealtimeEmitter,
  ProctorStudentSnapshot,
  ProctorViolationEvent,
} from './proctoring.types';

export const PROCTOR_IDLE_THRESHOLD_MS = 25_000;

interface LivePresenceRecord {
  examId: string;
  attemptId: string;
  userId: string;
  socketIds: Set<string>;
  lastHeartbeatAt: number;
  isFullscreen: boolean | null;
  tabFocused: boolean | null;
  answeredCount: number | null;
}

@Injectable()
export class ExamProctorService {
  private readonly presenceByAttempt = new Map<string, LivePresenceRecord>();
  private readonly socketToAttempt = new Map<string, string>();
  private emitter: ProctorRealtimeEmitter | null = null;

  constructor(private readonly prisma: PrismaService) {}

  registerEmitter(emitter: ProctorRealtimeEmitter): void {
    this.emitter = emitter;
  }

  getExamRoom(examId: string): string {
    return `proctor:exam:${examId}`;
  }

  async assertCanProctor(examId: string, userId: string, role: Role) {
    const exam = await this.prisma.exam.findUnique({
      where: { id: examId },
      select: {
        id: true,
        title: true,
        status: true,
        durationMinutes: true,
        enableProctoring: true,
        maxViolations: true,
        managerId: true,
      },
    });

    if (!exam) {
      throw new NotFoundException('Đề thi không tồn tại');
    }

    if (role !== Role.ADMIN && exam.managerId !== userId) {
      throw new ForbiddenException('Bạn không có quyền giám sát đề thi này');
    }

    return exam;
  }

  async verifyStudentAttempt(
    attemptId: string,
    examId: string,
    userId: string,
  ): Promise<{ id: string; examId: string; userId: string; status: AttemptStatus }> {
    const attempt = await this.prisma.attempt.findUnique({
      where: { id: attemptId },
      select: {
        id: true,
        examId: true,
        userId: true,
        status: true,
      },
    });

    if (!attempt || attempt.examId !== examId) {
      throw new NotFoundException('Lượt thi không tồn tại');
    }

    if (attempt.userId !== userId) {
      throw new ForbiddenException('Bạn không sở hữu lượt làm bài này');
    }

    return attempt;
  }

  registerStudentSocket(
    socketId: string,
    examId: string,
    attemptId: string,
    userId: string,
    nowMs = Date.now(),
  ): { examId: string; attemptId: string; connectionStatus: ProctorConnectionStatus } {
    const existing = this.presenceByAttempt.get(attemptId);
    if (existing) {
      existing.socketIds.add(socketId);
      existing.lastHeartbeatAt = nowMs;
    } else {
      this.presenceByAttempt.set(attemptId, {
        examId,
        attemptId,
        userId,
        socketIds: new Set([socketId]),
        lastHeartbeatAt: nowMs,
        isFullscreen: null,
        tabFocused: true,
        answeredCount: null,
      });
    }
    this.socketToAttempt.set(socketId, attemptId);
    return { examId, attemptId, connectionStatus: 'ONLINE' };
  }

  unregisterSocket(socketId: string): {
    examId: string;
    attemptId: string;
    userId: string;
    remainingSockets: number;
  } | null {
    const attemptId = this.socketToAttempt.get(socketId);
    if (!attemptId) return null;

    this.socketToAttempt.delete(socketId);
    const record = this.presenceByAttempt.get(attemptId);
    if (!record) return null;

    record.socketIds.delete(socketId);
    const remainingSockets = record.socketIds.size;
    return {
      examId: record.examId,
      attemptId: record.attemptId,
      userId: record.userId,
      remainingSockets,
    };
  }

  recordHeartbeat(
    socketId: string,
    userId: string,
    payload: HeartbeatPayload,
    nowMs = Date.now(),
  ) {
    let record = this.presenceByAttempt.get(payload.attemptId);
    if (!record) {
      record = {
        examId: payload.examId,
        attemptId: payload.attemptId,
        userId,
        socketIds: new Set([socketId]),
        lastHeartbeatAt: nowMs,
        isFullscreen: null,
        tabFocused: null,
        answeredCount: null,
      };
      this.presenceByAttempt.set(payload.attemptId, record);
      this.socketToAttempt.set(socketId, payload.attemptId);
    } else {
      record.socketIds.add(socketId);
      record.lastHeartbeatAt = nowMs;
    }

    if (typeof payload.isFullscreen === 'boolean') {
      record.isFullscreen = payload.isFullscreen;
    }
    if (typeof payload.tabFocused === 'boolean') {
      record.tabFocused = payload.tabFocused;
    }
    if (
      typeof payload.answeredCount === 'number' &&
      Number.isFinite(payload.answeredCount) &&
      payload.answeredCount >= 0
    ) {
      record.answeredCount = Math.floor(payload.answeredCount);
    }

    return {
      examId: record.examId,
      attemptId: record.attemptId,
      userId: record.userId,
      connectionStatus: 'ONLINE' as ProctorConnectionStatus,
      isFullscreen: record.isFullscreen,
      tabFocused: record.tabFocused,
      answeredCount: record.answeredCount,
      lastHeartbeatAt: new Date(record.lastHeartbeatAt).toISOString(),
    };
  }

  computeConnectionStatus(
    attemptStatus: AttemptStatus,
    terminatedReason: string | null,
    presence: LivePresenceRecord | undefined,
    nowMs = Date.now(),
  ): ProctorConnectionStatus {
    if (attemptStatus === AttemptStatus.SUBMITTED) {
      return terminatedReason === 'EXCEEDED_VIOLATIONS'
        ? 'TERMINATED'
        : 'SUBMITTED';
    }
    if (attemptStatus === AttemptStatus.CANCELLED) {
      return 'TERMINATED';
    }
    if (!presence || presence.socketIds.size === 0) {
      return 'OFFLINE';
    }
    if (nowMs - presence.lastHeartbeatAt > PROCTOR_IDLE_THRESHOLD_MS) {
      return 'IDLE';
    }
    return 'ONLINE';
  }

  async getLiveSnapshot(
    examId: string,
    userId: string,
    role: Role,
    nowMs = Date.now(),
  ): Promise<ProctorExamLiveSnapshot> {
    const exam = await this.assertCanProctor(examId, userId, role);

    const attempts = await this.prisma.attempt.findMany({
      where: { examId },
      orderBy: { startedAt: 'desc' },
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            email: true,
            avatar: true,
          },
        },
        _count: {
          select: {
            answers: true,
          },
        },
        violations: {
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: {
            id: true,
            type: true,
            detail: true,
            createdAt: true,
          },
        },
      },
    });

    const summary = {
      total: attempts.length,
      online: 0,
      idle: 0,
      offline: 0,
      submitted: 0,
      terminated: 0,
      totalViolations: 0,
    };

    const recentViolations: ProctorExamLiveSnapshot['recentViolations'] = [];

    const students: ProctorStudentSnapshot[] = attempts.map((attempt) => {
      const presence = this.presenceByAttempt.get(attempt.id);
      const connectionStatus = this.computeConnectionStatus(
        attempt.status,
        attempt.terminatedReason ?? null,
        presence,
        nowMs,
      );

      switch (connectionStatus) {
        case 'ONLINE':
          summary.online += 1;
          break;
        case 'IDLE':
          summary.idle += 1;
          break;
        case 'OFFLINE':
          summary.offline += 1;
          break;
        case 'SUBMITTED':
          summary.submitted += 1;
          break;
        case 'TERMINATED':
          summary.terminated += 1;
          break;
      }

      summary.totalViolations += attempt.violationCount ?? 0;

      for (const v of attempt.violations ?? []) {
        recentViolations.push({
          id: v.id,
          attemptId: attempt.id,
          userId: attempt.user.id,
          fullName: attempt.user.fullName,
          type: v.type,
          detail: v.detail ?? null,
          createdAt: v.createdAt.toISOString(),
        });
      }

      const latestViolation = attempt.violations?.[0] ?? null;
      const dbAnswered = attempt._count?.answers ?? 0;
      const answeredCount =
        presence?.answeredCount !== null && presence?.answeredCount !== undefined
          ? Math.max(dbAnswered, presence.answeredCount)
          : dbAnswered;

      return {
        attemptId: attempt.id,
        examId: attempt.examId,
        userId: attempt.user.id,
        fullName: attempt.user.fullName,
        email: attempt.user.email,
        avatar: attempt.user.avatar ?? null,
        attemptStatus: attempt.status,
        connectionStatus,
        startedAt: attempt.startedAt.toISOString(),
        deadlineAt: attempt.deadlineAt.toISOString(),
        submittedAt: attempt.submittedAt
          ? attempt.submittedAt.toISOString()
          : null,
        answeredCount,
        totalQuestions: attempt.totalQuestions,
        violationCount: attempt.violationCount ?? 0,
        maxViolations: exam.maxViolations,
        terminatedReason: attempt.terminatedReason ?? null,
        isFullscreen: presence?.isFullscreen ?? null,
        tabFocused: presence?.tabFocused ?? null,
        lastHeartbeatAt: presence
          ? new Date(presence.lastHeartbeatAt).toISOString()
          : null,
        lastViolation: latestViolation
          ? {
              id: latestViolation.id,
              type: latestViolation.type,
              detail: latestViolation.detail ?? null,
              createdAt: latestViolation.createdAt.toISOString(),
            }
          : null,
      };
    });

    recentViolations.sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );

    return {
      exam: {
        id: exam.id,
        title: exam.title,
        status: exam.status,
        durationMinutes: exam.durationMinutes,
        enableProctoring: exam.enableProctoring,
        maxViolations: exam.maxViolations,
      },
      summary,
      students,
      recentViolations: recentViolations.slice(0, 30),
      serverTime: new Date(nowMs).toISOString(),
    };
  }

  notifyAttemptStarted(payload: {
    examId: string;
    attemptId: string;
    userId: string;
    totalQuestions: number;
    startedAt: Date;
    deadlineAt: Date;
  }): void {
    this.emitter?.emitToExamProctors(payload.examId, 'student:presence', {
      examId: payload.examId,
      attemptId: payload.attemptId,
      userId: payload.userId,
      connectionStatus: 'ONLINE',
      totalQuestions: payload.totalQuestions,
      startedAt: payload.startedAt.toISOString(),
      deadlineAt: payload.deadlineAt.toISOString(),
      timestamp: new Date().toISOString(),
    });
  }

  notifyViolation(event: ProctorViolationEvent): void {
    this.emitter?.emitToExamProctors(event.examId, 'student:violation', event);
    if (event.terminated) {
      this.presenceByAttempt.delete(event.attemptId);
      this.emitter?.emitToExamProctors(event.examId, 'student:submitted', {
        examId: event.examId,
        attemptId: event.attemptId,
        userId: event.userId,
        connectionStatus: 'TERMINATED',
        terminatedReason: 'EXCEEDED_VIOLATIONS',
        submittedAt: new Date().toISOString(),
      });
    }
  }

  notifyAttemptSubmitted(payload: {
    examId: string;
    attemptId: string;
    userId: string;
    terminatedReason?: string | null;
    submittedAt?: Date | null;
    score?: number | null;
  }): void {
    this.presenceByAttempt.delete(payload.attemptId);
    const connectionStatus: ProctorConnectionStatus =
      payload.terminatedReason === 'EXCEEDED_VIOLATIONS'
        ? 'TERMINATED'
        : 'SUBMITTED';

    this.emitter?.emitToExamProctors(payload.examId, 'student:submitted', {
      examId: payload.examId,
      attemptId: payload.attemptId,
      userId: payload.userId,
      connectionStatus,
      terminatedReason: payload.terminatedReason ?? null,
      score: payload.score ?? null,
      submittedAt: (payload.submittedAt ?? new Date()).toISOString(),
    });
  }

  isValidViolationType(value: unknown): value is ViolationType {
    return (
      typeof value === 'string' &&
      Object.values(ViolationType).includes(value as ViolationType)
    );
  }
}
