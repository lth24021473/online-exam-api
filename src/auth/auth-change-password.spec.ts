import { BadRequestException, NotFoundException } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Role } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from '../database/prisma.service';
import { MailService } from '../mail/mail.service';
import { UsersService } from '../users/users.service';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AuthSessionService,
} from './auth-session.service';
import { AuthService } from './auth.service';
import { ChangePasswordDto } from './dto/change-password.dto';

describe('AuthService - changePassword', () => {
  let authService: AuthService;
  let jwtService: JwtService;
  let authSession: AuthSessionService;

  const rawOldPassword = 'OldPassword123';
  let hashedOldPassword: string;

  const mockUser = {
    id: '507f1f77bcf86cd799439011',
    email: 'student@example.com',
    passwordHash: '',
    fullName: 'Test Student',
    role: Role.STUDENT,
    avatar: null,
    cover: null,
    workplace: null,
    currentResidence: null,
    authVersion: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockPrisma = {
    user: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    revokedToken: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
    },
  };

  const mockUsersService = {
    findByEmail: jest.fn(),
    create: jest.fn(),
  };

  const mockMailService = {
    sendPasswordResetEmail: jest.fn(),
  };

  beforeAll(async () => {
    hashedOldPassword = await bcrypt.hash(rawOldPassword, 10);
    mockUser.passwordHash = hashedOldPassword;
  });

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      imports: [
        JwtModule.register({
          secret: 'change-pass-test-secret',
          signOptions: { expiresIn: 86400 },
        }),
      ],
      providers: [
        AuthService,
        AuthSessionService,
        { provide: UsersService, useValue: mockUsersService },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: MailService, useValue: mockMailService },
      ],
    }).compile();

    authService = module.get<AuthService>(AuthService);
    jwtService = module.get<JwtService>(JwtService);
    authSession = module.get<AuthSessionService>(AuthSessionService);
  });

  it('invalidates prior sessions and issues a properly typed 15m accessToken', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(mockUser);
    mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.user.update.mockResolvedValue({
      ...mockUser,
      passwordHash: '$2b$12$newHashedPasswordMock',
      authVersion: 2,
    });
    const invalidateSpy = jest.spyOn(authSession, 'invalidateUserSessions');

    const result = await authService.changePassword(mockUser.id, {
      currentPassword: rawOldPassword,
      newPassword: 'BrandNewSecret999',
    });

    expect(invalidateSpy).toHaveBeenCalledWith(mockUser.id, {
      passwordHash: expect.any(String),
    });
    expect(result.message).toBe('Password changed successfully');

    const claims = await jwtService.verifyAsync(result.accessToken);
    expect(claims).toMatchObject({
      sub: mockUser.id,
      email: mockUser.email,
      role: mockUser.role,
      authVersion: 2,
      tokenType: 'access',
    });
    expect(claims.exp - claims.iat).toBe(ACCESS_TOKEN_TTL_SECONDS);
  });

  it('rejects when current password does not match', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(mockUser);

    await expect(
      authService.changePassword(mockUser.id, {
        currentPassword: 'WrongPassword456',
        newPassword: 'BrandNewSecret999',
      }),
    ).rejects.toThrow(new BadRequestException('Current password is incorrect'));
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it('rejects when new password is the same as current password', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(mockUser);

    await expect(
      authService.changePassword(mockUser.id, {
        currentPassword: rawOldPassword,
        newPassword: rawOldPassword,
      }),
    ).rejects.toThrow(
      new BadRequestException(
        'New password must be different from current password',
      ),
    );
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when user account does not exist', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);

    await expect(
      authService.changePassword('non-existent-user-id', {
        currentPassword: rawOldPassword,
        newPassword: 'BrandNewSecret999',
      }),
    ).rejects.toThrow(new NotFoundException('Account no longer exists'));
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  describe('ChangePasswordDto validation', () => {
    it('validates a valid payload', async () => {
      const dto = plainToInstance(ChangePasswordDto, {
        currentPassword: 'OldPassword123',
        newPassword: 'NewPassword123',
      });
      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });

    it('rejects missing current password', async () => {
      const dto = plainToInstance(ChangePasswordDto, {
        currentPassword: '',
        newPassword: 'NewPassword123',
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === 'currentPassword')).toBe(true);
    });

    it('rejects new password shorter than 6 characters', async () => {
      const dto = plainToInstance(ChangePasswordDto, {
        currentPassword: 'OldPassword123',
        newPassword: '12345',
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === 'newPassword')).toBe(true);
    });

    it('rejects new password exceeding 72 bytes', async () => {
      const dto = plainToInstance(ChangePasswordDto, {
        currentPassword: 'OldPassword123',
        newPassword: 'a'.repeat(73),
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === 'newPassword')).toBe(true);
    });
  });
});
