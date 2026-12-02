import { ForbiddenException } from '@nestjs/common';
import { ClassroomMemberStatus, ExamStatus, Role } from '@prisma/client';
import { ClassroomsController } from './classrooms.controller';
import {
  ClassroomsService,
  PUBLIC_CLASSROOM_SELECT,
} from './classrooms.service';
import { ExamsService } from '../exams/exams.service';
import { PrismaService } from '../database/prisma.service';
import { AttemptsService } from '../attempts/attempts.service';
import { AttemptsRepository } from '../attempts/attempts.repository';
import { ParseObjectIdPipe } from '../attempts/parse-object-id.pipe';

type MockType<T> = { [P in keyof T]?: jest.Mock };

describe('Classrooms & Exam Scope Isolation', () => {
  describe('Exam Scope Filtering in ExamsService', () => {
    let examsService: ExamsService;
    let mockPrisma: any;
    let mockClassrooms: { isMember: jest.Mock; findOwner: jest.Mock };

    beforeEach(() => {
      mockPrisma = {
        exam: {
          findMany: jest.fn().mockResolvedValue([]),
          findUnique: jest.fn(),
          create: jest.fn(),
        },
        attempt: { findMany: jest.fn().mockResolvedValue([]) },
      };
      mockClassrooms = {
        isMember: jest.fn(),
        findOwner: jest.fn(),
      };
      examsService = new ExamsService(
        mockPrisma as PrismaService,
        undefined,
        mockClassrooms as unknown as ClassroomsService,
      );
    });

    it('hides class exams from student GET /exams (only returns public published exams)', async () => {
      const publicExam = { id: 'exam-pub', title: 'Public Exam', status: ExamStatus.PUBLISHED, classroomId: null };
      mockPrisma.exam.findMany.mockResolvedValue([publicExam]);

      const result = await examsService.findAll('student-1', Role.STUDENT);

      expect(mockPrisma.exam.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { status: ExamStatus.PUBLISHED, OR: [{ classroomId: null }, { classroomId: { isSet: false } }] },
      }));
      expect(result[0]).toMatchObject({ id: 'exam-pub', title: 'Public Exam' });
    });

    it('hides class exams from manager GET /exams (only returns public manager exams)', async () => {
      const managerPublicExam = { id: 'exam-mgr-pub', title: 'Mgr Exam', managerId: 'mgr-1', classroomId: null };
      mockPrisma.exam.findMany.mockResolvedValue([managerPublicExam]);

      const result = await examsService.findAll('mgr-1', Role.EXAM_MANAGER);

      expect(mockPrisma.exam.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { managerId: 'mgr-1', OR: [{ classroomId: null }, { classroomId: { isSet: false } }] },
      }));
      expect(result).toEqual([managerPublicExam]);
    });

    it('returns class exams only via findByClassroom', async () => {
      const classExam = { id: 'exam-class-1', title: 'Class 10A1 Exam', classroomId: 'class-1' };
      mockPrisma.exam.findMany.mockResolvedValue([classExam]);

      const result = await examsService.findByClassroom('class-1', Role.STUDENT);

      expect(mockPrisma.exam.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { classroomId: 'class-1', status: ExamStatus.PUBLISHED },
      }));
      expect(result[0]).toMatchObject({ id: 'exam-class-1', title: 'Class 10A1 Exam' });
    });

    it('throws ForbiddenException when manager creates exam for classroom they do not own', async () => {
      mockClassrooms.findOwner.mockResolvedValue({ id: 'class-1', managerId: 'other-manager' });

      await expect(
        examsService.create('mgr-1', { title: 'Unauthorized Exam', durationMinutes: 45, classroomId: 'class-1' }),
      ).rejects.toThrow(new ForbiddenException('Bạn không quản lý lớp học này'));
      expect(mockPrisma.exam.create).not.toHaveBeenCalled();
    });

    it('allows manager who owns classroom to create class exam', async () => {
      mockClassrooms.findOwner.mockResolvedValue({ id: 'class-1', managerId: 'mgr-1' });
      mockPrisma.exam.create.mockResolvedValue({ id: 'exam-new', title: 'Math Test', classroomId: 'class-1' });

      const result = await examsService.create('mgr-1', { title: 'Math Test', durationMinutes: 45, classroomId: 'class-1' });

      expect(mockClassrooms.findOwner).toHaveBeenCalledWith('class-1');
      expect(mockPrisma.exam.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ title: 'Math Test', classroom: { connect: { id: 'class-1' } } }),
      });
      expect(result.id).toBe('exam-new');
    });

    it('blocks non-member student from viewing class exam detail (403 Forbidden)', async () => {
      mockPrisma.exam.findUnique.mockResolvedValue({
        id: 'exam-class-1', title: 'Class Exam', managerId: 'mgr-1', status: ExamStatus.PUBLISHED, classroomId: 'class-1', questions: [],
      });
      mockClassrooms.isMember.mockResolvedValue(false);

      await expect(
        examsService.findOne('exam-class-1', 'non-member-student', Role.STUDENT),
      ).rejects.toThrow(new ForbiddenException('Đề thi này chỉ dành cho học sinh trong lớp'));
      expect(mockClassrooms.isMember).toHaveBeenCalledWith('class-1', 'non-member-student');
    });

    it('allows member student to view class exam detail and strips correct options', async () => {
      mockPrisma.exam.findUnique.mockResolvedValue({
        id: 'exam-class-1', title: 'Class Exam', managerId: 'mgr-1', status: ExamStatus.PUBLISHED, classroomId: 'class-1',
        questions: [{ id: 'q1', content: '1 + 1 = ?', position: 1, options: [{ id: 'opt1', content: '2', position: 0, isCorrect: true }, { id: 'opt2', content: '3', position: 1, isCorrect: false }] }],
      });
      mockClassrooms.isMember.mockResolvedValue(true);

      const exam = await examsService.findOne('exam-class-1', 'member-student', Role.STUDENT);

      expect(exam.id).toBe('exam-class-1');
      expect((exam.questions[0].options[0] as any).isCorrect).toBeUndefined();
    });
  });

  describe('AttemptsService Class Exam Scope Isolation', () => {
    let attemptsService: AttemptsService;
    let mockAttemptsRepo: MockType<AttemptsRepository>;
    let mockClassrooms: { isMember: jest.Mock };

    beforeEach(() => {
      mockAttemptsRepo = {
        findExamForStart: jest.fn(),
        isUserAdmin: jest.fn(),
        findInProgress: jest.fn(),
        countSubmitted: jest.fn(),
        createOrResume: jest.fn(),
        listQuestions: jest.fn().mockResolvedValue([]),
        listAnswers: jest.fn().mockResolvedValue([]),
      };
      mockClassrooms = {
        isMember: jest.fn(),
      };
      attemptsService = new AttemptsService(
        mockAttemptsRepo as any,
        undefined,
        undefined,
        undefined,
        undefined,
        mockClassrooms as unknown as ClassroomsService,
      );
    });

    it('blocks non-member student from attempting class exam (403 Forbidden)', async () => {
      mockAttemptsRepo.findExamForStart!.mockResolvedValue({
        id: 'exam-class-1',
        title: 'Class Exam',
        status: ExamStatus.PUBLISHED,
        durationMinutes: 60,
        opensAt: null,
        closesAt: null,
        maxAttempts: 1,
        managerId: 'mgr-1',
        classroomId: 'class-1',
        _count: { questions: 10 },
      } as any);
      mockClassrooms.isMember.mockResolvedValue(false);
      mockAttemptsRepo.isUserAdmin!.mockResolvedValue(false);

      await expect(
        attemptsService.start('non-member-student', 'exam-class-1'),
      ).rejects.toThrow(
        new ForbiddenException('Đề thi này chỉ dành cho học sinh trong lớp'),
      );
      expect(mockClassrooms.isMember).toHaveBeenCalledWith('class-1', 'non-member-student');
    });

    it('allows member student to attempt class exam', async () => {
      mockAttemptsRepo.findExamForStart!.mockResolvedValue({
        id: 'exam-class-1',
        title: 'Class Exam',
        instructions: null,
        status: ExamStatus.PUBLISHED,
        durationMinutes: 60,
        opensAt: null,
        closesAt: null,
        maxAttempts: 1,
        managerId: 'mgr-1',
        classroomId: 'class-1',
        _count: { questions: 10 },
      } as any);
      mockClassrooms.isMember.mockResolvedValue(true);
      mockAttemptsRepo.findInProgress!.mockResolvedValue(null);
      mockAttemptsRepo.countSubmitted!.mockResolvedValue(0);
      mockAttemptsRepo.createOrResume!.mockResolvedValue({
        attempt: {
          id: 'attempt-1',
          userId: 'member-student',
          examId: 'exam-class-1',
          totalQuestions: 10,
          deadlineAt: new Date(Date.now() + 3600_000),
          startedAt: new Date(),
        },
        resumed: false,
      } as any);

      const session = await attemptsService.start('member-student', 'exam-class-1');
      expect(session.resumed).toBe(false);
      expect(session.attempt.id).toBe('attempt-1');
    });
  });

  describe('ClassroomsController Security & Endpoints', () => {
    let controller: ClassroomsController;
    let mockClassroomsService: MockType<ClassroomsService>;
    let mockExamsService: MockType<ExamsService>;

    beforeEach(() => {
      mockClassroomsService = {
        create: jest.fn(),
        updateClassroom: jest.fn(),
        regenerateCode: jest.fn(),
        findManaged: jest.fn(),
        findJoined: jest.fn(),
        join: jest.fn(),
        findById: jest.fn(),
        assertAccess: jest.fn(),
        findMembers: jest.fn(),
        approveMember: jest.fn(),
        rejectMember: jest.fn(),
        leaveClassroom: jest.fn(),
        removeMember: jest.fn(),
        deleteClassroom: jest.fn(),
      };
      mockExamsService = {
        findByClassroom: jest.fn(),
      };
      controller = new ClassroomsController(
        mockClassroomsService as any,
        mockExamsService as any,
      );
    });

    it('never exposes password in PUBLIC_CLASSROOM_SELECT used by ClassroomsService', () => {
      expect(PUBLIC_CLASSROOM_SELECT).not.toHaveProperty('password');
    });

    it('delegates GET /classrooms/:id to classroomsService.assertAccess', async () => {
      mockClassroomsService.assertAccess!.mockResolvedValue({
        id: '507f1f77bcf86cd799439011',
        name: 'Lop 10A1',
        code: 'ABC234',
        managerId: '507f1f77bcf86cd799439012',
      } as any);

      const req = {
        user: { id: '507f1f77bcf86cd799439013', role: Role.STUDENT },
      } as any;

      const result = await controller.findOne('507f1f77bcf86cd799439011', req);

      expect(mockClassroomsService.assertAccess).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        '507f1f77bcf86cd799439013',
        Role.STUDENT,
      );
      expect(result).not.toHaveProperty('password');
      expect(result.name).toBe('Lop 10A1');
    });

    it('delegates GET /classrooms/joined to classroomsService.findJoined', async () => {
      mockClassroomsService.findJoined!.mockResolvedValue([
        {
          id: '507f1f77bcf86cd799439011',
          name: 'Lop 10A1',
        },
      ] as any);

      const req = {
        user: { id: '507f1f77bcf86cd799439013', role: Role.STUDENT },
      } as any;

      const result = await controller.findJoined(req);

      expect(mockClassroomsService.findJoined).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439013',
      );
      expect(result[0]).not.toHaveProperty('password');
      expect(result[0].name).toBe('Lop 10A1');
    });

    it('delegates POST /classrooms/join to classroomsService.join', async () => {
      mockClassroomsService.join!.mockResolvedValue({
        id: '507f1f77bcf86cd799439011',
        name: 'Lop 10A1',
      } as any);

      const req = {
        user: { id: '507f1f77bcf86cd799439013', role: Role.STUDENT },
      } as any;

      const result = await controller.join(req, { code: 'ABC234', password: '123' });

      expect(mockClassroomsService.join).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439013',
        { code: 'ABC234', password: '123' },
      );
      expect(result).not.toHaveProperty('password');
      expect(result.name).toBe('Lop 10A1');
    });

    it('blocks non-member when accessing classroom detail', async () => {
      mockClassroomsService.assertAccess!.mockRejectedValue(
        new ForbiddenException('Bạn không có quyền truy cập lớp học này'),
      );

      const req = {
        user: { id: '507f1f77bcf86cd799439099', role: Role.STUDENT },
      } as any;

      await expect(controller.findOne('507f1f77bcf86cd799439011', req)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('delegates findExams to examsService.findByClassroom after access assertion', async () => {
      mockClassroomsService.assertAccess!.mockResolvedValue({
        id: '507f1f77bcf86cd799439011',
        managerId: '507f1f77bcf86cd799439012',
      } as any);
      mockExamsService.findByClassroom!.mockResolvedValue([
        { id: '507f1f77bcf86cd799439015', title: 'Math 1' },
      ] as any);

      const req = {
        user: { id: '507f1f77bcf86cd799439013', role: Role.STUDENT },
      } as any;

      const exams = await controller.findExams('507f1f77bcf86cd799439011', req);

      expect(mockClassroomsService.assertAccess).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        '507f1f77bcf86cd799439013',
        Role.STUDENT,
      );
      expect(mockExamsService.findByClassroom).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        Role.STUDENT,
        '507f1f77bcf86cd799439013',
      );
      expect(exams).toEqual([{ id: '507f1f77bcf86cd799439015', title: 'Math 1' }]);
    });

    it('delegates removeMember to classroomsService.removeMember', async () => {
      mockClassroomsService.removeMember!.mockResolvedValue({ count: 1 } as any);

      const req = {
        user: { id: '507f1f77bcf86cd799439012', role: Role.EXAM_MANAGER },
      } as any;

      const result = await controller.removeMember(
        '507f1f77bcf86cd799439011',
        '507f1f77bcf86cd799439013',
        req,
      );

      expect(mockClassroomsService.removeMember).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        '507f1f77bcf86cd799439013',
        '507f1f77bcf86cd799439012',
        Role.EXAM_MANAGER,
      );
      expect(result).toEqual({ count: 1 });
    });

    it('delegates deleteClassroom to classroomsService.deleteClassroom', async () => {
      mockClassroomsService.deleteClassroom!.mockResolvedValue({ id: '507f1f77bcf86cd799439011' } as any);

      const req = {
        user: { id: '507f1f77bcf86cd799439012', role: Role.EXAM_MANAGER },
      } as any;

      const result = await controller.deleteClassroom('507f1f77bcf86cd799439011', req);

      expect(mockClassroomsService.deleteClassroom).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        '507f1f77bcf86cd799439012',
        Role.EXAM_MANAGER,
      );
      expect(result).toEqual({ id: '507f1f77bcf86cd799439011' });
    });

    it('validates ObjectIds with ParseObjectIdPipe', () => {
      const pipe = new ParseObjectIdPipe();
      expect(pipe.transform('507f1f77bcf86cd799439011')).toBe('507f1f77bcf86cd799439011');
      expect(() => pipe.transform('invalid-id')).toThrow();
    });

    it('restricts STUDENT findMembers to APPROVED only while allowing manager to filter by status', async () => {
      mockClassroomsService.assertAccess!.mockResolvedValue({
        id: '507f1f77bcf86cd799439011',
        managerId: '507f1f77bcf86cd799439012',
      } as any);
      mockClassroomsService.findMembers!.mockResolvedValue([]);

      const studentReq = {
        user: { id: '507f1f77bcf86cd799439013', role: Role.STUDENT },
      } as any;
      await controller.findMembers('507f1f77bcf86cd799439011', studentReq, {
        status: ClassroomMemberStatus.PENDING,
      });

      expect(mockClassroomsService.findMembers).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        ClassroomMemberStatus.APPROVED,
      );

      const managerReq = {
        user: { id: '507f1f77bcf86cd799439012', role: Role.EXAM_MANAGER },
      } as any;
      await controller.findMembers('507f1f77bcf86cd799439011', managerReq, {
        status: ClassroomMemberStatus.PENDING,
      });

      expect(mockClassroomsService.findMembers).toHaveBeenLastCalledWith(
        '507f1f77bcf86cd799439011',
        ClassroomMemberStatus.PENDING,
      );
    });

    it('delegates approveMember, rejectMember, leaveClassroom, updateClassroom, and regenerateCode', async () => {
      const managerReq = {
        user: { id: '507f1f77bcf86cd799439012', role: Role.EXAM_MANAGER },
      } as any;
      const studentReq = {
        user: { id: '507f1f77bcf86cd799439013', role: Role.STUDENT },
      } as any;

      mockClassroomsService.approveMember!.mockResolvedValue({
        userId: '507f1f77bcf86cd799439013',
        status: ClassroomMemberStatus.APPROVED,
      } as any);
      mockClassroomsService.rejectMember!.mockResolvedValue({
        userId: '507f1f77bcf86cd799439013',
        status: ClassroomMemberStatus.REJECTED,
      } as any);
      mockClassroomsService.leaveClassroom!.mockResolvedValue({ count: 1 } as any);
      mockClassroomsService.updateClassroom!.mockResolvedValue({
        id: '507f1f77bcf86cd799439011',
        requireApproval: true,
      } as any);
      mockClassroomsService.regenerateCode!.mockResolvedValue({
        id: '507f1f77bcf86cd799439011',
        code: 'XYZ234',
      } as any);

      await controller.approveMember(
        '507f1f77bcf86cd799439011',
        '507f1f77bcf86cd799439013',
        managerReq,
      );
      expect(mockClassroomsService.approveMember).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        '507f1f77bcf86cd799439013',
        '507f1f77bcf86cd799439012',
        Role.EXAM_MANAGER,
      );

      await controller.rejectMember(
        '507f1f77bcf86cd799439011',
        '507f1f77bcf86cd799439013',
        managerReq,
      );
      expect(mockClassroomsService.rejectMember).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        '507f1f77bcf86cd799439013',
        '507f1f77bcf86cd799439012',
        Role.EXAM_MANAGER,
      );

      await controller.leaveClassroom('507f1f77bcf86cd799439011', studentReq);
      expect(mockClassroomsService.leaveClassroom).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        '507f1f77bcf86cd799439013',
      );

      await controller.updateClassroom(
        '507f1f77bcf86cd799439011',
        { requireApproval: true },
        managerReq,
      );
      expect(mockClassroomsService.updateClassroom).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        { requireApproval: true },
        '507f1f77bcf86cd799439012',
        Role.EXAM_MANAGER,
      );

      await controller.regenerateCode('507f1f77bcf86cd799439011', managerReq);
      expect(mockClassroomsService.regenerateCode).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        '507f1f77bcf86cd799439012',
        Role.EXAM_MANAGER,
      );
    });
  });
});
