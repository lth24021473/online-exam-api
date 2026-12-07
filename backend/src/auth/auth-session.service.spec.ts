import { ExecutionContext, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role, User } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { RedisService } from '../redis/redis.service';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AuthSessionService,
  CachedAuthUser,
  REFRESH_TOKEN_TTL_SECONDS,
  USER_AUTH_CACHE_TTL_SECONDS,
} from './auth-session.service';
import { AuthenticatedRequest, JwtAuthGuard } from './jwt-auth.guard';

const USER_ID = '507f1f77bcf86cd799439011';
const TOKEN = 'header.payload.signature';
const TOKEN_HASH = createHash('sha256').update(TOKEN).digest('hex');

const baseUser: User = {
  id: USER_ID,
  email: 'student@example.com',
  passwordHash: 'hashed-pw',
  fullName: 'Test Student',
  role: Role.STUDENT,
  avatar: 'https://cdn.example.com/a.png',
  cover: null,
  workplace: null,
  currentResidence: null,
  authVersion: 3,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-02T00:00:00.000Z'),
};

const cachedSnapshot: CachedAuthUser = {
  id: USER_ID,
  email: baseUser.email,
  role: baseUser.role,
  authVersion: 3,
  fullName: baseUser.fullName,
  avatar: baseUser.avatar,
  cover: null,
  workplace: null,
  currentResidence: null,
  createdAt: baseUser.createdAt,
};

function createRedis(overrides: Partial<Record<string, jest.Mock>> = {}) {
  return {
    isConfigured: jest.fn(() => true),
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    setWithExpiryAt: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(1),
    ...overrides,
  } as unknown as RedisService & {
    get: jest.Mock;
    set: jest.Mock;
    setWithExpiryAt: jest.Mock;
    del: jest.Mock;
  };
}

function createPrisma(overrides: Record<string, any> = {}) {
  return {
    revokedToken: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue(baseUser),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({ ...baseUser, authVersion: 4 }),
    },
    ...overrides,
  } as unknown as PrismaService & {
    revokedToken: { findUnique: jest.Mock; upsert: jest.Mock };
    user: { findUnique: jest.Mock; updateMany: jest.Mock; update: jest.Mock };
  };
}

describe('AuthSessionService & JwtAuthGuard', () => {
  let jwtService: JwtService;

  beforeEach(() => {
    jest.restoreAllMocks();
    jwtService = new JwtService({ secret: 'auth-session-test-secret' });
  });

  describe('Token revocation (Redis EXAT + MongoDB fallback)', () => {
    it('writes revoked:{tokenHash} to Redis with EXAT and backs up to MongoDB', async () => {
      const prisma = createPrisma();
      const redis = createRedis();
      const session = new AuthSessionService(jwtService, prisma, redis);
      const expiresAt = Math.floor(Date.now() / 1000) + 900;

      await session.revokeToken(TOKEN, expiresAt);

      expect(redis.setWithExpiryAt).toHaveBeenCalledWith(
        `revoked:${TOKEN_HASH}`,
        '1',
        expiresAt,
      );
      expect(prisma.revokedToken.upsert).toHaveBeenCalledWith({
        where: { tokenHash: TOKEN_HASH },
        create: { tokenHash: TOKEN_HASH, expiresAt: new Date(expiresAt * 1000) },
        update: {},
      });
    });

    it('detects revoked token in Redis without querying MongoDB and degrades to MongoDB on error', async () => {
      const prisma = createPrisma({
        revokedToken: {
          findUnique: jest.fn().mockResolvedValue({ tokenHash: TOKEN_HASH }),
          upsert: jest.fn(),
        },
      });
      const redisHit = createRedis({ get: jest.fn().mockResolvedValue('1') });
      await expect(
        new AuthSessionService(jwtService, prisma, redisHit).isTokenRevoked(TOKEN),
      ).resolves.toBe(true);
      expect(prisma.revokedToken.findUnique).not.toHaveBeenCalled();

      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const redisErr = createRedis({
        get: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      });
      await expect(
        new AuthSessionService(jwtService, prisma, redisErr).isTokenRevoked(TOKEN),
      ).resolves.toBe(true);
      expect(prisma.revokedToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: TOKEN_HASH },
      });
    });
  });

  describe('User auth cache-aside snapshot', () => {
    it('caches and deserializes typed user snapshots with a 15-minute TTL', async () => {
      const prisma = createPrisma();
      const redis = createRedis();
      const session = new AuthSessionService(jwtService, prisma, redis);

      await session.cacheUser(cachedSnapshot);
      expect(redis.set).toHaveBeenCalledWith(
        `user:auth:${USER_ID}`,
        JSON.stringify({
          ...cachedSnapshot,
          createdAt: '2026-01-01T00:00:00.000Z',
        }),
        USER_AUTH_CACHE_TTL_SECONDS,
      );
      expect(USER_AUTH_CACHE_TTL_SECONDS).toBe(900);

      redis.get.mockResolvedValueOnce(
        JSON.stringify({
          ...cachedSnapshot,
          createdAt: '2026-01-01T00:00:00.000Z',
        }),
      );
      await expect(session.getCachedUser(USER_ID)).resolves.toEqual(cachedSnapshot);

      await session.invalidateCachedUser(USER_ID);
      expect(redis.del).toHaveBeenCalledWith(`user:auth:${USER_ID}`);
    });

    it('treats corrupt or mismatched cache entries as misses', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const prisma = createPrisma();
      const corrupt = createRedis({ get: jest.fn().mockResolvedValue('{bad') });
      await expect(
        new AuthSessionService(jwtService, prisma, corrupt).getCachedUser(USER_ID),
      ).resolves.toBeNull();

      const mismatched = createRedis({
        get: jest.fn().mockResolvedValue(
          JSON.stringify({ ...cachedSnapshot, id: 'other', createdAt: '2026-01-01' }),
        ),
      });
      await expect(
        new AuthSessionService(jwtService, prisma, mismatched).getCachedUser(USER_ID),
      ).resolves.toBeNull();
    });
  });

  describe('Token issuance, verification & session invalidation', () => {
    it('issues consistent access (15m, tokenType: access) and refresh (7d, tokenType: refresh) tokens', async () => {
      const prisma = createPrisma();
      const redis = createRedis();
      const session = new AuthSessionService(jwtService, prisma, redis);

      const pair = await session.issueTokens(baseUser);
      const accessClaims = await jwtService.verifyAsync(pair.accessToken);
      const refreshClaims = await jwtService.verifyAsync(pair.refreshToken);

      expect(accessClaims.tokenType).toBe('access');
      expect(refreshClaims.tokenType).toBe('refresh');
      expect(accessClaims.exp - accessClaims.iat).toBe(ACCESS_TOKEN_TTL_SECONDS);
      expect(refreshClaims.exp - refreshClaims.iat).toBe(REFRESH_TOKEN_TTL_SECONDS);
      expect(redis.set).toHaveBeenCalled();

      const singleAccess = await session.issueAccessToken(baseUser);
      const singleClaims = await jwtService.verifyAsync(singleAccess);
      expect(singleClaims.tokenType).toBe('access');
      expect(singleClaims.exp - singleClaims.iat).toBe(ACCESS_TOKEN_TTL_SECONDS);
    });

    it('verifies access tokens cache-aside via JwtAuthGuard and enforces role/authVersion', async () => {
      const prisma = createPrisma();
      const redis = createRedis({
        get: jest.fn(async (key: string) =>
          key.startsWith('user:auth:')
            ? JSON.stringify({
                ...cachedSnapshot,
                createdAt: '2026-01-01T00:00:00.000Z',
              })
            : null,
        ),
      });
      const session = new AuthSessionService(jwtService, prisma, redis);
      const guard = new JwtAuthGuard(session);
      const { accessToken, refreshToken } = await session.issueTokens(baseUser);

      const req = {
        headers: { authorization: `Bearer ${accessToken}` },
      } as unknown as AuthenticatedRequest;
      const ctx = {
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext;

      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(req.user.id).toBe(USER_ID);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();

      const refreshCtx = {
        switchToHttp: () => ({
          getRequest: () => ({ headers: { authorization: `Bearer ${refreshToken}` } }),
        }),
      } as unknown as ExecutionContext;
      await expect(guard.canActivate(refreshCtx)).rejects.toThrow(
        new UnauthorizedException('Refresh token cannot be used as access token'),
      );
    });

    it('backfills and increments authVersion atomically and invalidates cache', async () => {
      const prisma = createPrisma();
      const redis = createRedis();
      const session = new AuthSessionService(jwtService, prisma, redis);

      const updated = await session.invalidateUserSessions(USER_ID, {
        passwordHash: 'new-hash',
      });

      expect(updated.authVersion).toBe(4);
      expect(prisma.user.updateMany).toHaveBeenCalledWith({
        where: {
          id: USER_ID,
          OR: [{ authVersion: { isSet: false } }, { authVersion: null }],
        },
        data: { authVersion: 0 },
      });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { passwordHash: 'new-hash', authVersion: { increment: 1 } },
      });
      expect(redis.del).toHaveBeenCalledWith(`user:auth:${USER_ID}`);
    });

    it('uses single-RTT MGET for verifyAccessToken and rejects revoked tokens', async () => {
      const prisma = createPrisma();
      const mget = jest
        .fn()
        .mockResolvedValueOnce([
          null,
          JSON.stringify({
            ...cachedSnapshot,
            createdAt: '2026-01-01T00:00:00.000Z',
          }),
        ])
        .mockResolvedValueOnce(['1', null]);
      const redis = createRedis({ mget });
      const session = new AuthSessionService(jwtService, prisma, redis);
      const { accessToken } = await session.issueTokens(baseUser);

      const verified = await session.verifyAccessToken(accessToken);
      expect(verified.user.id).toBe(USER_ID);
      expect(mget).toHaveBeenCalledTimes(1);
      expect(redis.get).not.toHaveBeenCalled();
      expect(prisma.user.findUnique).not.toHaveBeenCalled();

      await expect(session.verifyAccessToken(accessToken)).rejects.toThrow(
        new UnauthorizedException('Token has been revoked'),
      );
    });
  });
});
