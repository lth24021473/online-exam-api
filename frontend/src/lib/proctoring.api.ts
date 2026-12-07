import { type Socket, io } from 'socket.io-client';
import { apiRequest } from './api';

export type ProctorConnectionStatus =
  | 'ONLINE'
  | 'IDLE'
  | 'OFFLINE'
  | 'SUBMITTED'
  | 'TERMINATED';

export type ViolationType =
  | 'TAB_SWITCH'
  | 'FULLSCREEN_EXIT'
  | 'DEVTOOLS_OPEN'
  | 'CLIPBOARD_ACTION'
  | 'MULTIPLE_FACES'
  | 'NO_FACE_DETECTED';

export interface ProctorStudentSnapshot {
  attemptId: string;
  examId: string;
  userId: string;
  fullName: string;
  email: string;
  avatar: string | null;
  attemptStatus: 'IN_PROGRESS' | 'SUBMITTED' | 'CANCELLED';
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

export interface ProctorRecentViolation {
  id: string;
  attemptId: string;
  userId: string;
  fullName: string;
  type: ViolationType;
  detail: string | null;
  createdAt: string;
}

export interface ProctorExamLiveSnapshot {
  exam: {
    id: string;
    title: string;
    status: 'DRAFT' | 'PUBLISHED' | 'CLOSED';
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
  recentViolations: ProctorRecentViolation[];
  serverTime: string;
}

export function getExamLiveSnapshot(token: string, examId: string) {
  return apiRequest<ProctorExamLiveSnapshot>(`/exams/${examId}/live`, {
    token,
  });
}

export function createProctoringSocket(token: string): Socket {
  const wsBase = (import.meta.env.VITE_WS_BASE_URL || '').replace(/\/+$/, '');
  const namespaceUrl = wsBase ? `${wsBase}/proctoring` : '/proctoring';

  return io(namespaceUrl, {
    auth: { token },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1500,
    reconnectionAttempts: 10,
  });
}
