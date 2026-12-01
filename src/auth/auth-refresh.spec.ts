import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Role, User } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from '../database/prisma.service';
import { MailService } from '../mail/mail.service';
import { UsersService } from '../users/users.service';
import { AuthSessionService } from './auth-session.service';
import { AuthService } from './auth.service';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { JwtAuthGuard } from './jwt-auth.guard';

describe('AuthService - Refresh Token (Silent Refresh)', () => {
  let authService: AuthService;
  let authSession: AuthSessionService;
  let jwtService: JwtService;
  let guard: JwtAuthGuard;

  const mockUser: User = {
    id: '507f1f77bcf86cd799439011',
    email: 'student@example.com',
    passwordHash: 'hashed-password-123',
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

  const revokedTokens = new Set<string>();

  const mockPrisma = {
    user: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    passwordResetToken: {
      findUnique: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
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

  beforeEach(async () => {
    revokedTokens.clear();
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      imports: [
        JwtModule.register({
          secret: 'test-secret-key-1234567890',
          signOptions: { expiresIn: 3600 },
        }),
      ],
      providers: [
        AuthService,
        AuthSessionService,
        JwtAuthGuard,
        { provide: UsersService, useValue: mockUsersService },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: MailService, useValue: mockMailService },
      ],
    }).compile();

    authService = module.get<AuthService>(AuthService);
    authSession = module.get<AuthSessionService>(AuthSessionService);
    jwtService = module.get<JwtService>(JwtService);
    guard = module.get<JwtAuthGuard>(JwtAuthGuard);

    mockPrisma.revokedToken.findUnique.mockImplementation(async ({ where }) =>
      revokedTokens.has(where.tokenHash)
        ? { tokenHash: where.tokenHash, expiresAt: new Date(Date.now() + 60000) }
        : null,
    );

    mockPrisma.revokedToken.upsert.mockImplementation(async ({ create }) => {
      revokedTokens.add(create.tokenHash);
      return create;
    });

    mockPrisma.user.findUnique.mockResolvedValue(mockUser);
  });

  describe('AuthSessionService.issueTokens', () => {
    it('issues both accessToken and refreshToken with correct claims', async () => {
      const result = await authSession.issueTokens(mockUser);

      const accessPayload = await jwtService.verifyAsync(result.accessToken);
      expect(accessPayload.sub).toBe(mockUser.id);
      expect(accessPayload.email).toBe(mockUser.email);
      expect(accessPayload.role).toBe(mockUser.role);
      expect(accessPayload.authVersion).toBe(mockUser.authVersion);
      expect(accessPayload.tokenType).toBe('access');

      const refreshPayload = await jwtService.verifyAsync(result.refreshToken);
      expect(refreshPayload.sub).toBe(mockUser.id);
      expect(refreshPayload.tokenType).toBe('refresh');
      expect(refreshPayload.exp).toBeGreaterThan(accessPayload.exp);
    });
  });

  describe('refresh', () => {
    it('successfully refreshes tokens when given a valid refresh token and strips sensitive user fields', async () => {
      const { refreshToken } = await authSession.issueTokens(mockUser);

      const result = await authService.refresh({ refreshToken });

      expect(result).toHaveProperty('accessToken');
      expect(result).toHaveProperty('refreshToken');
      expect(result.user.id).toBe(mockUser.id);
      expect(result.user.email).toBe(mockUser.email);
      expect(result.user).not.toHaveProperty('passwordHash');
      expect(result.user).not.toHaveProperty('authVersion');

      const newAccessClaims = await jwtService.verifyAsync(result.accessToken);
      expect(newAccessClaims.tokenType).toBe('access');
      const newRefreshClaims = await jwtService.verifyAsync(result.refreshToken);
      expect(newRefreshClaims.tokenType).toBe('refresh');
    });

    it('rejects missing or empty refresh token', async () => {
      await expect(authService.refresh({ refreshToken: '' })).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('rejects invalid or malformed refresh token', async () => {
      await expect(
        authService.refresh({ refreshToken: 'invalid.jwt.token' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('rejects expired refresh token', async () => {
      const expiredRefreshToken = await jwtService.signAsync(
        {
          sub: mockUser.id,
          email: mockUser.email,
          role: mockUser.role,
          authVersion: mockUser.authVersion,
          tokenType: 'refresh',
        },
        { expiresIn: -10 },
      );

      await expect(
        authService.refresh({ refreshToken: expiredRefreshToken }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('rejects an accessToken passed as a refresh token', async () => {
      const { accessToken } = await authSession.issueTokens(mockUser);

      await expect(
        authService.refresh({ refreshToken: accessToken }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a revoked refresh token', async () => {
      const { refreshToken } = await authSession.issueTokens(mockUser);
      const decoded = jwtService.decode(refreshToken) as { exp: number };

      await authSession.revokeToken(refreshToken, decoded.exp);

      await expect(authService.refresh({ refreshToken })).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('rejects refresh when authVersion, role, or account existence changes', async () => {
      const { refreshToken } = await authSession.issueTokens(mockUser);

      mockPrisma.user.findUnique.mockResolvedValueOnce({
        ...mockUser,
        authVersion: (mockUser.authVersion ?? 0) + 1,
      });
      await expect(authService.refresh({ refreshToken })).rejects.toThrow(
        UnauthorizedException,
      );

      mockPrisma.user.findUnique.mockResolvedValueOnce({
        ...mockUser,
        role: Role.EXAM_MANAGER,
      });
      await expect(authService.refresh({ refreshToken })).rejects.toThrow(
        UnauthorizedException,
      );

      mockPrisma.user.findUnique.mockResolvedValueOnce(null);
      await expect(authService.refresh({ refreshToken })).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('JwtAuthGuard protection against refresh token abuse', () => {
    it('rejects refresh token and allows valid access token on protected endpoints', async () => {
      const { accessToken, refreshToken } = await authSession.issueTokens(mockUser);

      const refreshCtx = {
        switchToHttp: () => ({
          getRequest: () => ({
            headers: { authorization: `Bearer ${refreshToken}` },
          }),
        }),
      } as unknown as ExecutionContext;

      await expect(guard.canActivate(refreshCtx)).rejects.toThrow(
        new UnauthorizedException('Refresh token cannot be used as access token'),
      );

      const req: any = {
        headers: { authorization: `Bearer ${accessToken}` },
      };
      const accessCtx = {
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext;

      await expect(guard.canActivate(accessCtx)).resolves.toBe(true);
      expect(req.user.id).toBe(mockUser.id);
      expect(req.user.role).toBe(mockUser.role);
    });
  });

  describe('RefreshTokenDto validation', () => {
    it('validates DTO constraints', async () => {
      expect(
        await validate(
          plainToInstance(RefreshTokenDto, { refreshToken: 'valid-token' }),
        ),
      ).toHaveLength(0);
      expect(
        (await validate(plainToInstance(RefreshTokenDto, { refreshToken: '' })))
          .length,
      ).toBeGreaterThan(0);
      expect(
        (await validate(plainToInstance(RefreshTokenDto, { refreshToken: 12345 })))
          .length,
      ).toBeGreaterThan(0);
    });
  });
});
