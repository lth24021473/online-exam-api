import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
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
      delete: jest.Mock;
    };
    classroomMember: {
      findUnique: jest.Mock;
      findMany: jest.Mock;
      create: jest.Mock;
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
        delete: jest.fn(),
      },
      classroomMember: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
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
    it('isMember returns true when membership row exists and false otherwise', async () => {
      prisma.classroomMember.findUnique.mockResolvedValueOnce({ id: 'cm-1' });
      prisma.classroomMember.findUnique.mockResolvedValueOnce(null);

      await expect(service.isMember('class-1', 'user-1')).resolves.toBe(true);
      await expect(service.isMember('class-1', 'user-2')).resolves.toBe(false);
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
    };

    it('should generate code and create classroom with trimmed values and public select (no password)', async () => {
      jest.spyOn(service, 'generateCode').mockReturnValue('ABC234');
      prisma.classroom.findUnique.mockResolvedValue(null);
      prisma.classroom.create.mockResolvedValue({
        id: 'class-1',
        name: 'Lop Toan 10A1',
        description: 'On thi dai hoc',
        code: 'ABC234',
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
        manager: { connect: { id: managerId } },
      });
      expect(await bcrypt.compare('pass123', createCall.data.password)).toBe(
        true,
      );
      expect(createCall.select).not.toHaveProperty('password');
      expect(result.id).toBe('class-1');
      expect((result as Record<string, unknown>).password).toBeUndefined();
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
        select: { id: true, password: true },
      });
    });

    it('should throw BadRequestException if password is incorrect', async () => {
      const hashedPassword = await bcrypt.hash('correct_password', 10);
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        password: hashedPassword,
      });

      await expect(service.join(userId, dto)).rejects.toThrow(
        new BadRequestException('Mật khẩu lớp không chính xác'),
      );
    });

    it('should throw ConflictException if user is already a member', async () => {
      const hashedPassword = await bcrypt.hash('pass123', 10);
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        password: hashedPassword,
      });
      prisma.classroomMember.findUnique.mockResolvedValue({ id: 'member-1' });

      await expect(service.join(userId, dto)).rejects.toThrow(
        new ConflictException('Bạn đã tham gia lớp học này rồi'),
      );
      expect(prisma.classroomMember.findUnique).toHaveBeenCalledWith({
        where: {
          classroomId_userId: { classroomId: 'class-1', userId },
        },
        select: { id: true },
      });
    });

    it('should add member and return public joined classroom details on success', async () => {
      const hashedPassword = await bcrypt.hash('pass123', 10);
      const publicClassroom = {
        id: 'class-1',
        name: 'Lop Toan 10A1',
        code: 'ABC234',
        managerId: 'manager-1',
      };
      prisma.classroom.findUnique.mockResolvedValue({
        id: 'class-1',
        password: hashedPassword,
      });
      prisma.classroomMember.findUnique.mockResolvedValue(null);
      prisma.classroomMember.create.mockResolvedValue({
        id: 'member-new',
        classroomId: 'class-1',
        userId,
        classroom: publicClassroom,
      });

      const result = await service.join(userId, dto);

      expect(prisma.classroomMember.create).toHaveBeenCalledWith({
        data: {
          classroom: { connect: { id: 'class-1' } },
          user: { connect: { id: userId } },
        },
        include: {
          classroom: {
            select: PUBLIC_CLASSROOM_SELECT,
          },
        },
      });
      expect(result).toEqual(publicClassroom);
    });
  });

  describe('findManaged', () => {
    it('should return classrooms owned by manager without password', async () => {
      const managedList = [
        {
          id: 'class-1',
          name: 'Lop 10A',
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
    it('should return classrooms joined by student with manager info and counts', async () => {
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
        { joinedAt, classroom },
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
      expect(result).toEqual([{ ...classroom, joinedAt }]);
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

    it('should return flattened member list when classroom exists', async () => {
      const joinedAt = new Date();
      prisma.classroom.findUnique.mockResolvedValue({ id: 'class-1' });
      prisma.classroomMember.findMany.mockResolvedValue([
        {
          joinedAt,
          user: {
            id: 'u-1',
            fullName: 'Nguyen Van A',
            email: 'a@gmail.com',
            avatar: null,
            role: 'STUDENT',
          },
        },
      ]);

      const result = await service.findMembers('class-1');

      expect(prisma.classroomMember.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { classroomId: 'class-1' },
        }),
      );
      expect(result).toEqual([
        {
          id: 'u-1',
          userId: 'u-1',
          fullName: 'Nguyen Van A',
          email: 'a@gmail.com',
          avatar: null,
          role: 'STUDENT',
          joinedAt,
        },
      ]);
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
