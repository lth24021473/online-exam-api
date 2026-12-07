import { AttemptStatus, ExamStatus, ViolationType } from '@prisma/client';

export type ProctorConnectionStatus =
  | 'ONLINE'
  | 'IDLE'
  | 'OFFLINE'
  | 'SUBMITTED'
  | 'TERMINATED';

export interface ProctorViolationEvent {
  id: string;
  attemptId: string;
  examId: string;
  userId: string;
  fullName?: string;
  type: ViolationType;
  detail: string | null;
  violationCount: number;
  maxViolations: number;
  terminated: boolean;
  createdAt: string;
}

export interface ProctorStudentSnapshot {
  attemptId: string;
  examId: string;
  userId: string;
  fullName: string;
  email: string;
  avatar: string | null;
  attemptStatus: AttemptStatus;
  connectionStatus: ProctorConnectionStatus;
  startedAt: string;
  deadlineAt: string;
  submittedAt: string | null;
  answeredCount: number;
  totalQuestions: number;
  violationCount: number;
  maxViolations: number;
  terminatedReason: string | null;
  isFullscreen: boolean | null;
  tabFocused: boolean | null;
  lastHeartbeatAt: string | null;
  lastViolation: {
    id: string;
    type: ViolationType;
    detail: string | null;
    createdAt: string;
  } | null;
}

export interface ProctorExamLiveSnapshot {
  exam: {
    id: string;
    title: string;
    status: ExamStatus;
    durationMinutes: number;
    enableProctoring: boolean;
    maxViolations: number;
  };
  summary: {
    total: number;
    online: number;
    idle: number;
    offline: number;
    submitted: number;
    terminated: number;
    totalViolations: number;
  };
  students: ProctorStudentSnapshot[];
  recentViolations: Array<{
    id: string;
    attemptId: string;
    userId: string;
    fullName: string;
    type: ViolationType;
    detail: string | null;
    createdAt: string;
  }>;
  serverTime: string;
}

export interface HeartbeatPayload {
  examId: string;
  attemptId: string;
  isFullscreen?: boolean;
  tabFocused?: boolean;
  answeredCount?: number;
}

export interface StudentViolationPayload {
  examId: string;
  attemptId: string;
  type: ViolationType;
  detail?: string;
}

export interface ProctorRealtimeEmitter {
  emitToExamProctors(examId: string, event: string, payload: unknown): void;
}
