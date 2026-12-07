import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  AttemptStatus,
  ClassroomMemberStatus,
  ExamStatus,
  Role,
} from '@prisma/client';
import { ClassroomsController } from '../classrooms/classrooms.controller';
import { ClassroomsService } from '../classrooms/classrooms.service';
import { PrismaService } from '../database/prisma.service';
import { ExamCacheService } from './exam-cache.service';
import { ExamsController } from './exams.controller';
import { ExamsService } from './exams.service';

describe('Task 15 — Classroom Assignments & Student Tasks', () => {
  let examsService: ExamsService;
  let mockPrisma: any;
  let mockExamCache: { invalidate: jest.Mock };
  let mockClassrooms: { isMember: jest.Mock; findOwner: jest.Mock };

  beforeEach(() => {
    mockPrisma = {
      classroomMember: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
      },
      exam: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      attempt: {
        findMany: jest.fn(),
      },
      $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => {
        const tx = {
          $runCommandRaw: jest.fn().mockResolvedValue({ nModified: 1 }),
          exam: {
            findUnique: jest.fn().mockResolvedValue({ updatedAt: new Date() }),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            update: mockPrisma.exam.update,
          },
        };
        return cb(tx);
      }),
    };
    mockExamCache = {
      invalidate: jest.fn().mockResolvedValue(undefined),
    };
    mockClassrooms = {
      isMember: jest.fn(),
      findOwner: jest.fn(),
    };

    examsService = new ExamsService(
      mockPrisma as PrismaService,
      mockExamCache as unknown as ExamCacheService,
      mockClassrooms as unknown as ClassroomsService,
    );
  });

  describe('listStudentAssignments', () => {
    it('excludes PENDING and REJECTED memberships and returns empty when no approved classes', async () => {
      mockPrisma.classroomMember.findMany.mockResolvedValue([
        { classroomId: 'class-pending', status: ClassroomMemberStatus.PENDING },
        { classroomId: 'class-rejected', status: ClassroomMemberStatus.REJECTED },
      ]);

      const res = await examsService.listStudentAssignments('student-1');

      expect(res).toEqual({
        summary: {
          total: 0,
          todo: 0,
          inProgress: 0,
          completed: 0,
          overdue: 0,
          upcoming: 0,
        },
        items: [],
      });
      expect(mockPrisma.exam.findMany).not.toHaveBeenCalled();
    });

    it('classifies TODO, IN_PROGRESS, COMPLETED, UPCOMING, OVERDUE accurately, strips accessCode, and sorts by priority', async () => {
      const now = Date.now();
      mockPrisma.classroomMember.findMany.mockResolvedValue([
        { classroomId: 'class-1', status: ClassroomMemberStatus.APPROVED },
        { classroomId: 'class-2', status: ClassroomMemberStatus.PENDING },
      ]);

      mockPrisma.exam.findMany.mockResolvedValue([
        {
          id: 'exam-overdue',
          title: 'Overdue Quiz',
          status: ExamStatus.PUBLISHED,
          classroomId: 'class-1',
          maxAttempts: 1,
          accessCode: null,
          opensAt: new Date(now - 7200_000),
          closesAt: new Date(now - 60_000),
          publishedAt: new Date(now - 7200_000),
          classroom: { id: 'class-1', name: '10A1', code: 'ABC234' },
          _count: { questions: 10 },
        },
        {
          id: 'exam-completed',
          title: 'Completed Quiz',
          status: ExamStatus.PUBLISHED,
          classroomId: 'class-1',
          maxAttempts: 2,
          accessCode: 'SECRET',
          opensAt: null,
          closesAt: new Date(now + 86400_000),
          publishedAt: new Date(now - 3600_000),
          classroom: { id: 'class-1', name: '10A1', code: 'ABC234' },
          _count: { questions: 5 },
        },
        {
          id: 'exam-upcoming',
          title: 'Upcoming Quiz',
          status: ExamStatus.PUBLISHED,
          classroomId: 'class-1',
          maxAttempts: 1,
          accessCode: null,
          opensAt: new Date(now + 3600_000),
          closesAt: new Date(now + 7200_000),
          publishedAt: new Date(now - 1000),
          classroom: { id: 'class-1', name: '10A1', code: 'ABC234' },
          _count: { questions: 15 },
        },
        {
          id: 'exam-todo',
          title: 'Todo Quiz',
          status: ExamStatus.PUBLISHED,
          classroomId: 'class-1',
          maxAttempts: 1,
          accessCode: 'CODE1',
          opensAt: new Date(now - 3600_000),
          closesAt: new Date(now + 3600_000),
          publishedAt: new Date(now - 3600_000),
          classroom: { id: 'class-1', name: '10A1', code: 'ABC234' },
          _count: { questions: 8 },
        },
        {
          id: 'exam-active',
          title: 'Active Quiz',
          status: ExamStatus.PUBLISHED,
          classroomId: 'class-1',
          maxAttempts: 1,
          accessCode: null,
          opensAt: null,
          closesAt: new Date(now + 7200_000),
          publishedAt: new Date(now - 1800_000),
          classroom: { id: 'class-1', name: '10A1', code: 'ABC234' },
          _count: { questions: 12 },
        },
      ]);

      mockPrisma.attempt.findMany.mockResolvedValue([
        {
          id: 'att-active',
          examId: 'exam-active',
          status: AttemptStatus.IN_PROGRESS,
          score: null,
          submittedAt: null,
          deadlineAt: new Date(now + 1800_000),
        },
        {
          id: 'att-done-1',
          examId: 'exam-completed',
          status: AttemptStatus.SUBMITTED,
          score: 7.5,
          submittedAt: new Date(now - 1200_000),
          deadlineAt: new Date(now - 1000_000),
        },
        {
          id: 'att-done-2',
          examId: 'exam-completed',
          status: AttemptStatus.SUBMITTED,
          score: 9.0,
          submittedAt: new Date(now - 600_000),
          deadlineAt: new Date(now - 500_000),
        },
      ]);

      const result = await examsService.listStudentAssignments('student-1');

      expect(mockPrisma.exam.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: ExamStatus.PUBLISHED,
            classroomId: { in: ['class-1'] },
          },
        }),
      );
      expect(result.summary).toEqual({
        total: 5,
        todo: 1,
        inProgress: 1,
        completed: 1,
        overdue: 1,
        upcoming: 1,
      });
      expect(result.items.map((item) => item.id)).toEqual([
        'exam-active',
        'exam-todo',
        'exam-upcoming',
        'exam-completed',
        'exam-overdue',
      ]);

      const activeItem = result.items[0];
      expect(activeItem.taskStatus).toBe('IN_PROGRESS');
      expect(activeItem.activeAttemptId).toBe('att-active');

      const todoItem = result.items[1];
      expect(todoItem.taskStatus).toBe('TODO');
      expect(todoItem.requiresAccessCode).toBe(true);
      expect((todoItem as any).accessCode).toBeUndefined();

      const completedItem = result.items[3];
      expect(completedItem.taskStatus).toBe('COMPLETED');
      expect(completedItem.attemptsUsed).toBe(2);
      expect(completedItem.remainingAttempts).toBe(0);
      expect(completedItem.bestScore).toBe(9.0);
    });

    it('filters items by taskStatus while keeping full summary counts', async () => {
      const now = Date.now();
      mockPrisma.classroomMember.findMany.mockResolvedValue([
        { classroomId: 'class-1', status: ClassroomMemberStatus.APPROVED },
      ]);
      mockPrisma.exam.findMany.mockResolvedValue([
        {
          id: 'exam-todo',
          title: 'Todo Quiz',
          status: ExamStatus.PUBLISHED,
          classroomId: 'class-1',
          maxAttempts: 1,
          accessCode: null,
          opensAt: null,
          closesAt: new Date(now + 3600_000),
          publishedAt: new Date(now - 1000),
        },
        {
          id: 'exam-done',
          title: 'Done Quiz',
          status: ExamStatus.PUBLISHED,
          classroomId: 'class-1',
          maxAttempts: 1,
          accessCode: null,
          opensAt: null,
          closesAt: new Date(now + 3600_000),
          publishedAt: new Date(now - 2000),
        },
      ]);
      mockPrisma.attempt.findMany.mockResolvedValue([
        {
          id: 'att-1',
          examId: 'exam-done',
          status: AttemptStatus.SUBMITTED,
          score: 8,
          submittedAt: new Date(now - 500),
          deadlineAt: new Date(now - 400),
        },
      ]);

      const res = await examsService.listStudentAssignments('student-1', {
        taskStatus: 'TODO',
      });

      expect(res.summary).toMatchObject({ total: 2, todo: 1, completed: 1 });
      expect(res.items).toHaveLength(1);
      expect(res.items[0].id).toBe('exam-todo');
    });
  });

  describe('assignToClassroom & update classroomId', () => {
    it('assigns an existing exam to an owned classroom and invalidates exam cache', async () => {
      mockPrisma.exam.findUnique.mockResolvedValue({
        id: 'exam-1',
        managerId: 'mgr-1',
        status: ExamStatus.DRAFT,
        questions: [],
      });
      mockClassrooms.findOwner.mockResolvedValue({
        id: 'class-1',
        managerId: 'mgr-1',
      });
      mockPrisma.exam.update.mockResolvedValue({
        id: 'exam-1',
        classroomId: 'class-1',
      });

      const updated = await examsService.assignToClassroom(
        'exam-1',
        'class-1',
        'mgr-1',
        Role.EXAM_MANAGER,
      );

      expect(mockPrisma.exam.update).toHaveBeenCalledWith({
        where: { id: 'exam-1' },
        data: { classroom: { connect: { id: 'class-1' } } },
      });
      expect(mockExamCache.invalidate).toHaveBeenCalledWith('exam-1');
      expect(updated.classroomId).toBe('class-1');
    });

    it('unassigns an exam from classroom when classroomId is null', async () => {
      mockPrisma.exam.findUnique.mockResolvedValue({
        id: 'exam-1',
        managerId: 'mgr-1',
        status: ExamStatus.PUBLISHED,
        classroomId: 'class-1',
        questions: [],
      });
      mockPrisma.exam.update.mockResolvedValue({
        id: 'exam-1',
        classroomId: null,
      });

      const updated = await examsService.assignToClassroom(
        'exam-1',
        null,
        'mgr-1',
        Role.EXAM_MANAGER,
      );

      expect(mockPrisma.exam.update).toHaveBeenCalledWith({
        where: { id: 'exam-1' },
        data: { classroom: { disconnect: true } },
      });
      expect(mockExamCache.invalidate).toHaveBeenCalledWith('exam-1');
      expect(updated.classroomId).toBeNull();
    });

    it('throws ForbiddenException when manager does not own target classroom', async () => {
      mockPrisma.exam.findUnique.mockResolvedValue({
        id: 'exam-1',
        managerId: 'mgr-1',
        status: ExamStatus.DRAFT,
        questions: [],
      });
      mockClassrooms.findOwner.mockResolvedValue({
        id: 'class-other',
        managerId: 'mgr-other',
      });

      await expect(
        examsService.assignToClassroom(
          'exam-1',
          'class-other',
          'mgr-1',
          Role.EXAM_MANAGER,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws NotFoundException when target classroom does not exist', async () => {
      mockPrisma.exam.findUnique.mockResolvedValue({
        id: 'exam-1',
        managerId: 'mgr-1',
        status: ExamStatus.DRAFT,
        questions: [],
      });
      mockClassrooms.findOwner.mockResolvedValue(null);

      await expect(
        examsService.assignToClassroom(
          'exam-1',
          'class-404',
          'mgr-1',
          Role.EXAM_MANAGER,
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('Controllers delegation for Task 15 endpoints', () => {
    it('ExamsController.listAssignments delegates to ExamsService.listStudentAssignments', async () => {
      const mockService = {
        listStudentAssignments: jest
          .fn()
          .mockResolvedValue({ summary: { total: 0 }, items: [] }),
      };
      const controller = new ExamsController(mockService as any);
      const req = { user: { id: 'student-1', role: Role.STUDENT } } as any;

      await controller.listAssignments(req, { taskStatus: 'TODO' });

      expect(mockService.listStudentAssignments).toHaveBeenCalledWith(
        'student-1',
        { taskStatus: 'TODO' },
      );
    });

    it('ClassroomsController.assignExam & unassignExam delegate properly', async () => {
      const mockClassroomsSvc = {
        assertAccess: jest.fn().mockResolvedValue({ id: 'class-1' }),
      };
      const mockExamsSvc = {
        assignToClassroom: jest.fn().mockResolvedValue({ id: 'exam-1' }),
      };
      const controller = new ClassroomsController(
        mockClassroomsSvc as any,
        mockExamsSvc as any,
      );
      const req = { user: { id: 'mgr-1', role: Role.EXAM_MANAGER } } as any;

      await controller.assignExam('class-1', 'exam-1', req);
      expect(mockExamsSvc.assignToClassroom).toHaveBeenCalledWith(
        'exam-1',
        'class-1',
        'mgr-1',
        Role.EXAM_MANAGER,
      );

      await controller.unassignExam('class-1', 'exam-1', req);
      expect(mockClassroomsSvc.assertAccess).toHaveBeenCalledWith(
        'class-1',
        'mgr-1',
        Role.EXAM_MANAGER,
      );
      expect(mockExamsSvc.assignToClassroom).toHaveBeenLastCalledWith(
        'exam-1',
        null,
        'mgr-1',
        Role.EXAM_MANAGER,
      );
    });
  });
});
