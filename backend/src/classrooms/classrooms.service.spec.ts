import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ClassroomMemberStatus, Role } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../database/prisma.service';
import {
  CLASSROOM_CODE_CHARS,
  ClassroomsService,
  PUBLIC_CLASSROOM_SELECT,
} from './classrooms.service';
import { CreateClassroomDto } from './dto/create-classroom.dto';
import { JoinClassroomDto } from './dto/join-classroom.dto';

describe('ClassroomsService', () => {
  let service: ClassroomsService;
  let prisma: {
    classroom: {
      findUnique: jest.Mock;
      findMany: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      delete: jest.Mock;
    };
    classroomMember: {
      findUnique: jest.Mock;
      findMany: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      deleteMany: jest.Mock;
    };
    exam: {
      count: jest.Mock;
    };
  };

  beforeEach(async () => {
    prisma = {
      classroom: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      classroomMember: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        deleteMany: jest.fn(),
      },
      exam: {
        count: jest.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ClassroomsService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
      ],
    }).compile();

    service = module.get<ClassroomsService>(ClassroomsService);
  });

  describe('generateCode', () => {
    it('should generate a 6-character code using allowed characters', () => {
      for (let i = 0; i < 20; i++) {
        const code = service.generateCode();
        expect(code).toHaveLength(6);
        for (const char of code) {
          expect(CLASSROOM_CODE_CHARS).toContain(char);
          expect(['0', 'O', '1', 'I']).not.toContain(char);
        }
      }
    });
  });

  describe('isMember & findOwner', () => {
    it('isMember returns true only for APPROVED (or legacy) membership and false for missing/PENDING/REJECTED', async () => {
      prisma.classroomMember.findUnique
        .mockResolvedValueOnce({
          id: 'cm-1',
          status: ClassroomMemberStatus.APPROVED,
        })
        .mockResolvedValueOnce({ id: 'cm-legacy' })
        .mockResolvedValueOnce({
          id: 'cm-2',
          status: ClassroomMemberStatus.PENDING,
        })
        .mockResolvedValueOnce({
          id: 'cm-3',
          status: ClassroomMemberStatus.REJECTED,
        })
        .mockResolvedValueOnce(null);

      await expect(service.isMember('class-1', 'user-1')).resolves.toBe(true);
      await expect(service.isMember('class-1', 'user-legacy')).resolves.toBe(
        true,
      );
      await expect(service.isMember('class-1', 'user-pending')).resolves.toBe(
        false,
      );
      await expect(service.isMember('class-1', 'user-rejected')).resolves.toBe(
        false,
      );
      await expect(service.isMember('class-1', 'user-none')).resolves.toBe(
        false,
      );
    });

    it('findOwner selects only id and managerId without password', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'mgr-1',
      });

      const owner = await service.findOwner('class-1');

      expect(prisma.classroom.findUnique).toHaveBeenCalledWith({
        where: { id: 'class-1' },
        select: { id: true, managerId: true },
      });
      expect(owner).toEqual({ id: 'class-1', managerId: 'mgr-1' });
    });
  });

  describe('create', () => {
    const managerId = 'manager-123';
    const dto: CreateClassroomDto = {
      name: '  Lop Toan 10A1  ',
      description: '  On thi dai hoc  ',
      password: '  pass123  ',
      requireApproval: true,
    };

    it('should generate code and create classroom with trimmed values, requireApproval, and public select (no password)', async () => {
      jest.spyOn(service, 'generateCode').mockReturnValue('ABC234');
      prisma.classroom.findUnique.mockResolvedValue(null);
      prisma.classroom.create.mockResolvedValue({
        id: 'class-1',
        name: 'Lop Toan 10A1',
        description: 'On thi dai hoc',
        code: 'ABC234',
        requireApproval: true,
        managerId,
        createdAt: new Date(),
        updatedAt: new Date(),
        _count: { members: 0, exams: 0 },
      });

      const result = await service.create(managerId, dto);

      expect(prisma.classroom.findUnique).toHaveBeenCalledWith({
        where: { code: 'ABC234' },
        select: { id: true },
      });
      const createCall = prisma.classroom.create.mock.calls[0][0];
      expect(createCall.data).toMatchObject({
        name: 'Lop Toan 10A1',
        description: 'On thi dai hoc',
        code: 'ABC234',
        requireApproval: true,
        manager: { connect: { id: managerId } },
      });
      expect(await bcrypt.compare('pass123', createCall.data.password)).toBe(
        true,
      );
      expect(createCall.select).not.toHaveProperty('password');
      expect(result.id).toBe('class-1');
      expect((result as Record<string, unknown>).password).toBeUndefined();
    });

    it('should default requireApproval to false when omitted', async () => {
      jest.spyOn(service, 'generateCode').mockReturnValue('XYZ789');
      prisma.classroom.findUnique.mockResolvedValue(null);
      prisma.classroom.create.mockResolvedValue({
        id: 'class-default',
        requireApproval: false,
      });

      await service.create(managerId, {
        name: 'Lop Ly',
        password: 'secret',
      });

      expect(prisma.classroom.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ requireApproval: false }),
        }),
      );
    });

    it('should retry code generation when collision occurs and succeed', async () => {
      jest
        .spyOn(service, 'generateCode')
        .mockReturnValueOnce('CODE01')
        .mockReturnValueOnce('CODE02');

      prisma.classroom.findUnique
        .mockResolvedValueOnce({ id: 'existing-class' })
        .mockResolvedValueOnce(null);

      prisma.classroom.create.mockResolvedValue({
        id: 'class-2',
        code: 'CODE02',
      });

      const result = await service.create(managerId, {
        name: 'Lop Ly',
        password: 'secret',
      });

      expect(prisma.classroom.findUnique).toHaveBeenCalledTimes(2);
      expect(prisma.classroom.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ code: 'CODE02' }),
        }),
      );
      expect(result.id).toBe('class-2');
    });

    it('should throw ConflictException if code generation collides 5 times', async () => {
      jest.spyOn(service, 'generateCode').mockReturnValue('COLLIDE');
      prisma.classroom.findUnique.mockResolvedValue({ id: 'existing' });

      await expect(
        service.create(managerId, {
          name: 'Lop Hoa',
          password: 'pass',
        }),
      ).rejects.toThrow(ConflictException);

      expect(prisma.classroom.findUnique).toHaveBeenCalledTimes(5);
      expect(prisma.classroom.create).not.toHaveBeenCalled();
    });
  });

  describe('updateClassroom & regenerateCode', () => {
    it('updates classroom fields including hashed password and requireApproval', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'mgr-1',
      });
      prisma.classroom.update.mockResolvedValue({
        id: 'class-1',
        name: 'Lop 10A2',
        requireApproval: true,
      });

      const result = await service.updateClassroom(
        'class-1',
        {
          name: '  Lop 10A2  ',
          description: '  Mo ta moi  ',
          password: '  newpass  ',
          requireApproval: true,
        },
        'mgr-1',
        Role.EXAM_MANAGER,
      );

      const updateCall = prisma.classroom.update.mock.calls[0][0];
      expect(updateCall.where).toEqual({ id: 'class-1' });
      expect(updateCall.data).toMatchObject({
        name: 'Lop 10A2',
        description: 'Mo ta moi',
        requireApproval: true,
      });
      expect(await bcrypt.compare('newpass', updateCall.data.password)).toBe(
        true,
      );
      expect(updateCall.select).toEqual(PUBLIC_CLASSROOM_SELECT);
      expect(result.requireApproval).toBe(true);
    });

    it('throws BadRequestException when update payload is empty', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'mgr-1',
      });

      await expect(
        service.updateClassroom('class-1', {}, 'mgr-1', Role.EXAM_MANAGER),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.classroom.update).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException when non-owner tries to update classroom', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'owner-1',
      });

      await expect(
        service.updateClassroom(
          'class-1',
          { name: 'Hack' },
          'other-mgr',
          Role.EXAM_MANAGER,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('regenerates unique 6-char code for manager or ADMIN', async () => {
      prisma.classroom.findUnique
        .mockResolvedValueOnce({ id: 'class-1', managerId: 'mgr-1' })
        .mockResolvedValueOnce(null);
      jest.spyOn(service, 'generateCode').mockReturnValue('NEW678');
      prisma.classroom.update.mockResolvedValue({
        id: 'class-1',
        code: 'NEW678',
      });

      const result = await service.regenerateCode(
        'class-1',
        'admin-1',
        Role.ADMIN,
      );

      expect(prisma.classroom.update).toHaveBeenCalledWith({
        where: { id: 'class-1' },
        data: { code: 'NEW678' },
        select: PUBLIC_CLASSROOM_SELECT,
      });
      expect(result.code).toBe('NEW678');
    });
  });

  describe('join', () => {
    const userId = 'student-123';
    const dto: JoinClassroomDto = {
      code: '  abc234  ',
      password: '  pass123  ',
    };

    it('should throw NotFoundException if classroom code does not exist', async () => {
      prisma.classroom.findUnique.mockResolvedValue(null);

      await expect(service.join(userId, dto)).rejects.toThrow(
        new NotFoundException('Mã lớp không tồn tại'),
      );
      expect(prisma.classroom.findUnique).toHaveBeenCalledWith({
        where: { code: 'ABC234' },
        select: {
          id: true,
          password: true,
          requireApproval: true,
          managerId: true,
        },
      });
    });

    it('should throw BadRequestException if password is incorrect', async () => {
      const hashedPassword = await bcrypt.hash('correct_password', 10);
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        password: hashedPassword,
        requireApproval: false,
        managerId: 'mgr-1',
      });

      await expect(service.join(userId, dto)).rejects.toThrow(
        new BadRequestException('Mật khẩu lớp không chính xác'),
      );
    });

    it('should throw ConflictException if classroom manager tries to join own classroom', async () => {
      const hashedPassword = await bcrypt.hash('pass123', 10);
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        password: hashedPassword,
        requireApproval: false,
        managerId: userId,
      });

      await expect(service.join(userId, dto)).rejects.toThrow(
        new ConflictException('Bạn là giáo viên quản lý của lớp học này'),
      );
    });

    it('should throw ConflictException if user is already an approved member', async () => {
      const hashedPassword = await bcrypt.hash('pass123', 10);
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        password: hashedPassword,
        requireApproval: false,
        managerId: 'mgr-1',
      });
      prisma.classroomMember.findUnique.mockResolvedValue({
        id: 'member-1',
        status: ClassroomMemberStatus.APPROVED,
      });

      await expect(service.join(userId, dto)).rejects.toThrow(
        new ConflictException('Bạn đã tham gia lớp học này rồi'),
      );
    });

    it('should throw ConflictException if user already has a pending join request', async () => {
      const hashedPassword = await bcrypt.hash('pass123', 10);
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        password: hashedPassword,
        requireApproval: true,
        managerId: 'mgr-1',
      });
      prisma.classroomMember.findUnique.mockResolvedValue({
        id: 'member-1',
        status: ClassroomMemberStatus.PENDING,
      });

      await expect(service.join(userId, dto)).rejects.toThrow(
        new ConflictException(
          'Yêu cầu tham gia lớp học của bạn đang chờ giáo viên duyệt',
        ),
      );
    });

    it('should allow a previously rejected user to re-request joining', async () => {
      const hashedPassword = await bcrypt.hash('pass123', 10);
      const publicClassroom = {
        id: 'class-1',
        name: 'Lop Toan 10A1',
        code: 'ABC234',
        requireApproval: true,
        managerId: 'mgr-1',
      };
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        password: hashedPassword,
        requireApproval: true,
        managerId: 'mgr-1',
      });
      prisma.classroomMember.findUnique.mockResolvedValue({
        id: 'member-rejected',
        status: ClassroomMemberStatus.REJECTED,
      });
      prisma.classroomMember.update.mockResolvedValue({
        id: 'member-rejected',
        status: ClassroomMemberStatus.PENDING,
        classroom: publicClassroom,
      });

      const result = await service.join(userId, dto);

      expect(prisma.classroomMember.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'member-rejected' },
          data: expect.objectContaining({
            status: ClassroomMemberStatus.PENDING,
            reviewedAt: null,
          }),
        }),
      );
      expect(result).toEqual({
        ...publicClassroom,
        membershipStatus: ClassroomMemberStatus.PENDING,
      });
    });

    it('should create APPROVED member when requireApproval is false', async () => {
      const hashedPassword = await bcrypt.hash('pass123', 10);
      const publicClassroom = {
        id: 'class-1',
        name: 'Lop Toan 10A1',
        code: 'ABC234',
        requireApproval: false,
        managerId: 'manager-1',
      };
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        password: hashedPassword,
        requireApproval: false,
        managerId: 'manager-1',
      });
      prisma.classroomMember.findUnique.mockResolvedValue(null);
      prisma.classroomMember.create.mockResolvedValue({
        id: 'member-new',
        classroomId: 'class-1',
        userId,
        status: ClassroomMemberStatus.APPROVED,
        classroom: publicClassroom,
      });

      const result = await service.join(userId, dto);

      expect(prisma.classroomMember.create).toHaveBeenCalledWith({
        data: {
          classroom: { connect: { id: 'class-1' } },
          user: { connect: { id: userId } },
          status: ClassroomMemberStatus.APPROVED,
        },
        include: {
          classroom: {
            select: PUBLIC_CLASSROOM_SELECT,
          },
        },
      });
      expect(result).toEqual({
        ...publicClassroom,
        membershipStatus: ClassroomMemberStatus.APPROVED,
      });
    });

    it('should create PENDING member when requireApproval is true', async () => {
      const hashedPassword = await bcrypt.hash('pass123', 10);
      const publicClassroom = {
        id: 'class-1',
        name: 'Lop Chuyen Toan',
        code: 'ABC234',
        requireApproval: true,
        managerId: 'manager-1',
      };
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        password: hashedPassword,
        requireApproval: true,
        managerId: 'manager-1',
      });
      prisma.classroomMember.findUnique.mockResolvedValue(null);
      prisma.classroomMember.create.mockResolvedValue({
        id: 'member-pending',
        classroomId: 'class-1',
        userId,
        status: ClassroomMemberStatus.PENDING,
        classroom: publicClassroom,
      });

      const result = await service.join(userId, dto);

      expect(prisma.classroomMember.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: ClassroomMemberStatus.PENDING,
          }),
        }),
      );
      expect(result).toEqual({
        ...publicClassroom,
        membershipStatus: ClassroomMemberStatus.PENDING,
      });
    });
  });

  describe('findManaged', () => {
    it('should return classrooms owned by manager without password', async () => {
      const managedList = [
        {
          id: 'class-1',
          name: 'Lop 10A',
          requireApproval: false,
          _count: { members: 25, exams: 3 },
        },
      ];
      prisma.classroom.findMany.mockResolvedValue(managedList);

      const result = await service.findManaged('manager-1');

      const queryCall = prisma.classroom.findMany.mock.calls[0][0];
      expect(queryCall.where).toEqual({ managerId: 'manager-1' });
      expect(queryCall.select).not.toHaveProperty('password');
      expect(result).toEqual(managedList);
    });
  });

  describe('findJoined', () => {
    it('should return classrooms joined by student with membershipStatus and counts', async () => {
      const joinedAt = new Date();
      const classroom = {
        id: 'class-1',
        name: 'Lop 10A',
        manager: {
          id: 'm-1',
          fullName: 'Thay Nam',
          email: 'nam@gmail.com',
          avatar: null,
        },
        _count: { members: 25, exams: 2 },
      };
      prisma.classroomMember.findMany.mockResolvedValue([
        {
          joinedAt,
          status: ClassroomMemberStatus.PENDING,
          reviewedAt: null,
          classroom,
        },
      ]);

      const result = await service.findJoined('student-1');

      expect(prisma.classroomMember.findMany).toHaveBeenCalledWith({
        where: { userId: 'student-1' },
        orderBy: { joinedAt: 'desc' },
        include: {
          classroom: {
            select: PUBLIC_CLASSROOM_SELECT,
          },
        },
      });
      expect(result).toEqual([
        {
          ...classroom,
          joinedAt,
          membershipStatus: ClassroomMemberStatus.PENDING,
          reviewedAt: null,
        },
      ]);
    });
  });

  describe('findById', () => {
    it('should return classroom if found using PUBLIC_CLASSROOM_SELECT', async () => {
      const classroom = {
        id: 'class-1',
        name: 'Lop 10A',
        _count: { members: 10, exams: 1 },
      };
      prisma.classroom.findUnique.mockResolvedValue(classroom);

      const result = await service.findById('class-1');

      expect(prisma.classroom.findUnique).toHaveBeenCalledWith({
        where: { id: 'class-1' },
        select: PUBLIC_CLASSROOM_SELECT,
      });
      expect(PUBLIC_CLASSROOM_SELECT).not.toHaveProperty('password');
      expect(result).toEqual(classroom);
    });

    it('should throw NotFoundException if classroom not found', async () => {
      prisma.classroom.findUnique.mockResolvedValue(null);

      await expect(service.findById('non-existent')).rejects.toThrow(
        new NotFoundException('Lớp học không tồn tại'),
      );
    });
  });

  describe('findMembers', () => {
    it('should throw NotFoundException if classroom does not exist', async () => {
      prisma.classroom.findUnique.mockResolvedValue(null);

      await expect(service.findMembers('class-404')).rejects.toThrow(
        new NotFoundException('Lớp học không tồn tại'),
      );
      expect(prisma.classroomMember.findMany).not.toHaveBeenCalled();
    });

    it('should return flattened member list with status and support status filter', async () => {
      const joinedAt = new Date();
      prisma.classroom.findUnique.mockResolvedValue({ id: 'class-1' });
      prisma.classroomMember.findMany.mockResolvedValue([
        {
          joinedAt,
          status: ClassroomMemberStatus.PENDING,
          reviewedAt: null,
          user: {
            id: 'u-1',
            fullName: 'Nguyen Van A',
            email: 'a@gmail.com',
            avatar: null,
            role: Role.STUDENT,
          },
        },
      ]);

      const result = await service.findMembers(
        'class-1',
        ClassroomMemberStatus.PENDING,
      );

      expect(prisma.classroomMember.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            classroomId: 'class-1',
            status: ClassroomMemberStatus.PENDING,
          },
        }),
      );
      expect(result).toEqual([
        {
          id: 'u-1',
          userId: 'u-1',
          fullName: 'Nguyen Van A',
          email: 'a@gmail.com',
          avatar: null,
          role: Role.STUDENT,
          status: ClassroomMemberStatus.PENDING,
          joinedAt,
          reviewedAt: null,
        },
      ]);
    });
  });

  describe('approveMember & rejectMember', () => {
    it('approves a pending member and sets reviewedAt', async () => {
      const joinedAt = new Date();
      const reviewedAt = new Date();
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'mgr-1',
      });
      prisma.classroomMember.findUnique.mockResolvedValue({
        id: 'cm-1',
        status: ClassroomMemberStatus.PENDING,
      });
      prisma.classroomMember.update.mockResolvedValue({
        id: 'cm-1',
        status: ClassroomMemberStatus.APPROVED,
        joinedAt,
        reviewedAt,
        user: {
          id: 'u-1',
          fullName: 'Student A',
          email: 'a@test.com',
          avatar: null,
          role: Role.STUDENT,
        },
      });

      const result = await service.approveMember(
        'class-1',
        'u-1',
        'mgr-1',
        Role.EXAM_MANAGER,
      );

      expect(prisma.classroomMember.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'cm-1' },
          data: expect.objectContaining({
            status: ClassroomMemberStatus.APPROVED,
            reviewedAt: expect.any(Date),
          }),
        }),
      );
      expect(result.status).toBe(ClassroomMemberStatus.APPROVED);
      expect(result.userId).toBe('u-1');
    });

    it('throws NotFoundException when approving non-existent join request', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'mgr-1',
      });
      prisma.classroomMember.findUnique.mockResolvedValue(null);

      await expect(
        service.approveMember('class-1', 'u-404', 'mgr-1', Role.EXAM_MANAGER),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws ForbiddenException when non-owner tries to approve member', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'owner-1',
      });

      await expect(
        service.approveMember('class-1', 'u-1', 'other-mgr', Role.EXAM_MANAGER),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects a pending member and sets reviewedAt', async () => {
      const joinedAt = new Date();
      const reviewedAt = new Date();
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'mgr-1',
      });
      prisma.classroomMember.findUnique.mockResolvedValue({
        id: 'cm-1',
        status: ClassroomMemberStatus.PENDING,
      });
      prisma.classroomMember.update.mockResolvedValue({
        id: 'cm-1',
        status: ClassroomMemberStatus.REJECTED,
        joinedAt,
        reviewedAt,
        user: {
          id: 'u-1',
          fullName: 'Student A',
          email: 'a@test.com',
          avatar: null,
          role: Role.STUDENT,
        },
      });

      const result = await service.rejectMember(
        'class-1',
        'u-1',
        'mgr-1',
        Role.EXAM_MANAGER,
      );

      expect(result.status).toBe(ClassroomMemberStatus.REJECTED);
    });

    it('throws ConflictException when trying to reject an already approved member', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'mgr-1',
      });
      prisma.classroomMember.findUnique.mockResolvedValue({
        id: 'cm-1',
        status: ClassroomMemberStatus.APPROVED,
      });

      await expect(
        service.rejectMember('class-1', 'u-1', 'mgr-1', Role.EXAM_MANAGER),
      ).rejects.toThrow(ConflictException);
      expect(prisma.classroomMember.update).not.toHaveBeenCalled();
    });
  });

  describe('leaveClassroom', () => {
    it('deletes caller membership when member exists', async () => {
      prisma.classroom.findUnique.mockResolvedValue({ id: 'class-1' });
      prisma.classroomMember.findUnique.mockResolvedValue({ id: 'cm-1' });
      prisma.classroomMember.deleteMany.mockResolvedValue({ count: 1 });

      const result = await service.leaveClassroom('class-1', 'student-1');

      expect(prisma.classroomMember.deleteMany).toHaveBeenCalledWith({
        where: { classroomId: 'class-1', userId: 'student-1' },
      });
      expect(result).toEqual({ count: 1 });
    });

    it('throws NotFoundException when caller is not a member', async () => {
      prisma.classroom.findUnique.mockResolvedValue({ id: 'class-1' });
      prisma.classroomMember.findUnique.mockResolvedValue(null);

      await expect(
        service.leaveClassroom('class-1', 'student-1'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('removeMember', () => {
    it('should throw NotFoundException if classroom not found', async () => {
      prisma.classroom.findUnique.mockResolvedValue(null);

      await expect(
        service.removeMember('class-404', 'u-1', 'manager-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException if user is not manager of the classroom', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'owner-mgr',
      });

      await expect(
        service.removeMember('class-1', 'u-1', 'other-mgr'),
      ).rejects.toThrow(
        new ForbiddenException('Bạn không có quyền quản lý lớp học này'),
      );
      expect(prisma.classroomMember.deleteMany).not.toHaveBeenCalled();
    });

    it('should remove member when caller is the manager', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'owner-mgr',
      });
      prisma.classroomMember.deleteMany.mockResolvedValue({ count: 1 });

      const result = await service.removeMember(
        'class-1',
        'student-1',
        'owner-mgr',
      );

      expect(prisma.classroomMember.deleteMany).toHaveBeenCalledWith({
        where: {
          classroomId: 'class-1',
          userId: 'student-1',
        },
      });
      expect(result).toEqual({ count: 1 });
    });
  });

  describe('deleteClassroom', () => {
    it('should throw NotFoundException if classroom not found', async () => {
      prisma.classroom.findUnique.mockResolvedValue(null);

      await expect(
        service.deleteClassroom('class-404', 'manager-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException if caller is not the owner manager', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'owner-mgr',
        _count: { exams: 0 },
      });

      await expect(
        service.deleteClassroom('class-1', 'other-mgr'),
      ).rejects.toThrow(
        new ForbiddenException('Bạn không có quyền quản lý lớp học này'),
      );
      expect(prisma.classroom.delete).not.toHaveBeenCalled();
    });

    it('should throw ConflictException if classroom has exams (_count.exams > 0)', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'owner-mgr',
        _count: { exams: 2 },
      });

      await expect(
        service.deleteClassroom('class-1', 'owner-mgr'),
      ).rejects.toThrow(
        new ConflictException(
          'Không thể xóa lớp học đã có đề thi hoặc bài làm',
        ),
      );
      expect(prisma.classroom.delete).not.toHaveBeenCalled();
    });

    it('should throw ConflictException if exam count returns > 0 when _count not present', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'owner-mgr',
      });
      prisma.exam.count.mockResolvedValue(1);

      await expect(
        service.deleteClassroom('class-1', 'owner-mgr'),
      ).rejects.toThrow(
        new ConflictException(
          'Không thể xóa lớp học đã có đề thi hoặc bài làm',
        ),
      );
      expect(prisma.classroom.delete).not.toHaveBeenCalled();
    });

    it('should delete memberships and classroom when 0 exams and caller is manager', async () => {
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        managerId: 'owner-mgr',
        _count: { exams: 0 },
      });
      prisma.classroomMember.deleteMany.mockResolvedValue({ count: 2 });
      prisma.classroom.delete.mockResolvedValue({ id: 'class-1' });

      const result = await service.deleteClassroom('class-1', 'owner-mgr');

      expect(prisma.classroomMember.deleteMany).toHaveBeenCalledWith({
        where: { classroomId: 'class-1' },
      });
      expect(prisma.classroom.delete).toHaveBeenCalledWith({
        where: { id: 'class-1' },
        select: expect.any(Object),
      });
      expect(result).toEqual({ id: 'class-1' });
    });
  });
});
