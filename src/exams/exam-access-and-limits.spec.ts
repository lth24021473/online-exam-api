import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { ExamStatus, Role } from '@prisma/client';
import { ExamsService } from './exams.service';
import { AttemptsService } from '../attempts/attempts.service';

describe('TASK-11: Exam Attempt Limits, Schedule Validation & Access Code', () => {
  describe('ExamsService - Schedule validation & accessCode persistence', () => {
    it('rejects create when opensAt is equal to or after closesAt', async () => {
      const mockRepo = {
        create: jest.fn(),
      } as any;
      const service = new ExamsService(mockRepo);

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

      expect(mockRepo.create).not.toHaveBeenCalled();
    });

    it('persists trimmed accessCode and maxAttempts on create', async () => {
      const mockRepo = {
        create: jest.fn().mockResolvedValue({ id: 'exam-1' }),
      } as any;
      const service = new ExamsService(mockRepo);

      await service.create('mgr-1', {
        title: 'Midterm',
        durationMinutes: 45,
        maxAttempts: 3,
        accessCode: '  MATH-2026  ',
        opensAt: '2026-10-20T08:00:00.000Z',
        closesAt: '2026-10-20T12:00:00.000Z',
      });

      expect(mockRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          maxAttempts: 3,
          accessCode: 'MATH-2026',
          opensAt: new Date('2026-10-20T08:00:00.000Z'),
          closesAt: new Date('2026-10-20T12:00:00.000Z'),
        }),
      );
    });

    it('rejects update when new closesAt is before existing opensAt', async () => {
      const mockRepo = {
        findById: jest.fn().mockResolvedValue({
          id: 'exam-1',
          managerId: 'mgr-1',
          status: ExamStatus.DRAFT,
          opensAt: new Date('2026-10-20T10:00:00.000Z'),
          closesAt: new Date('2026-10-20T15:00:00.000Z'),
        }),
        update: jest.fn(),
      } as any;
      const service = new ExamsService(mockRepo);

      await expect(
        service.update(
          'exam-1',
          'mgr-1',
          { closesAt: '2026-10-20T09:00:00.000Z' },
          Role.EXAM_MANAGER,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockRepo.update).not.toHaveBeenCalled();
    });

    it('allows clearing accessCode on update with empty string or null', async () => {
      const mockRepo = {
        findById: jest.fn().mockResolvedValue({
          id: 'exam-1',
          managerId: 'mgr-1',
          status: ExamStatus.PUBLISHED,
          opensAt: null,
          closesAt: null,
          accessCode: 'SECRET',
        }),
        update: jest.fn().mockResolvedValue({ id: 'exam-1', accessCode: null }),
      } as any;
      const service = new ExamsService(mockRepo);

      await service.update(
        'exam-1',
        'mgr-1',
        { accessCode: '   ' },
        Role.EXAM_MANAGER,
      );

      expect(mockRepo.update).toHaveBeenCalledWith(
        'exam-1',
        expect.objectContaining({ accessCode: null }),
        ExamStatus.PUBLISHED,
      );
    });

    it('rejects reopen when closesAt is before exam opensAt', async () => {
      const mockRepo = {
        findById: jest.fn().mockResolvedValue({
          id: 'exam-1',
          managerId: 'mgr-1',
          status: ExamStatus.CLOSED,
          opensAt: new Date('2026-10-20T10:00:00.000Z'),
        }),
        reopen: jest.fn(),
      } as any;
      const service = new ExamsService(mockRepo);

      await expect(
        service.reopen('exam-1', 'mgr-1', Role.EXAM_MANAGER, {
          closesAt: '2026-10-20T09:00:00.000Z',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mockRepo.reopen).not.toHaveBeenCalled();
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
      const mockRepo = {
        findById: jest.fn().mockResolvedValue(sampleExam),
        getStudentAttemptStatsForExams: jest.fn().mockResolvedValue(
          new Map([
            ['exam-1', { attemptsUsed: 2, hasActiveAttempt: false }],
          ]),
        ),
      } as any;
      const service = new ExamsService(mockRepo);

      const result: any = await service.findOne(
        'exam-1',
        'student-1',
        Role.STUDENT,
      );

      expect(result.accessCode).toBeUndefined();
      expect(result.requiresAccessCode).toBe(true);
      expect(result.attemptsUsed).toBe(2);
      expect(result.remainingAttempts).toBe(1);
      expect(result.hasActiveAttempt).toBe(false);
    });

    it('clamps remainingAttempts to 0 when attemptsUsed exceeds maxAttempts', async () => {
      const mockRepo = {
        findById: jest.fn().mockResolvedValue({
          ...sampleExam,
          maxAttempts: 1,
          accessCode: null,
        }),
        getStudentAttemptStatsForExams: jest.fn().mockResolvedValue(
          new Map([
            ['exam-1', { attemptsUsed: 2, hasActiveAttempt: true }],
          ]),
        ),
      } as any;
      const service = new ExamsService(mockRepo);

      const result: any = await service.findOne(
        'exam-1',
        'student-1',
        Role.STUDENT,
      );

      expect(result.requiresAccessCode).toBe(false);
      expect(result.attemptsUsed).toBe(2);
      expect(result.remainingAttempts).toBe(0);
      expect(result.hasActiveAttempt).toBe(true);
    });

    it('keeps accessCode visible for EXAM_MANAGER owner in findOne', async () => {
      const mockRepo = {
        findById: jest.fn().mockResolvedValue(sampleExam),
      } as any;
      const service = new ExamsService(mockRepo);

      const result: any = await service.findOne(
        'exam-1',
        'mgr-1',
        Role.EXAM_MANAGER,
      );

      expect(result.accessCode).toBe('SECRET-99');
    });

    it('strips accessCode and enriches attempt stats for STUDENT in findAll', async () => {
      const mockRepo = {
        findManyPublished: jest.fn().mockResolvedValue([
          {
            id: 'exam-1',
            title: 'Protected Exam',
            status: ExamStatus.PUBLISHED,
            maxAttempts: 2,
            accessCode: 'CODE-1',
          },
        ]),
        getStudentAttemptStatsForExams: jest.fn().mockResolvedValue(
          new Map([
            ['exam-1', { attemptsUsed: 1, hasActiveAttempt: false }],
          ]),
        ),
      } as any;
      const service = new ExamsService(mockRepo);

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
      opensAt: null as Date | null,
      closesAt: null as Date | null,
      maxAttempts: 2,
      accessCode: 'MATH-2026',
      classroomId: null,
      managerId: 'mgr-1',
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
        service.start('student-1', 'exam-1', Role.STUDENT, 'WRONG-CODE'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('starts attempt when matching accessCode is provided', async () => {
      const deadlineAt = new Date(Date.now() + 60 * 60_000);
      const mockRepo = {
        findExamForStart: jest.fn().mockResolvedValue(protectedExam),
        findInProgress: jest.fn().mockResolvedValue(null),
        countSubmitted: jest.fn().mockResolvedValue(0),
        createOrResume: jest.fn().mockResolvedValue({
          resumed: false,
          attempt: { id: 'attempt-1', examId: 'exam-1', deadlineAt },
        }),
      } as any;
      const service = new AttemptsService(mockRepo);
      (service as any).buildSession = jest.fn().mockResolvedValue({
        attemptId: 'attempt-1',
      });

      const result = await service.start(
        'student-1',
        'exam-1',
        Role.STUDENT,
        '  MATH-2026  ',
      );

      expect(result.resumed).toBe(false);
      expect(mockRepo.createOrResume).toHaveBeenCalledTimes(1);
    });

    it('resumes an active in-progress attempt without requiring accessCode again', async () => {
      const activeAttempt = {
        id: 'attempt-active',
        examId: 'exam-1',
        deadlineAt: new Date(Date.now() + 30 * 60_000),
      };
      const mockRepo = {
        findExamForStart: jest.fn().mockResolvedValue(protectedExam),
        findInProgress: jest.fn().mockResolvedValue(activeAttempt),
      } as any;
      const service = new AttemptsService(mockRepo);
      (service as any).buildSession = jest.fn().mockResolvedValue({
        attemptId: 'attempt-active',
      });

      const result = await service.start('student-1', 'exam-1', Role.STUDENT);

      expect(result.resumed).toBe(true);
      expect(result.attemptId).toBe('attempt-active');
    });

    it('still enforces maxAttempts even when accessCode is valid', async () => {
      const mockRepo = {
        findExamForStart: jest.fn().mockResolvedValue(protectedExam),
        findInProgress: jest.fn().mockResolvedValue(null),
        countSubmitted: jest.fn().mockResolvedValue(2),
      } as any;
      const service = new AttemptsService(mockRepo);

      await expect(
        service.start('student-1', 'exam-1', Role.STUDENT, 'MATH-2026'),
      ).rejects.toThrow(ConflictException);
    });
  });
});
