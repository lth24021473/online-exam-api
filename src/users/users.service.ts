import {
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { AuthSessionService } from '../auth/auth-session.service';
import { PrismaService } from '../database/prisma.service';
import { PaginationQueryDto } from './dto/pagination-query.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';

export const PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  fullName: true,
  role: true,
  avatar: true,
  cover: true,
  workplace: true,
  currentResidence: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly authSession?: AuthSessionService,
  ) {}

  async create(data: {
    email: string;
    passwordHash: string;
    fullName: string;
  }) {
    return this.prisma.user.create({ data });
  }

  async findByEmail(email: string) {
    return this.prisma.user.findUnique({ where: { email } });
  }

  async findAllPublicUsers(query?: PaginationQueryDto) {
    const page = query?.page;
    const limit = query?.limit;
    const search = query?.search;

    const pageNum = Number.isInteger(page) && page! > 0 ? page! : 1;
    const limitNum =
      Number.isInteger(limit) && limit! > 0 ? Math.min(limit!, 100) : 20;
    const skip = (pageNum - 1) * limitNum;

    const where: Prisma.UserWhereInput = {};
    if (search && search.trim()) {
      const trimmed = search.trim();
      where.OR = [
        { email: { contains: trimmed, mode: 'insensitive' } },
        { fullName: { contains: trimmed, mode: 'insensitive' } },
      ];
    }

    const [total, data] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        skip,
        take: limitNum,
        orderBy: { createdAt: 'desc' },
        select: PUBLIC_USER_SELECT,
      }),
    ]);

    return {
      data,
      meta: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
      },
    };
  }

  async getPublicUserById(id: string) {
    return this.prisma.user.findUnique({
      where: { id },
      select: PUBLIC_USER_SELECT,
    });
  }

  async findPublicUserOrFail(id: string) {
    const user = await this.getPublicUserById(id);
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async updateRole(id: string, role: Role) {
    if (this.authSession) {
      await this.authSession.updateUserRoleAndBumpVersion(id, role);
    } else {
      await this.prisma.user.updateMany({
        where: {
          id,
          OR: [{ authVersion: { isSet: false } }, { authVersion: null }],
        },
        data: { authVersion: 0 },
      });
      await this.prisma.user.updateMany({
        where: { id, role: { not: role } },
        data: { role, authVersion: { increment: 1 } },
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id },
      select: PUBLIC_USER_SELECT,
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async updateProfile(id: string, dto: UpdateProfileDto) {
    await this.findPublicUserOrFail(id);
    const updateData: {
      fullName?: string;
      avatar?: string | null;
      cover?: string | null;
      workplace?: string | null;
      currentResidence?: string | null;
    } = {};

    if (dto.fullName !== undefined) updateData.fullName = dto.fullName;
    if (dto.avatar !== undefined) updateData.avatar = dto.avatar;
    if (dto.cover !== undefined) updateData.cover = dto.cover;
    if (dto.workplace !== undefined) updateData.workplace = dto.workplace;
    if (dto.currentResidence !== undefined) {
      updateData.currentResidence = dto.currentResidence;
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data: updateData,
      select: PUBLIC_USER_SELECT,
    });
    await this.authSession?.invalidateCachedUser(id);
    return updated;
  }
}
