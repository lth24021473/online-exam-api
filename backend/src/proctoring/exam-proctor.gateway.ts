import { Inject, Logger, Optional, forwardRef } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import { Role } from '@prisma/client';
import type { Server, Socket } from 'socket.io';
import { AttemptsService } from '../attempts/attempts.service';
import {
  AuthSessionService,
  AuthenticatedUser,
} from '../auth/auth-session.service';
import { ExamProctorService } from './exam-proctor.service';
import type {
  HeartbeatPayload,
  StudentViolationPayload,
} from './proctoring.types';

const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

export interface ProctorSocket extends Socket {
  data: {
    user?: AuthenticatedUser;
  };
}

@WebSocketGateway({
  namespace: '/proctoring',
  cors: {
    origin: process.env.CORS_ORIGINS
      ? process.env.CORS_ORIGINS.split(',')
          .map((o) => o.trim())
          .filter(Boolean)
      : ['http://localhost:5173', 'http://127.0.0.1:5173'],
    credentials: true,
  },
})
export class ExamProctorGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(ExamProctorGateway.name);

  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly authSession: AuthSessionService,
    private readonly proctorService: ExamProctorService,
    @Optional()
    @Inject(forwardRef(() => AttemptsService))
    private readonly attemptsService?: AttemptsService,
  ) {}

  afterInit(): void {
    this.proctorService.registerEmitter({
      emitToExamProctors: (examId, event, payload) => {
        this.server
          ?.to(this.proctorService.getExamRoom(examId))
          .emit(event, payload);
      },
    });
  }

  private extractToken(client: Socket): string | null {
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken.trim().length > 0) {
      return authToken.replace(/^Bearer\s+/i, '').trim();
    }

    const header = client.handshake.headers?.authorization;
    if (typeof header === 'string') {
      const match = /^Bearer\s+([^\s]+)$/i.exec(header.trim());
      if (match) return match[1];
    }

    const queryToken = client.handshake.query?.token;
    if (typeof queryToken === 'string' && queryToken.trim().length > 0) {
      return queryToken.replace(/^Bearer\s+/i, '').trim();
    }

    return null;
  }

  private assertAuthenticated(client: ProctorSocket): AuthenticatedUser {
    const user = client.data?.user;
    if (!user) {
      throw new WsException('Unauthorized');
    }
    return user;
  }

  private assertObjectId(value: unknown, field: string): string {
    if (typeof value !== 'string' || !OBJECT_ID_RE.test(value)) {
      throw new WsException(`Invalid ${field}`);
    }
    return value;
  }

  async handleConnection(client: ProctorSocket): Promise<void> {
    const token = this.extractToken(client);
    if (!token) {
      client.emit('proctor:error', { message: 'Bearer token is required' });
      client.disconnect(true);
      return;
    }

    try {
      const { user } = await this.authSession.verifyAccessToken(token);
      client.data.user = user;
    } catch {
      client.emit('proctor:error', {
        message: 'Token xác thực không hợp lệ hoặc đã hết hạn',
      });
      client.disconnect(true);
    }
  }

  handleDisconnect(client: ProctorSocket): void {
    const disconnected = this.proctorService.unregisterSocket(client.id);
    if (disconnected && disconnected.remainingSockets === 0) {
      this.server
        ?.to(this.proctorService.getExamRoom(disconnected.examId))
        .emit('student:presence', {
          examId: disconnected.examId,
          attemptId: disconnected.attemptId,
          userId: disconnected.userId,
          connectionStatus: 'OFFLINE',
          timestamp: new Date().toISOString(),
        });
    }
  }

  @SubscribeMessage('proctor:join')
  async handleProctorJoin(
    @ConnectedSocket() client: ProctorSocket,
    @MessageBody() body: { examId?: string },
  ) {
    const user = this.assertAuthenticated(client);
    if (user.role !== Role.EXAM_MANAGER && user.role !== Role.ADMIN) {
      throw new WsException('Chỉ giáo viên hoặc quản trị viên được phép giám sát');
    }

    const examId = this.assertObjectId(body?.examId, 'examId');
    const snapshot = await this.proctorService.getLiveSnapshot(
      examId,
      user.id,
      user.role as Role,
    );

    await client.join(this.proctorService.getExamRoom(examId));
    client.emit('proctor:snapshot', snapshot);
    return snapshot;
  }

  @SubscribeMessage('proctor:leave')
  async handleProctorLeave(
    @ConnectedSocket() client: ProctorSocket,
    @MessageBody() body: { examId?: string },
  ) {
    this.assertAuthenticated(client);
    const examId = this.assertObjectId(body?.examId, 'examId');
    await client.leave(this.proctorService.getExamRoom(examId));
    return { left: true, examId };
  }

  @SubscribeMessage('student:join')
  async handleStudentJoin(
    @ConnectedSocket() client: ProctorSocket,
    @MessageBody() body: { examId?: string; attemptId?: string },
  ) {
    const user = this.assertAuthenticated(client);
    const examId = this.assertObjectId(body?.examId, 'examId');
    const attemptId = this.assertObjectId(body?.attemptId, 'attemptId');

    await this.proctorService.verifyStudentAttempt(attemptId, examId, user.id);

    const presence = this.proctorService.registerStudentSocket(
      client.id,
      examId,
      attemptId,
      user.id,
    );
    await client.join(`attempt:${attemptId}`);

    const eventPayload = {
      ...presence,
      userId: user.id,
      fullName: user.fullName,
      email: user.email,
      timestamp: new Date().toISOString(),
    };

    this.server
      ?.to(this.proctorService.getExamRoom(examId))
      .emit('student:presence', eventPayload);

    return { ok: true, ...presence };
  }

  @SubscribeMessage('student:heartbeat')
  async handleStudentHeartbeat(
    @ConnectedSocket() client: ProctorSocket,
    @MessageBody() body: HeartbeatPayload,
  ) {
    const user = this.assertAuthenticated(client);
    const examId = this.assertObjectId(body?.examId, 'examId');
    const attemptId = this.assertObjectId(body?.attemptId, 'attemptId');

    await this.proctorService.verifyStudentAttempt(attemptId, examId, user.id);

    const heartbeat = this.proctorService.recordHeartbeat(client.id, user.id, {
      examId,
      attemptId,
      isFullscreen: body?.isFullscreen,
      tabFocused: body?.tabFocused,
      answeredCount: body?.answeredCount,
    });

    this.server
      ?.to(this.proctorService.getExamRoom(examId))
      .emit('student:heartbeat', {
        ...heartbeat,
        fullName: user.fullName,
      });

    return { ok: true, serverTime: heartbeat.lastHeartbeatAt };
  }

  @SubscribeMessage('student:violation')
  async handleStudentViolation(
    @ConnectedSocket() client: ProctorSocket,
    @MessageBody() body: StudentViolationPayload,
  ) {
    const user = this.assertAuthenticated(client);
    const examId = this.assertObjectId(body?.examId, 'examId');
    const attemptId = this.assertObjectId(body?.attemptId, 'attemptId');

    if (!this.proctorService.isValidViolationType(body?.type)) {
      throw new WsException('Loại vi phạm không hợp lệ');
    }

    await this.proctorService.verifyStudentAttempt(attemptId, examId, user.id);

    if (this.attemptsService) {
      try {
        return await this.attemptsService.recordViolation(user.id, attemptId, {
          type: body.type,
          detail: typeof body.detail === 'string' ? body.detail.slice(0, 500) : undefined,
        });
      } catch (err) {
        this.logger.warn(
          `WS violation error for attempt ${attemptId}: ${err instanceof Error ? err.message : String(err)}`,
        );
        throw new WsException(
          err instanceof Error ? err.message : 'Không thể ghi nhận vi phạm',
        );
      }
    }

    const fallbackEvent = {
      id: `ws-${Date.now()}`,
      attemptId,
      examId,
      userId: user.id,
      fullName: user.fullName,
      type: body.type,
      detail: typeof body.detail === 'string' ? body.detail.slice(0, 500) : null,
      violationCount: 1,
      maxViolations: 3,
      terminated: false,
      createdAt: new Date().toISOString(),
    };
    this.proctorService.notifyViolation(fallbackEvent);
    return fallbackEvent;
  }
}
