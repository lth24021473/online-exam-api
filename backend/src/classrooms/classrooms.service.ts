import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../database/prisma.service';
import { CreateClassroomDto } from './dto/create-classroom.dto';
import { JoinClassroomDto } from './dto/join-classroom.dto';

export const CLASSROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const PUBLIC_CLASSROOM_MANAGER_SELECT = {
  id: true,
  fullName: true,
  email: true,
  avatar: true,
} as const;

const PUBLIC_CLASSROOM_COUNTS_SELECT = {
  select: {
    members: true,
    exams: true,
  },
} as const;

const PUBLIC_CLASSROOM_BASE_SELECT = {
  id: true,
  name: true,
  description: true,
  code: true,
  managerId: true,
  createdAt: true,
  updatedAt: true,
  _count: PUBLIC_CLASSROOM_COUNTS_SELECT,
} as const;

export const PUBLIC_CLASSROOM_SELECT = {
  ...PUBLIC_CLASSROOM_BASE_SELECT,
  manager: { select: PUBLIC_CLASSROOM_MANAGER_SELECT },
} as const;

@Injectable()
export class ClassroomsService {
  constructor(private readonly prisma: PrismaService) {}

  generateCode(length = 6): string {
    let result = '';
    const charCount = CLASSROOM_CODE_CHARS.length;
    for (let i = 0; i < length; i++) {
      const randomIndex = Math.floor(Math.random() * charCount);
      result += CLASSROOM_CODE_CHARS[randomIndex];
    }
    return result;
  }

  async isMember(classroomId: string, userId: string): Promise<boolean> {
    const member = await this.prisma.classroomMember.findUnique({
      where: {
        classroomId_userId: { classroomId, userId },
      },
      select: { id: true },
    });
    return !!member;
  }

  async findOwner(
    classroomId: string,
  ): Promise<{ id: string; managerId: string } | null> {
    return this.prisma.classroom.findUnique({
      where: { id: classroomId },
      select: { id: true, managerId: true },
    });
  }

  async create(managerId: string, dto: CreateClassroomDto) {
    let code = '';
    let attempts = 0;
    const maxAttempts = 5;

    while (attempts < maxAttempts) {
      code = this.generateCode();
      const existing = await this.prisma.classroom.findUnique({
        where: { code },
        select: { id: true },
      });
      if (!existing) {
        break;
      }
      attempts++;
    }

    if (attempts >= maxAttempts) {
      throw new ConflictException(
        'Không thể tạo mã lớp duy nhất, vui lòng thử lại',
      );
    }

    const hashedPassword = await bcrypt.hash(dto.password.trim(), 10);

    return this.prisma.classroom.create({
      data: {
        name: dto.name.trim(),
        description: dto.description?.trim(),
        password: hashedPassword,
        code,
        manager: { connect: { id: managerId } },
      },
      select: PUBLIC_CLASSROOM_BASE_SELECT,
    });
  }

  async join(userId: string, dto: JoinClassroomDto) {
    const code = dto.code.trim().toUpperCase();
    const classroom = await this.prisma.classroom.findUnique({
      where: { code },
      select: {
        id: true,
        password: true,
      },
    });

    if (!classroom) {
      throw new NotFoundException('Mã lớp không tồn tại');
    }

    const isPasswordValid =
      classroom.password &&
      (await bcrypt.compare(dto.password.trim(), classroom.password));

    if (!isPasswordValid) {
      throw new BadRequestException('Mật khẩu lớp không chính xác');
    }

    const existingMembership = await this.prisma.classroomMember.findUnique({
      where: {
        classroomId_userId: { classroomId: classroom.id, userId },
      },
      select: { id: true },
    });

    if (existingMembership) {
      throw new ConflictException('Bạn đã tham gia lớp học này rồi');
    }

    const membership = await this.prisma.classroomMember.create({
      data: {
        classroom: { connect: { id: classroom.id } },
        user: { connect: { id: userId } },
      },
      include: {
        classroom: {
          select: PUBLIC_CLASSROOM_SELECT,
        },
      },
    });

    return membership.classroom;
  }

  async findManaged(managerId: string) {
    return this.prisma.classroom.findMany({
      where: { managerId },
      orderBy: { createdAt: 'desc' },
      select: PUBLIC_CLASSROOM_BASE_SELECT,
    });
  }

  async findJoined(userId: string) {
    const memberships = await this.prisma.classroomMember.findMany({
      where: { userId },
      orderBy: { joinedAt: 'desc' },
      include: {
        classroom: {
          select: PUBLIC_CLASSROOM_SELECT,
        },
      },
    });

    return memberships.map((membership) => ({
      ...membership.classroom,
      joinedAt: membership.joinedAt,
    }));
  }

  async findById(classroomId: string) {
    const classroom = await this.prisma.classroom.findUnique({
      where: { id: classroomId },
      select: PUBLIC_CLASSROOM_SELECT,
    });
    if (!classroom) {
      throw new NotFoundException('Lớp học không tồn tại');
    }
    return classroom;
  }

  async assertAccess(classroomId: string, userId: string, role: Role) {
    const classroom = await this.findById(classroomId);

    if (role === Role.ADMIN || classroom.managerId === userId) {
      return classroom;
    }

    const member = await this.isMember(classroomId, userId);
    if (!member) {
      throw new ForbiddenException('Bạn không có quyền truy cập lớp học này');
    }

    return classroom;
  }

  async findMembers(classroomId: string) {
    await this.findById(classroomId);
    const members = await this.prisma.classroomMember.findMany({
      where: { classroomId },
      orderBy: { joinedAt: 'asc' },
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            email: true,
            avatar: true,
            role: true,
          },
        },
      },
    });

    return members.map((member) => ({
      id: member.user.id,
      userId: member.user.id,
      fullName: member.user.fullName,
      email: member.user.email,
      avatar: member.user.avatar,
      role: member.user.role,
      joinedAt: member.joinedAt,
    }));
  }

  async removeMember(
    classroomId: string,
    memberUserId: string,
    managerId: string,
    role?: Role,
  ) {
    const classroom = await this.findById(classroomId);

    if (role !== Role.ADMIN && classroom.managerId !== managerId) {
      throw new ForbiddenException('Bạn không có quyền quản lý lớp học này');
    }

    return this.prisma.classroomMember.deleteMany({
      where: {
        classroomId,
        userId: memberUserId,
      },
    });
  }

  async deleteClassroom(classroomId: string, managerId: string, role?: Role) {
    const classroom = await this.findById(classroomId);

    if (role !== Role.ADMIN && classroom.managerId !== managerId) {
      throw new ForbiddenException('Bạn không có quyền quản lý lớp học này');
    }

    const examCount =
      classroom._count?.exams ??
      (await this.prisma.exam.count({ where: { classroomId } }));

    if (examCount > 0) {
      throw new ConflictException(
        'Không thể xóa lớp học đã có đề thi hoặc bài làm',
      );
    }

    await this.prisma.classroomMember.deleteMany({
      where: { classroomId },
    });
    return this.prisma.classroom.delete({
      where: { id: classroomId },
      select: PUBLIC_CLASSROOM_BASE_SELECT,
    });
  }
}
