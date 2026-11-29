import {
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { UsersRepository } from './users.repository';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { PaginationQueryDto } from './dto/pagination-query.dto';
import { UserAuthCacheService } from '../auth/user-auth-cache.service';

@Injectable()
export class UsersService {
  constructor(
    private readonly usersRepository: UsersRepository,
    @Optional()
    private readonly authCache?: UserAuthCacheService,
  ) {}

  async create(data: {
    email: string;
    passwordHash: string;
    fullName: string;
  }) {
    return this.usersRepository.create(data);
  }

  async findByEmail(email: string) {
    return this.usersRepository.findByEmail(email);
  }

  async findAllPublicUsers(query?: PaginationQueryDto) {
    return this.usersRepository.findAll(
      query?.page,
      query?.limit,
      query?.search,
    );
  }

  async findPublicUserOrFail(id: string) {
    const user = await this.getPublicUserById(id);
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async updateRole(id: string, role: Role) {
    const updated = await this.usersRepository.updateRole(id, role);
    // Role changes bump authVersion; drop the cached snapshot immediately so
    // the next request sees the new permissions instead of stale data.
    await this.authCache?.invalidate(id);
    return updated;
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

    const updated = await this.usersRepository.updateProfile(id, updateData);
    // The cached auth snapshot also carries profile fields, so refresh it.
    await this.authCache?.invalidate(id);
    const {
      passwordHash: _passwordHash,
      authVersion: _authVersion,
      ...publicUser
    } = updated;
    return publicUser;
  }

  async getPublicUserById(id: string) {
    const user = await this.usersRepository.findById(id);

    if (!user) {
      return null;
    }

    const {
      passwordHash: _passwordHash,
      authVersion: _authVersion,
      ...publicUser
    } = user;

    return publicUser;
  }
}
