import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AttemptStatus, ExamStatus, Role } from '@prisma/client';
import { AttemptsService } from '../attempts/attempts.service';
import { PrismaService } from '../database/prisma.service';
import { ExamsService } from './exams.service';

function makeExamPrisma(overrides: Record<string, any> = {}) {
  const prisma: any = {
    exam: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'exam-1' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({ id: 'exam-1' }),
      ...overrides.exam,
    },
    attempt: {
      findMany: jest.fn().mockResolvedValue([]),
      ...overrides.attempt,
    },
    classroom: {
      findUnique: jest.fn(),
      ...overrides.classroom,
    },
    classroomMember: {
      findUnique: jest.fn(),
      ...overrides.classroomMember,
    },
    $transaction: jest.fn((cb: any) => cb(prisma)),
  };
  return prisma;
}

describe('TASK-11: Exam Attempt Limits, Schedule Validation & Access Code', () => {
  describe('ExamsService - Schedule validation & accessCode persistence', () => {
    it('rejects create when opensAt is equal to or after closesAt', async () => {
      const prisma = makeExamPrisma();
      const service = new ExamsService(prisma as PrismaService);

      await expect(
        service.create('mgr-1', {
          title: 'Midterm',
          durationMinutes: 45,
          opensAt: '2026-10-20T10:00:00.000Z',
          closesAt: '2026-10-20T09:00:00.000Z',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.create('mgr-1', {
          title: 'Midterm',
          durationMinutes: 45,
          opensAt: '2026-10-20T10:00:00.000Z',
          closesAt: '2026-10-20T10:00:00.000Z',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.exam.create).not.toHaveBeenCalled();
    });

    it('persists trimmed accessCode and maxAttempts on create', async () => {
      const prisma = makeExamPrisma();
      const service = new ExamsService(prisma as PrismaService);

      await service.create('mgr-1', {
        title: 'Midterm',
        durationMinutes: 45,
        maxAttempts: 3,
        accessCode: '  MATH-2026  ',
        opensAt: '2026-10-20T08:00:00.000Z',
        closesAt: '2026-10-20T12:00:00.000Z',
      });

      expect(prisma.exam.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          maxAttempts: 3,
          accessCode: 'MATH-2026',
          opensAt: new Date('2026-10-20T08:00:00.000Z'),
          closesAt: new Date('2026-10-20T12:00:00.000Z'),
        }),
      });
    });

    it('rejects update when new closesAt is before existing opensAt', async () => {
      const prisma = makeExamPrisma({
        exam: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'exam-1',
            managerId: 'mgr-1',
            status: ExamStatus.DRAFT,
            opensAt: new Date('2026-10-20T10:00:00.000Z'),
            closesAt: new Date('2026-10-20T15:00:00.000Z'),
          }),
        },
      });
      const service = new ExamsService(prisma as PrismaService);

      await expect(
        service.update(
          'exam-1',
          'mgr-1',
          { closesAt: '2026-10-20T09:00:00.000Z' },
          Role.EXAM_MANAGER,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.exam.update).not.toHaveBeenCalled();
    });

    it('allows clearing accessCode on update with empty string or null', async () => {
      const prisma = makeExamPrisma({
        exam: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'exam-1',
            managerId: 'mgr-1',
            status: ExamStatus.PUBLISHED,
            opensAt: null,
            closesAt: null,
            accessCode: 'SECRET',
            updatedAt: new Date(),
          }),
          update: jest.fn().mockResolvedValue({ id: 'exam-1', accessCode: null }),
        },
      });
      const service = new ExamsService(prisma as PrismaService);

      await service.update(
        'exam-1',
        'mgr-1',
        { accessCode: '   ' },
        Role.EXAM_MANAGER,
      );

      expect(prisma.exam.update).toHaveBeenCalledWith({
        where: { id: 'exam-1' },
        data: expect.objectContaining({ accessCode: null }),
      });
    });

    it('rejects reopen when closesAt is before exam opensAt', async () => {
      const prisma = makeExamPrisma({
        exam: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'exam-1',
            managerId: 'mgr-1',
            status: ExamStatus.CLOSED,
            opensAt: new Date('2026-10-20T10:00:00.000Z'),
          }),
        },
      });
      const service = new ExamsService(prisma as PrismaService);

      await expect(
        service.reopen('exam-1', 'mgr-1', Role.EXAM_MANAGER, {
          closesAt: '2026-10-20T09:00:00.000Z',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.exam.update).not.toHaveBeenCalled();
    });
  });

  describe('ExamsService - Student view sanitization & remaining attempts', () => {
    const sampleExam = {
      id: 'exam-1',
      title: 'Protected Exam',
      managerId: 'mgr-1',
      status: ExamStatus.PUBLISHED,
      maxAttempts: 3,
      accessCode: 'SECRET-99',
      classroomId: null,
      questions: [
        {
          id: 'q-1',
          content: '2 + 2 = ?',
          position: 1,
          options: [
            { id: 'o-1', content: '3', position: 1, isCorrect: false },
            { id: 'o-2', content: '4', position: 2, isCorrect: true },
          ],
        },
      ],
    };

    it('strips accessCode and returns remainingAttempts & requiresAccessCode for STUDENT in findOne', async () => {
      const prisma = makeExamPrisma({
        exam: { findUnique: jest.fn().mockResolvedValue(sampleExam) },
        attempt: {
          findMany: jest.fn().mockResolvedValue([
            { examId: 'exam-1', status: AttemptStatus.SUBMITTED, deadlineAt: new Date() },
            { examId: 'exam-1', status: AttemptStatus.SUBMITTED, deadlineAt: new Date() },
          ]),
        },
      });
      const service = new ExamsService(prisma as PrismaService);

      const result: any = await service.findOne('exam-1', 'student-1', Role.STUDENT);

      expect(result.accessCode).toBeUndefined();
      expect(result.requiresAccessCode).toBe(true);
      expect(result.attemptsUsed).toBe(2);
      expect(result.remainingAttempts).toBe(1);
      expect(result.hasActiveAttempt).toBe(false);
    });

    it('clamps remainingAttempts to 0 when attemptsUsed exceeds maxAttempts', async () => {
      const prisma = makeExamPrisma({
        exam: {
          findUnique: jest.fn().mockResolvedValue({
            ...sampleExam,
            maxAttempts: 1,
            accessCode: null,
          }),
        },
        attempt: {
          findMany: jest.fn().mockResolvedValue([
            { examId: 'exam-1', status: AttemptStatus.SUBMITTED, deadlineAt: new Date() },
            { examId: 'exam-1', status: AttemptStatus.SUBMITTED, deadlineAt: new Date() },
            { examId: 'exam-1', status: AttemptStatus.IN_PROGRESS, deadlineAt: new Date(Date.now() + 60_000) },
          ]),
        },
      });
      const service = new ExamsService(prisma as PrismaService);

      const result: any = await service.findOne('exam-1', 'student-1', Role.STUDENT);

      expect(result.requiresAccessCode).toBe(false);
      expect(result.attemptsUsed).toBe(2);
      expect(result.remainingAttempts).toBe(0);
      expect(result.hasActiveAttempt).toBe(true);
    });

    it('keeps accessCode visible for EXAM_MANAGER owner in findOne', async () => {
      const prisma = makeExamPrisma({
        exam: { findUnique: jest.fn().mockResolvedValue(sampleExam) },
      });
      const service = new ExamsService(prisma as PrismaService);

      const result: any = await service.findOne('exam-1', 'mgr-1', Role.EXAM_MANAGER);
      expect(result.accessCode).toBe('SECRET-99');
    });

    it('strips accessCode and enriches attempt stats for STUDENT in findAll', async () => {
      const prisma = makeExamPrisma({
        exam: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'exam-1',
              title: 'Protected Exam',
              status: ExamStatus.PUBLISHED,
              maxAttempts: 2,
              accessCode: 'CODE-1',
            },
          ]),
        },
        attempt: {
          findMany: jest.fn().mockResolvedValue([
            { examId: 'exam-1', status: AttemptStatus.SUBMITTED, deadlineAt: new Date() },
          ]),
        },
      });
      const service = new ExamsService(prisma as PrismaService);

      const result: any[] = await service.findAll('student-1', Role.STUDENT);

      expect(result).toHaveLength(1);
      expect(result[0].accessCode).toBeUndefined();
      expect(result[0].requiresAccessCode).toBe(true);
      expect(result[0].attemptsUsed).toBe(1);
      expect(result[0].remainingAttempts).toBe(1);
    });
  });

  describe('AttemptsService.start - Access code validation', () => {
    const protectedExam = {
      id: 'exam-1',
      title: 'Protected Exam',
      instructions: null,
      durationMinutes: 60,
      status: ExamStatus.PUBLISHED,
      opensAt: null,
      closesAt: null,
      maxAttempts: 2,
      accessCode: 'FINAL-2026',
      enableProctoring: true,
      maxViolations: 3,
      managerId: 'mgr-1',
      classroomId: null,
      _count: { questions: 5 },
    };

    it('throws ForbiddenException when exam has accessCode and none is provided', async () => {
      const mockRepo = {
        findExamForStart: jest.fn().mockResolvedValue(protectedExam),
        findInProgress: jest.fn().mockResolvedValue(null),
      } as any;
      const service = new AttemptsService(mockRepo);

      await expect(
        service.start('student-1', 'exam-1', Role.STUDENT),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws ForbiddenException when provided accessCode does not match', async () => {
      const mockRepo = {
        findExamForStart: jest.fn().mockResolvedValue(protectedExam),
        findInProgress: jest.fn().mockResolvedValue(null),
      } as any;
      const service = new AttemptsService(mockRepo);

      await expect(
        service.start('student-1', 'exam-1', Role.STUDENT, 'WRONG'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('starts attempt when matching accessCode is provided', async () => {
      const mockRepo = {
        findExamForStart: jest.fn().mockResolvedValue(protectedExam),
        findInProgress: jest.fn().mockResolvedValue(null),
        countSubmitted: jest.fn().mockResolvedValue(0),
        createOrResume: jest.fn().mockResolvedValue({
          attempt: {
            id: 'att-1',
            examId: 'exam-1',
            userId: 'student-1',
            status: AttemptStatus.IN_PROGRESS,
            startedAt: new Date(),
            deadlineAt: new Date(Date.now() + 3600_000),
            totalQuestions: 5,
            violationCount: 0,
            terminatedReason: null,
            shuffledMapping: null,
          },
          resumed: false,
        }),
        listQuestions: jest.fn().mockResolvedValue([]),
        listAnswers: jest.fn().mockResolvedValue([]),
      } as any;
      const service = new AttemptsService(mockRepo);

      const res = await service.start(
        'student-1',
        'exam-1',
        Role.STUDENT,
        ' FINAL-2026 ',
      );
      expect(res.attempt.id).toBe('att-1');
    });

    it('resumes an active in-progress attempt without requiring accessCode again', async () => {
      const mockRepo = {
        findExamForStart: jest.fn().mockResolvedValue(protectedExam),
        findInProgress: jest.fn().mockResolvedValue({
          id: 'att-1',
          examId: 'exam-1',
          userId: 'student-1',
          status: AttemptStatus.IN_PROGRESS,
          startedAt: new Date(),
          deadlineAt: new Date(Date.now() + 3600_000),
          totalQuestions: 5,
          violationCount: 0,
          terminatedReason: null,
          shuffledMapping: null,
        }),
        listQuestions: jest.fn().mockResolvedValue([]),
        listAnswers: jest.fn().mockResolvedValue([]),
      } as any;
      const service = new AttemptsService(mockRepo);

      const res = await service.start('student-1', 'exam-1', Role.STUDENT);
      expect(res.resumed).toBe(true);
    });

    it('still enforces maxAttempts even when accessCode is valid', async () => {
      const mockRepo = {
        findExamForStart: jest.fn().mockResolvedValue(protectedExam),
        findInProgress: jest.fn().mockResolvedValue(null),
        countSubmitted: jest.fn().mockResolvedValue(2),
      } as any;
      const service = new AttemptsService(mockRepo);

      await expect(
        service.start('student-1', 'exam-1', Role.STUDENT, 'FINAL-2026'),
      ).rejects.toThrow(ConflictException);
    });
  });
});
