import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import { AttemptStatus, ExamStatus, Role, ViolationType } from '@prisma/client';
import { AttemptsService } from '../attempts/attempts.service';
import { AuthSessionService } from '../auth/auth-session.service';
import { PrismaService } from '../database/prisma.service';
import { ExamProctorGateway, ProctorSocket } from './exam-proctor.gateway';
import {
  ExamProctorService,
  PROCTOR_IDLE_THRESHOLD_MS,
} from './exam-proctor.service';
import { ProctoringController } from './proctoring.controller';

const EXAM_ID = '507f1f77bcf86cd799439011';
const ATTEMPT_ID = '507f1f77bcf86cd799439012';
const MANAGER_ID = '507f1f77bcf86cd799439013';
const STUDENT_ID = '507f1f77bcf86cd799439014';

describe('Task 16 — Live Proctoring WebSocket & Service', () => {
  let service: ExamProctorService;
  let prisma: {
    exam: { findUnique: jest.Mock };
    attempt: { findUnique: jest.Mock; findMany: jest.Mock };
  };

  beforeEach(() => {
    prisma = {
      exam: { findUnique: jest.fn() },
      attempt: { findUnique: jest.fn(), findMany: jest.fn() },
    };
    service = new ExamProctorService(prisma as unknown as PrismaService);
  });

  describe('ExamProctorService', () => {
    it('assertCanProctor allows owner manager and ADMIN, blocks others and missing exams', async () => {
      prisma.exam.findUnique.mockResolvedValueOnce(null);
      await expect(
        service.assertCanProctor(EXAM_ID, MANAGER_ID, Role.EXAM_MANAGER),
      ).rejects.toThrow(NotFoundException);

      prisma.exam.findUnique.mockResolvedValue({
        id: EXAM_ID,
        title: 'Final Exam',
        status: ExamStatus.PUBLISHED,
        durationMinutes: 60,
        enableProctoring: true,
        maxViolations: 3,
        managerId: MANAGER_ID,
      });

      await expect(
        service.assertCanProctor(EXAM_ID, 'other-manager', Role.EXAM_MANAGER),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.assertCanProctor(EXAM_ID, MANAGER_ID, Role.EXAM_MANAGER),
      ).resolves.toMatchObject({ id: EXAM_ID });

      await expect(
        service.assertCanProctor(EXAM_ID, 'admin-1', Role.ADMIN),
      ).resolves.toMatchObject({ id: EXAM_ID });
    });

    it('tracks socket presence, heartbeat state, IDLE threshold, and OFFLINE transition', () => {
      const t0 = 1_700_000_000_000;
      service.registerStudentSocket('sock-1', EXAM_ID, ATTEMPT_ID, STUDENT_ID, t0);
      const hb = service.recordHeartbeat(
        'sock-1',
        STUDENT_ID,
        {
          examId: EXAM_ID,
          attemptId: ATTEMPT_ID,
          isFullscreen: true,
          tabFocused: false,
          answeredCount: 7,
        },
        t0 + 5_000,
      );

      expect(hb).toMatchObject({
        connectionStatus: 'ONLINE',
        isFullscreen: true,
        tabFocused: false,
        answeredCount: 7,
      });

      // Disconnect socket -> remainingSockets = 0
      const disconnected = service.unregisterSocket('sock-1');
      expect(disconnected).toEqual({
        examId: EXAM_ID,
        attemptId: ATTEMPT_ID,
        userId: STUDENT_ID,
        remainingSockets: 0,
      });

      // Reconnect and test IDLE threshold
      service.registerStudentSocket('sock-2', EXAM_ID, ATTEMPT_ID, STUDENT_ID, t0);
      const presence = (service as any).presenceByAttempt.get(ATTEMPT_ID);
      expect(
        service.computeConnectionStatus(
          AttemptStatus.IN_PROGRESS,
          null,
          presence,
          t0 + 10_000,
        ),
      ).toBe('ONLINE');
      expect(
        service.computeConnectionStatus(
          AttemptStatus.IN_PROGRESS,
          null,
          presence,
          t0 + PROCTOR_IDLE_THRESHOLD_MS + 1_000,
        ),
      ).toBe('IDLE');
      expect(
        service.computeConnectionStatus(
          AttemptStatus.SUBMITTED,
          'EXCEEDED_VIOLATIONS',
          presence,
          t0,
        ),
      ).toBe('TERMINATED');
      expect(
        service.computeConnectionStatus(
          AttemptStatus.SUBMITTED,
          'NORMAL_SUBMIT',
          presence,
          t0,
        ),
      ).toBe('SUBMITTED');
    });

    it('getLiveSnapshot merges DB attempts, live heartbeats, summary counts, and recentViolations', async () => {
      const now = 1_700_000_100_000;
      prisma.exam.findUnique.mockResolvedValue({
        id: EXAM_ID,
        title: 'Midterm Physics',
        status: ExamStatus.PUBLISHED,
        durationMinutes: 45,
        enableProctoring: true,
        maxViolations: 3,
        managerId: MANAGER_ID,
      });

      service.registerStudentSocket('sock-online', EXAM_ID, ATTEMPT_ID, STUDENT_ID, now - 5_000);
      service.recordHeartbeat(
        'sock-online',
        STUDENT_ID,
        { examId: EXAM_ID, attemptId: ATTEMPT_ID, isFullscreen: true, tabFocused: true, answeredCount: 12 },
        now - 2_000,
      );

      prisma.attempt.findMany.mockResolvedValue([
        {
          id: ATTEMPT_ID,
          examId: EXAM_ID,
          status: AttemptStatus.IN_PROGRESS,
          startedAt: new Date(now - 600_000),
          deadlineAt: new Date(now + 2_100_000),
          submittedAt: null,
          totalQuestions: 20,
          violationCount: 1,
          terminatedReason: null,
          user: {
            id: STUDENT_ID,
            fullName: 'Nguyen Van A',
            email: 'a@school.edu',
            avatar: null,
          },
          _count: { answers: 10 },
          violations: [
            {
              id: 'v-1',
              type: ViolationType.TAB_SWITCH,
              detail: 'Switched tab',
              createdAt: new Date(now - 30_000),
            },
          ],
        },
        {
          id: '507f1f77bcf86cd799439099',
          examId: EXAM_ID,
          status: AttemptStatus.SUBMITTED,
          startedAt: new Date(now - 900_000),
          deadlineAt: new Date(now + 1_800_000),
          submittedAt: new Date(now - 10_000),
          totalQuestions: 20,
          violationCount: 3,
          terminatedReason: 'EXCEEDED_VIOLATIONS',
          user: {
            id: '507f1f77bcf86cd799439098',
            fullName: 'Tran Thi B',
            email: 'b@school.edu',
            avatar: null,
          },
          _count: { answers: 18 },
          violations: [
            {
              id: 'v-2',
              type: ViolationType.FULLSCREEN_EXIT,
              detail: 'Exited fullscreen',
              createdAt: new Date(now - 15_000),
            },
          ],
        },
      ]);

      const snapshot = await service.getLiveSnapshot(
        EXAM_ID,
        MANAGER_ID,
        Role.EXAM_MANAGER,
        now,
      );

      expect(snapshot.summary).toEqual({
        total: 2,
        online: 1,
        idle: 0,
        offline: 0,
        submitted: 0,
        terminated: 1,
        totalViolations: 4,
      });
      expect(snapshot.students[0]).toMatchObject({
        attemptId: ATTEMPT_ID,
        connectionStatus: 'ONLINE',
        answeredCount: 12,
        isFullscreen: true,
      });
      expect(snapshot.students[1].connectionStatus).toBe('TERMINATED');
      expect(snapshot.recentViolations.map((v) => v.id)).toEqual(['v-2', 'v-1']);
    });

    it('emits realtime violation and auto-termination events via registered emitter', () => {
      const emitToExamProctors = jest.fn();
      service.registerEmitter({ emitToExamProctors });

      service.notifyViolation({
        id: 'v-10',
        attemptId: ATTEMPT_ID,
        examId: EXAM_ID,
        userId: STUDENT_ID,
        type: ViolationType.DEVTOOLS_OPEN,
        detail: 'Opened DevTools',
        violationCount: 3,
        maxViolations: 3,
        terminated: true,
        createdAt: new Date().toISOString(),
      });

      expect(emitToExamProctors).toHaveBeenCalledWith(
        EXAM_ID,
        'student:violation',
        expect.objectContaining({ id: 'v-10', terminated: true }),
      );
      expect(emitToExamProctors).toHaveBeenCalledWith(
        EXAM_ID,
        'student:submitted',
        expect.objectContaining({
          attemptId: ATTEMPT_ID,
          connectionStatus: 'TERMINATED',
          terminatedReason: 'EXCEEDED_VIOLATIONS',
        }),
      );
    });
  });

  describe('ExamProctorGateway', () => {
    let gateway: ExamProctorGateway;
    let authSession: { verifyAccessToken: jest.Mock };
    let attemptsService: { recordViolation: jest.Mock };
    let roomEmit: jest.Mock;

    function createMockSocket(overrides?: Partial<any>): ProctorSocket {
      return {
        id: 'socket-1',
        data: {},
        handshake: { auth: {}, headers: {}, query: {} },
        emit: jest.fn(),
        disconnect: jest.fn(),
        join: jest.fn().mockResolvedValue(undefined),
        leave: jest.fn().mockResolvedValue(undefined),
        ...overrides,
      } as unknown as ProctorSocket;
    }

    beforeEach(() => {
      authSession = { verifyAccessToken: jest.fn() };
      attemptsService = { recordViolation: jest.fn() };
      roomEmit = jest.fn();

      gateway = new ExamProctorGateway(
        authSession as unknown as AuthSessionService,
        service,
        attemptsService as unknown as AttemptsService,
      );
      gateway.server = {
        to: jest.fn().mockReturnValue({ emit: roomEmit }),
      } as any;
      gateway.afterInit();
    });

    it('disconnects unauthenticated sockets on handleConnection', async () => {
      const client = createMockSocket();
      await gateway.handleConnection(client);

      expect(client.emit).toHaveBeenCalledWith('proctor:error', {
        message: 'Bearer token is required',
      });
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });

    it('authenticates valid Bearer token and stores user on socket.data', async () => {
      const user = {
        id: MANAGER_ID,
        email: 'teacher@test.com',
        fullName: 'Teacher',
        role: Role.EXAM_MANAGER,
      };
      authSession.verifyAccessToken.mockResolvedValue({ user, auth: {} });
      const client = createMockSocket({
        handshake: { auth: { token: 'valid-jwt' }, headers: {}, query: {} },
      });

      await gateway.handleConnection(client);

      expect(authSession.verifyAccessToken).toHaveBeenCalledWith('valid-jwt');
      expect(client.data.user).toEqual(user);
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('blocks STUDENT from proctor:join and allows EXAM_MANAGER to join exam room', async () => {
      const studentSocket = createMockSocket({
        data: { user: { id: STUDENT_ID, role: Role.STUDENT } },
      });
      await expect(
        gateway.handleProctorJoin(studentSocket, { examId: EXAM_ID }),
      ).rejects.toThrow(WsException);

      prisma.exam.findUnique.mockResolvedValue({
        id: EXAM_ID,
        title: 'Exam 1',
        status: ExamStatus.PUBLISHED,
        durationMinutes: 30,
        enableProctoring: true,
        maxViolations: 3,
        managerId: MANAGER_ID,
      });
      prisma.attempt.findMany.mockResolvedValue([]);

      const managerSocket = createMockSocket({
        data: { user: { id: MANAGER_ID, role: Role.EXAM_MANAGER } },
      });
      const snapshot = await gateway.handleProctorJoin(managerSocket, {
        examId: EXAM_ID,
      });

      expect(managerSocket.join).toHaveBeenCalledWith(`proctor:exam:${EXAM_ID}`);
      expect(managerSocket.emit).toHaveBeenCalledWith(
        'proctor:snapshot',
        snapshot,
      );
    });

    it('broadcasts student:presence, student:heartbeat, and OFFLINE on disconnect', async () => {
      prisma.attempt.findUnique.mockResolvedValue({
        id: ATTEMPT_ID,
        examId: EXAM_ID,
        userId: STUDENT_ID,
        status: AttemptStatus.IN_PROGRESS,
      });

      const studentSocket = createMockSocket({
        id: 'stu-sock-1',
        data: {
          user: {
            id: STUDENT_ID,
            fullName: 'Student One',
            email: 's1@test.com',
            role: Role.STUDENT,
          },
        },
      });

      await gateway.handleStudentJoin(studentSocket, {
        examId: EXAM_ID,
        attemptId: ATTEMPT_ID,
      });
      expect(roomEmit).toHaveBeenCalledWith(
        'student:presence',
        expect.objectContaining({
          attemptId: ATTEMPT_ID,
          connectionStatus: 'ONLINE',
        }),
      );

      await gateway.handleStudentHeartbeat(studentSocket, {
        examId: EXAM_ID,
        attemptId: ATTEMPT_ID,
        isFullscreen: false,
        tabFocused: false,
        answeredCount: 5,
      });
      expect(roomEmit).toHaveBeenCalledWith(
        'student:heartbeat',
        expect.objectContaining({
          attemptId: ATTEMPT_ID,
          isFullscreen: false,
          tabFocused: false,
          answeredCount: 5,
        }),
      );

      gateway.handleDisconnect(studentSocket);
      expect(roomEmit).toHaveBeenLastCalledWith(
        'student:presence',
        expect.objectContaining({
          attemptId: ATTEMPT_ID,
          connectionStatus: 'OFFLINE',
        }),
      );
    });

    it('delegates student:violation to AttemptsService.recordViolation and validates type', async () => {
      const studentSocket = createMockSocket({
        data: { user: { id: STUDENT_ID, role: Role.STUDENT } },
      });

      await expect(
        gateway.handleStudentViolation(studentSocket, {
          examId: EXAM_ID,
          attemptId: ATTEMPT_ID,
          type: 'INVALID_TYPE' as ViolationType,
        }),
      ).rejects.toThrow(WsException);

      prisma.attempt.findUnique.mockResolvedValue({
        id: ATTEMPT_ID,
        examId: EXAM_ID,
        userId: STUDENT_ID,
        status: AttemptStatus.IN_PROGRESS,
      });
      attemptsService.recordViolation.mockResolvedValue({
        violationCount: 1,
        maxViolations: 3,
        terminated: false,
      });

      const res = await gateway.handleStudentViolation(studentSocket, {
        examId: EXAM_ID,
        attemptId: ATTEMPT_ID,
        type: ViolationType.TAB_SWITCH,
        detail: 'Left exam tab',
      });

      expect(attemptsService.recordViolation).toHaveBeenCalledWith(
        STUDENT_ID,
        ATTEMPT_ID,
        { type: ViolationType.TAB_SWITCH, detail: 'Left exam tab' },
      );
      expect(res).toMatchObject({ violationCount: 1, terminated: false });
    });
  });

  describe('ProctoringController', () => {
    it('delegates GET /exams/:id/live to ExamProctorService.getLiveSnapshot', async () => {
      const mockSvc = {
        getLiveSnapshot: jest.fn().mockResolvedValue({ summary: { total: 0 } }),
      };
      const controller = new ProctoringController(mockSvc as any);
      const req = { user: { id: MANAGER_ID, role: Role.EXAM_MANAGER } } as any;

      await controller.getLiveSnapshot(EXAM_ID, req);
      expect(mockSvc.getLiveSnapshot).toHaveBeenCalledWith(
        EXAM_ID,
        MANAGER_ID,
        Role.EXAM_MANAGER,
      );
    });
  });
});
