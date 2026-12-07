import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ClassroomMemberStatus, Role } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../database/prisma.service';
import { CreateClassroomDto } from './dto/create-classroom.dto';
import { JoinClassroomDto } from './dto/join-classroom.dto';
import { UpdateClassroomDto } from './dto/update-classroom.dto';

export const CLASSROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const PUBLIC_CLASSROOM_MANAGER_SELECT = {
  id: true,
  fullName: true,
  email: true,
  avatar: true,
} as const;

const PUBLIC_MEMBER_USER_SELECT = {
  id: true,
  fullName: true,
  email: true,
  avatar: true,
  role: true,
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
  requireApproval: true,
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

  private async generateUniqueCode(maxAttempts = 5): Promise<string> {
    let code = '';
    let attempts = 0;

    while (attempts < maxAttempts) {
      code = this.generateCode();
      const existing = await this.prisma.classroom.findUnique({
        where: { code },
        select: { id: true },
      });
      if (!existing) {
        return code;
      }
      attempts++;
    }

    throw new ConflictException(
      'Không thể tạo mã lớp duy nhất, vui lòng thử lại',
    );
  }

  private assertCanManage(
    classroom: { managerId: string },
    managerId: string,
    role?: Role,
  ): void {
    if (role !== Role.ADMIN && classroom.managerId !== managerId) {
      throw new ForbiddenException('Bạn không có quyền quản lý lớp học này');
    }
  }

  private formatMember(member: {
    status?: ClassroomMemberStatus | null;
    joinedAt: Date;
    reviewedAt?: Date | null;
    user: {
      id: string;
      fullName: string;
      email: string;
      avatar: string | null;
      role: Role;
    };
  }) {
    return {
      id: member.user.id,
      userId: member.user.id,
      fullName: member.user.fullName,
      email: member.user.email,
      avatar: member.user.avatar,
      role: member.user.role,
      status: member.status ?? ClassroomMemberStatus.APPROVED,
      joinedAt: member.joinedAt,
      reviewedAt: member.reviewedAt ?? null,
    };
  }

  async isMember(classroomId: string, userId: string): Promise<boolean> {
    const member = await this.prisma.classroomMember.findUnique({
      where: {
        classroomId_userId: { classroomId, userId },
      },
      select: { id: true, status: true },
    });
    if (!member) {
      return false;
    }
    return (
      member.status !== ClassroomMemberStatus.PENDING &&
      member.status !== ClassroomMemberStatus.REJECTED
    );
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
    const code = await this.generateUniqueCode();
    const hashedPassword = await bcrypt.hash(dto.password.trim(), 10);

    return this.prisma.classroom.create({
      data: {
        name: dto.name.trim(),
        description: dto.description?.trim(),
        password: hashedPassword,
        requireApproval: dto.requireApproval ?? false,
        code,
        manager: { connect: { id: managerId } },
      },
      select: PUBLIC_CLASSROOM_BASE_SELECT,
    });
  }

  async updateClassroom(
    classroomId: string,
    dto: UpdateClassroomDto,
    managerId: string,
    role?: Role,
  ) {
    const classroom = await this.findById(classroomId);
    this.assertCanManage(classroom, managerId, role);

    const data: {
      name?: string;
      description?: string | null;
      password?: string;
      requireApproval?: boolean;
    } = {};

    if (dto.name !== undefined) {
      data.name = dto.name.trim();
    }
    if (dto.description !== undefined) {
      data.description =
        dto.description === null ? null : dto.description.trim();
    }
    if (dto.requireApproval !== undefined) {
      data.requireApproval = dto.requireApproval;
    }
    if (dto.password !== undefined) {
      data.password = await bcrypt.hash(dto.password.trim(), 10);
    }

    if (Object.keys(data).length === 0) {
      throw new BadRequestException('Không có thông tin nào cần cập nhật');
    }

    return this.prisma.classroom.update({
      where: { id: classroomId },
      data,
      select: PUBLIC_CLASSROOM_SELECT,
    });
  }

  async regenerateCode(classroomId: string, managerId: string, role?: Role) {
    const classroom = await this.findById(classroomId);
    this.assertCanManage(classroom, managerId, role);

    const code = await this.generateUniqueCode();

    return this.prisma.classroom.update({
      where: { id: classroomId },
      data: { code },
      select: PUBLIC_CLASSROOM_SELECT,
    });
  }

  async join(userId: string, dto: JoinClassroomDto) {
    const code = dto.code.trim().toUpperCase();
    const classroom = await this.prisma.classroom.findUnique({
      where: { code },
      select: {
        id: true,
        password: true,
        requireApproval: true,
        managerId: true,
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

    if (classroom.managerId === userId) {
      throw new ConflictException('Bạn là giáo viên quản lý của lớp học này');
    }

    const nextStatus = classroom.requireApproval
      ? ClassroomMemberStatus.PENDING
      : ClassroomMemberStatus.APPROVED;

    const existingMembership = await this.prisma.classroomMember.findUnique({
      where: {
        classroomId_userId: { classroomId: classroom.id, userId },
      },
      select: { id: true, status: true },
    });

    if (existingMembership) {
      if (existingMembership.status === ClassroomMemberStatus.PENDING) {
        throw new ConflictException(
          'Yêu cầu tham gia lớp học của bạn đang chờ giáo viên duyệt',
        );
      }

      if (existingMembership.status === ClassroomMemberStatus.REJECTED) {
        const rejoined = await this.prisma.classroomMember.update({
          where: { id: existingMembership.id },
          data: {
            status: nextStatus,
            joinedAt: new Date(),
            reviewedAt: null,
          },
          include: {
            classroom: {
              select: PUBLIC_CLASSROOM_SELECT,
            },
          },
        });

        return {
          ...rejoined.classroom,
          membershipStatus: nextStatus,
        };
      }

      throw new ConflictException('Bạn đã tham gia lớp học này rồi');
    }

    const membership = await this.prisma.classroomMember.create({
      data: {
        classroom: { connect: { id: classroom.id } },
        user: { connect: { id: userId } },
        status: nextStatus,
      },
      include: {
        classroom: {
          select: PUBLIC_CLASSROOM_SELECT,
        },
      },
    });

    return {
      ...membership.classroom,
      membershipStatus: nextStatus,
    };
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
      membershipStatus: membership.status ?? ClassroomMemberStatus.APPROVED,
      reviewedAt: membership.reviewedAt ?? null,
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

  async findMembers(classroomId: string, status?: ClassroomMemberStatus) {
    await this.findById(classroomId);
    const members = await this.prisma.classroomMember.findMany({
      where: status ? { classroomId, status } : { classroomId },
      orderBy: { joinedAt: 'asc' },
      include: {
        user: {
          select: PUBLIC_MEMBER_USER_SELECT,
        },
      },
    });

    return members.map((member) => this.formatMember(member));
  }

  async approveMember(
    classroomId: string,
    memberUserId: string,
    managerId: string,
    role?: Role,
  ) {
    const classroom = await this.findById(classroomId);
    this.assertCanManage(classroom, managerId, role);

    const existing = await this.prisma.classroomMember.findUnique({
      where: {
        classroomId_userId: { classroomId, userId: memberUserId },
      },
      select: { id: true, status: true },
    });

    if (!existing) {
      throw new NotFoundException(
        'Không tìm thấy yêu cầu tham gia của học sinh này',
      );
    }

    const updated = await this.prisma.classroomMember.update({
      where: { id: existing.id },
      data: {
        status: ClassroomMemberStatus.APPROVED,
        reviewedAt: new Date(),
      },
      include: {
        user: {
          select: PUBLIC_MEMBER_USER_SELECT,
        },
      },
    });

    return this.formatMember(updated);
  }

  async rejectMember(
    classroomId: string,
    memberUserId: string,
    managerId: string,
    role?: Role,
  ) {
    const classroom = await this.findById(classroomId);
    this.assertCanManage(classroom, managerId, role);

    const existing = await this.prisma.classroomMember.findUnique({
      where: {
        classroomId_userId: { classroomId, userId: memberUserId },
      },
      select: { id: true, status: true },
    });

    if (!existing) {
      throw new NotFoundException(
        'Không tìm thấy yêu cầu tham gia của học sinh này',
      );
    }

    if (existing.status === ClassroomMemberStatus.APPROVED) {
      throw new ConflictException(
        'Thành viên đã được duyệt, vui lòng sử dụng chức năng xóa thành viên',
      );
    }

    const updated = await this.prisma.classroomMember.update({
      where: { id: existing.id },
      data: {
        status: ClassroomMemberStatus.REJECTED,
        reviewedAt: new Date(),
      },
      include: {
        user: {
          select: PUBLIC_MEMBER_USER_SELECT,
        },
      },
    });

    return this.formatMember(updated);
  }

  async leaveClassroom(classroomId: string, userId: string) {
    await this.findById(classroomId);

    const existing = await this.prisma.classroomMember.findUnique({
      where: {
        classroomId_userId: { classroomId, userId },
      },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException('Bạn chưa tham gia lớp học này');
    }

    return this.prisma.classroomMember.deleteMany({
      where: {
        classroomId,
        userId,
      },
    });
  }

  async removeMember(
    classroomId: string,
    memberUserId: string,
    managerId: string,
    role?: Role,
  ) {
    const classroom = await this.findById(classroomId);
    this.assertCanManage(classroom, managerId, role);

    return this.prisma.classroomMember.deleteMany({
      where: {
        classroomId,
        userId: memberUserId,
      },
    });
  }

  async deleteClassroom(classroomId: string, managerId: string, role?: Role) {
    const classroom = await this.findById(classroomId);
    this.assertCanManage(classroom, managerId, role);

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
