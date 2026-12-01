import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { Role } from '@prisma/client';
import { PUBLIC_USER_SELECT, UsersService } from './users.service';
import { PrismaService } from '../database/prisma.service';
import { AuthSessionService } from '../auth/auth-session.service';
import { UpdateProfileDto } from './dto/update-profile.dto';

function pickPublicUser(user: Record<string, unknown>) {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    avatar: user.avatar,
    cover: user.cover,
    workplace: user.workplace,
    currentResidence: user.currentResidence,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

describe('UsersService', () => {
  let service: UsersService;
  let prismaUser: {
    create: jest.Mock;
    findUnique: jest.Mock;
    findMany: jest.Mock;
    count: jest.Mock;
    update: jest.Mock;
    updateMany: jest.Mock;
  };
  let authSession: {
    updateUserRoleAndBumpVersion: jest.Mock;
    invalidateCachedUser: jest.Mock;
  };

  const mockUser = {
    id: 'user-123',
    email: 'student@example.com',
    passwordHash: '$2b$12$someHashedPasswordString',
    fullName: 'Nguyễn Văn A',
    role: Role.STUDENT,
    avatar: 'https://example.com/avatar.png',
    cover: 'https://example.com/cover.png',
    workplace: 'Đại học Quốc gia',
    currentResidence: 'Hà Nội',
    authVersion: 2,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-02T00:00:00Z'),
  };

  beforeEach(async () => {
    prismaUser = {
      create: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    };
    authSession = {
      updateUserRoleAndBumpVersion: jest.fn().mockResolvedValue(undefined),
      invalidateCachedUser: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        {
          provide: PrismaService,
          useValue: { user: prismaUser },
        },
        {
          provide: AuthSessionService,
          useValue: authSession,
        },
      ],
    }).compile();

    service = module.get<UsersService>(UsersService);
  });

  describe('updateProfile', () => {
    it('successfully updates user profile and strips sensitive properties', async () => {
      prismaUser.findUnique.mockResolvedValue(pickPublicUser(mockUser));

      const dto: UpdateProfileDto = {
        fullName: 'Nguyễn Văn B',
        workplace: 'FPT Software',
        currentResidence: 'Đà Nẵng',
        avatar: 'https://example.com/new-avatar.png',
        cover: null,
      };

      const updatedUser = pickPublicUser({
        ...mockUser,
        ...dto,
        updatedAt: new Date('2026-02-01T00:00:00Z'),
      });
      prismaUser.update.mockResolvedValue(updatedUser);

      const result = await service.updateProfile(mockUser.id, dto);

      expect(prismaUser.findUnique).toHaveBeenCalledWith({
        where: { id: mockUser.id },
        select: PUBLIC_USER_SELECT,
      });
      expect(prismaUser.update).toHaveBeenCalledWith({
        where: { id: mockUser.id },
        data: dto,
        select: PUBLIC_USER_SELECT,
      });
      expect(result).toEqual({
        id: mockUser.id,
        email: mockUser.email,
        fullName: 'Nguyễn Văn B',
        role: Role.STUDENT,
        avatar: 'https://example.com/new-avatar.png',
        cover: null,
        workplace: 'FPT Software',
        currentResidence: 'Đà Nẵng',
        createdAt: mockUser.createdAt,
        updatedAt: updatedUser.updatedAt,
      });
      expect(result).not.toHaveProperty('passwordHash');
      expect(result).not.toHaveProperty('authVersion');
      expect(authSession.invalidateCachedUser).toHaveBeenCalledWith(mockUser.id);
    });

    it('persists cover URL and clears avatar when avatar is null', async () => {
      prismaUser.findUnique.mockResolvedValue(pickPublicUser(mockUser));

      const dto: UpdateProfileDto = {
        avatar: null,
        cover: 'https://s3.example.com/covers/user-123.jpg',
      };

      const updatedUser = pickPublicUser({
        ...mockUser,
        avatar: null,
        cover: 'https://s3.example.com/covers/user-123.jpg',
        updatedAt: new Date('2026-02-02T00:00:00Z'),
      });
      prismaUser.update.mockResolvedValue(updatedUser);

      const result = await service.updateProfile(mockUser.id, dto);

      expect(prismaUser.update).toHaveBeenCalledWith({
        where: { id: mockUser.id },
        data: {
          avatar: null,
          cover: 'https://s3.example.com/covers/user-123.jpg',
        },
        select: PUBLIC_USER_SELECT,
      });
      expect(result.avatar).toBeNull();
      expect(result.cover).toBe('https://s3.example.com/covers/user-123.jpg');
      expect(result).not.toHaveProperty('passwordHash');
      expect(result).not.toHaveProperty('authVersion');
    });

    it('omits undefined properties on partial updates without overwriting existing images', async () => {
      prismaUser.findUnique.mockResolvedValue(pickPublicUser(mockUser));

      const dto = plainToInstance(UpdateProfileDto, {
        fullName: 'Nguyễn Văn C',
      });

      const updatedUser = pickPublicUser({
        ...mockUser,
        fullName: 'Nguyễn Văn C',
        updatedAt: new Date('2026-02-03T00:00:00Z'),
      });
      prismaUser.update.mockResolvedValue(updatedUser);

      const result = await service.updateProfile(mockUser.id, dto);

      const passedPayload = prismaUser.update.mock.calls[0][0].data;
      expect(passedPayload).toEqual({ fullName: 'Nguyễn Văn C' });
      expect(Object.prototype.hasOwnProperty.call(passedPayload, 'avatar')).toBe(
        false,
      );
      expect(Object.prototype.hasOwnProperty.call(passedPayload, 'cover')).toBe(
        false,
      );
      expect(result.avatar).toBe(mockUser.avatar);
      expect(result.cover).toBe(mockUser.cover);
    });

    it('throws NotFoundException when updating non-existent user', async () => {
      prismaUser.findUnique.mockResolvedValue(null);

      const dto: UpdateProfileDto = {
        fullName: 'Nguyễn Văn B',
      };

      await expect(service.updateProfile('non-existent-id', dto)).rejects.toThrow(
        NotFoundException,
      );
      expect(prismaUser.update).not.toHaveBeenCalled();
    });
  });

  describe('getPublicUserById', () => {
    it('queries with PUBLIC_USER_SELECT without passwordHash and authVersion', async () => {
      prismaUser.findUnique.mockResolvedValue(pickPublicUser(mockUser));

      const result = await service.getPublicUserById(mockUser.id);

      expect(prismaUser.findUnique).toHaveBeenCalledWith({
        where: { id: mockUser.id },
        select: PUBLIC_USER_SELECT,
      });
      expect(result).toBeDefined();
      expect(result?.id).toBe(mockUser.id);
      expect(result?.email).toBe(mockUser.email);
      expect(result).not.toHaveProperty('passwordHash');
      expect(result).not.toHaveProperty('authVersion');
    });

    it('returns null when user not found', async () => {
      prismaUser.findUnique.mockResolvedValue(null);

      const result = await service.getPublicUserById('unknown-id');
      expect(result).toBeNull();
    });
  });

  describe('findAllPublicUsers', () => {
    it('queries pagination and search filter using PUBLIC_USER_SELECT', async () => {
      const publicRow = pickPublicUser(mockUser);
      prismaUser.count.mockResolvedValue(1);
      prismaUser.findMany.mockResolvedValue([publicRow]);

      const result = await service.findAllPublicUsers({
        page: 2,
        limit: 10,
        search: ' test@example.com ',
      });

      const expectedWhere = {
        OR: [
          { email: { contains: 'test@example.com', mode: 'insensitive' } },
          { fullName: { contains: 'test@example.com', mode: 'insensitive' } },
        ],
      };
      expect(prismaUser.count).toHaveBeenCalledWith({ where: expectedWhere });
      expect(prismaUser.findMany).toHaveBeenCalledWith({
        where: expectedWhere,
        skip: 10,
        take: 10,
        orderBy: { createdAt: 'desc' },
        select: PUBLIC_USER_SELECT,
      });
      expect(result).toEqual({
        data: [publicRow],
        meta: {
          total: 1,
          page: 2,
          limit: 10,
          totalPages: 1,
        },
      });
    });

    it('uses default page=1, limit=20 when query is omitted', async () => {
      prismaUser.count.mockResolvedValue(0);
      prismaUser.findMany.mockResolvedValue([]);

      const result = await service.findAllPublicUsers();

      expect(prismaUser.findMany).toHaveBeenCalledWith({
        where: {},
        skip: 0,
        take: 20,
        orderBy: { createdAt: 'desc' },
        select: PUBLIC_USER_SELECT,
      });
      expect(result).toEqual({
        data: [],
        meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
      });
    });
  });

  describe('updateRole', () => {
    it('delegates role change and authVersion bump to AuthSessionService and returns public user', async () => {
      const updatedPublic = pickPublicUser({ ...mockUser, role: Role.ADMIN });
      prismaUser.findUnique.mockResolvedValue(updatedPublic);

      const result = await service.updateRole('user-123', Role.ADMIN);

      expect(authSession.updateUserRoleAndBumpVersion).toHaveBeenCalledWith(
        'user-123',
        Role.ADMIN,
      );
      expect(prismaUser.findUnique).toHaveBeenCalledWith({
        where: { id: 'user-123' },
        select: PUBLIC_USER_SELECT,
      });
      expect(result).toEqual(updatedPublic);
      expect(result).not.toHaveProperty('passwordHash');
      expect(result).not.toHaveProperty('authVersion');
    });

    it('throws NotFoundException when target user does not exist', async () => {
      prismaUser.findUnique.mockResolvedValue(null);

      await expect(service.updateRole('missing-id', Role.ADMIN)).rejects.toThrow(
        new NotFoundException('User not found'),
      );
      expect(authSession.updateUserRoleAndBumpVersion).toHaveBeenCalledWith(
        'missing-id',
        Role.ADMIN,
      );
    });
  });

  describe('UpdateProfileDto validation', () => {
    it('accepts valid URLs within 500 characters for avatar and cover', async () => {
      const dto = plainToInstance(UpdateProfileDto, {
        avatar: 'https://s3.example.com/avatars/user-123.jpg',
        cover: 'https://cdn.example.com/covers/user-123.webp',
      });
      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });

    it('accepts exact 500-character URLs for avatar and cover', async () => {
      const prefix = 'https://s3.example.com/avatars/';
      const exact500Url = prefix + 'a'.repeat(500 - prefix.length);
      expect(exact500Url).toHaveLength(500);

      const dto = plainToInstance(UpdateProfileDto, {
        avatar: exact500Url,
        cover: exact500Url,
      });
      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });

    it('accepts null and undefined for avatar and cover', async () => {
      const nullDto = plainToInstance(UpdateProfileDto, {
        avatar: null,
        cover: null,
      });
      expect(await validate(nullDto)).toHaveLength(0);
      expect(nullDto.avatar).toBeNull();
      expect(nullDto.cover).toBeNull();

      const omittedDto = plainToInstance(UpdateProfileDto, {});
      expect(await validate(omittedDto)).toHaveLength(0);
      expect(omittedDto.avatar).toBeUndefined();
      expect(omittedDto.cover).toBeUndefined();
    });

    it.each([
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    ])('rejects Base64 data URI (%s) for avatar and cover', async (base64) => {
      const avatarDto = plainToInstance(UpdateProfileDto, { avatar: base64 });
      const avatarErrors = await validate(avatarDto);
      const avatarError = avatarErrors.find((e) => e.property === 'avatar');
      expect(avatarError?.constraints?.isUrl).toBeDefined();

      const coverDto = plainToInstance(UpdateProfileDto, { cover: base64 });
      const coverErrors = await validate(coverDto);
      const coverError = coverErrors.find((e) => e.property === 'cover');
      expect(coverError?.constraints?.isUrl).toBeDefined();
    });

    it.each(['not-a-url', '', '   ', 'javascript:alert(1)', 12345])(
      'rejects invalid non-URL value (%p) for avatar and cover',
      async (invalidValue) => {
        const avatarDto = plainToInstance(UpdateProfileDto, {
          avatar: invalidValue,
        });
        const avatarErrors = await validate(avatarDto);
        const avatarError = avatarErrors.find((e) => e.property === 'avatar');
        expect(avatarError?.constraints?.isUrl).toBeDefined();

        const coverDto = plainToInstance(UpdateProfileDto, {
          cover: invalidValue,
        });
        const coverErrors = await validate(coverDto);
        const coverError = coverErrors.find((e) => e.property === 'cover');
        expect(coverError?.constraints?.isUrl).toBeDefined();
      },
    );

    it('rejects URLs exceeding 500 characters for avatar and cover', async () => {
      const prefix = 'https://s3.example.com/avatars/';
      const url501 = prefix + 'a'.repeat(501 - prefix.length);
      expect(url501).toHaveLength(501);

      const avatarDto = plainToInstance(UpdateProfileDto, { avatar: url501 });
      const avatarErrors = await validate(avatarDto);
      const avatarError = avatarErrors.find((e) => e.property === 'avatar');
      expect(avatarError?.constraints?.maxLength).toBeDefined();

      const coverDto = plainToInstance(UpdateProfileDto, { cover: url501 });
      const coverErrors = await validate(coverDto);
      const coverError = coverErrors.find((e) => e.property === 'cover');
      expect(coverError?.constraints?.maxLength).toBeDefined();
    });
  });
});

describe('UsersService auth cache invalidation (TV1-03)', () => {
  const authSession = {
    invalidateCachedUser: jest.fn().mockResolvedValue(undefined),
    updateUserRoleAndBumpVersion: jest.fn().mockResolvedValue(undefined),
  };
  const prismaUser = {
    findUnique: jest.fn(),
    update: jest.fn(),
  };
  let service: UsersService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new UsersService(
      { user: prismaUser } as unknown as PrismaService,
      authSession as unknown as AuthSessionService,
    );
  });

  it('delegates role change and authVersion bump to AuthSessionService', async () => {
    prismaUser.findUnique.mockResolvedValue({ id: 'user-1', role: Role.ADMIN });

    await service.updateRole('user-1', Role.ADMIN);

    expect(authSession.updateUserRoleAndBumpVersion).toHaveBeenCalledTimes(1);
    expect(authSession.updateUserRoleAndBumpVersion).toHaveBeenCalledWith(
      'user-1',
      Role.ADMIN,
    );
  });

  it('invalidates user:auth cache after a profile update so GET /me is never stale', async () => {
    prismaUser.findUnique.mockResolvedValue({ id: 'user-1' });
    prismaUser.update.mockResolvedValue({
      id: 'user-1',
      email: 'a@example.com',
      fullName: 'Updated Name',
    });

    await service.updateProfile('user-1', { fullName: 'Updated Name' });

    expect(authSession.invalidateCachedUser).toHaveBeenCalledWith('user-1');
  });
});
