import { BadRequestException, ConflictException } from '@nestjs/common';
import { ExamStatus, Role } from '@prisma/client';
import { AttemptsService } from '../attempts/attempts.service';
import { PrismaService } from '../database/prisma.service';
import { ExamsService } from './exams.service';

describe('Exam Scheduling, Reopening & Hard Cutoff', () => {
  describe('ExamsService.reopen', () => {
    it('throws BadRequestException if exam is not CLOSED', async () => {
      const prisma: any = {
        exam: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'exam-1',
            managerId: 'mgr-1',
            status: ExamStatus.PUBLISHED,
          }),
          update: jest.fn(),
        },
        $transaction: jest.fn((cb: any) => cb(prisma)),
      };
      const service = new ExamsService(prisma as PrismaService);

      await expect(
        service.reopen('exam-1', 'mgr-1', Role.EXAM_MANAGER),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.exam.update).not.toHaveBeenCalled();
    });

    it('successfully reopens exam when CLOSED with optional closesAt', async () => {
      const prisma: any = {
        exam: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'exam-1',
            managerId: 'mgr-1',
            status: ExamStatus.CLOSED,
            updatedAt: new Date(),
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue({
            id: 'exam-1',
            status: ExamStatus.PUBLISHED,
          }),
        },
        $transaction: jest.fn((cb: any) => cb(prisma)),
      };
      const service = new ExamsService(prisma as PrismaService);

      const result = await service.reopen('exam-1', 'mgr-1', Role.EXAM_MANAGER, {
        closesAt: '2026-10-25T17:00:00.000Z',
      });
      expect(result.status).toBe(ExamStatus.PUBLISHED);
      expect(prisma.exam.update).toHaveBeenCalledWith({
        where: { id: 'exam-1' },
        data: {
          status: ExamStatus.PUBLISHED,
          closedAt: null,
          closesAt: new Date('2026-10-25T17:00:00.000Z'),
        },
      });
    });
  });

  describe('AttemptsService.start - Scheduling & Quota checks', () => {
    const defaultExam = {
      id: 'exam-1',
      title: 'Exam 1',
      instructions: null,
      durationMinutes: 60,
      status: ExamStatus.PUBLISHED,
      opensAt: null as Date | null,
      closesAt: null as Date | null,
      maxAttempts: 1,
      _count: { questions: 5 },
    };

    it('rejects attempt when exam opensAt is in the future', async () => {
      const futureOpen = new Date(Date.now() + 3600_000);
      const mockRepo = {
        findExamForStart: jest.fn().mockResolvedValue({
          ...defaultExam,
          opensAt: futureOpen,
        }),
        findInProgress: jest.fn().mockResolvedValue(null),
        countSubmitted: jest.fn().mockResolvedValue(0),
      } as any;
      const service = new AttemptsService(mockRepo);

      await expect(service.start('user-1', 'exam-1')).rejects.toThrow(
        ConflictException,
      );
    });

    it('rejects attempt when exam closesAt has already passed', async () => {
      const pastClose = new Date(Date.now() - 60_000);
      const mockRepo = {
        findExamForStart: jest.fn().mockResolvedValue({
          ...defaultExam,
          closesAt: pastClose,
        }),
        findInProgress: jest.fn().mockResolvedValue(null),
        countSubmitted: jest.fn().mockResolvedValue(0),
      } as any;
      const service = new AttemptsService(mockRepo);

      await expect(service.start('user-1', 'exam-1')).rejects.toThrow(
        ConflictException,
      );
    });

    it('rejects attempt when user has already reached maxAttempts', async () => {
      const mockRepo = {
        findExamForStart: jest.fn().mockResolvedValue({
          ...defaultExam,
          maxAttempts: 2,
        }),
        findInProgress: jest.fn().mockResolvedValue(null),
        countSubmitted: jest.fn().mockResolvedValue(2),
      } as any;
      const service = new AttemptsService(mockRepo);

      await expect(service.start('user-1', 'exam-1')).rejects.toThrow(
        ConflictException,
      );
      expect(mockRepo.countSubmitted).toHaveBeenCalledWith('user-1', 'exam-1');
    });

    it('applies Hard Cutoff: bounds deadlineAt to closesAt if closesAt is sooner than full duration', async () => {
      const closesAt = new Date(Date.now() + 10 * 60_000);
      let capturedDeadline: Date | undefined;

      const mockRepo = {
        findExamForStart: jest.fn().mockResolvedValue({
          ...defaultExam,
          closesAt,
        }),
        findInProgress: jest.fn().mockResolvedValue(null),
        countSubmitted: jest.fn().mockResolvedValue(0),
        createOrResume: jest.fn().mockImplementation(async (data) => {
          capturedDeadline = data.deadlineAt;
          return {
            attempt: {
              id: 'attempt-1',
              examId: 'exam-1',
              userId: 'user-1',
              status: 'IN_PROGRESS',
              startedAt: new Date(),
              deadlineAt: data.deadlineAt,
              totalQuestions: 5,
            },
            resumed: false,
          };
        }),
        listQuestions: jest.fn().mockResolvedValue([]),
        listAnswers: jest.fn().mockResolvedValue([]),
      } as any;

      const service = new AttemptsService(mockRepo);
      const res = await service.start('user-1', 'exam-1');

      expect(res.resumed).toBe(false);
      expect(capturedDeadline).toEqual(closesAt);
    });
  });
});
