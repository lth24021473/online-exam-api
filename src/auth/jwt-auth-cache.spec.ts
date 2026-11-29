import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import { JwtAuthGuard, AuthenticatedRequest } from './jwt-auth.guard';
import { TokenRevocationService } from './token-revocation.service';
import { CachedAuthUser, UserAuthCacheService } from './user-auth-cache.service';
import { PrismaService } from '../database/prisma.service';

const USER_ID = '507f1f77bcf86cd799439011';
const TOKEN = 'header.payload.signature';

const cachedUser: CachedAuthUser = {
  id: USER_ID,
  email: 'student@example.com',
  role: Role.STUDENT,
  authVersion: 0,
  fullName: 'Test Student',
  avatar: null,
  cover: null,
  workplace: null,
  currentResidence: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
};

function createContext(request: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

describe('JwtAuthGuard user auth cache (TV1-03)', () => {
  let guard: JwtAuthGuard;
  let jwt: { verifyAsync: jest.Mock };
  let revocations: { isRevoked: jest.Mock };
  let prisma: { user: { findUnique: jest.Mock } };
  let cache: { get: jest.Mock; set: jest.Mock; invalidate: jest.Mock };

  beforeEach(() => {
    jest.restoreAllMocks();
    jwt = {
      verifyAsync: jest.fn().mockResolvedValue({
        sub: USER_ID,
        email: 'student@example.com',
        role: Role.STUDENT,
        authVersion: 0,
        exp: Math.floor(Date.now() / 1000) + 900,
      }),
    };
    revocations = { isRevoked: jest.fn().mockResolvedValue(false) };
    prisma = { user: { findUnique: jest.fn() } };
    cache = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      invalidate: jest.fn().mockResolvedValue(undefined),
    };
    guard = new JwtAuthGuard(
      jwt as unknown as JwtService,
      revocations as unknown as TokenRevocationService,
      prisma as unknown as PrismaService,
      cache as unknown as UserAuthCacheService,
    );
  });

  const request = () =>
    ({ headers: { authorization: `Bearer ${TOKEN}` } }) as unknown as
      AuthenticatedRequest & Record<string, unknown>;

  it('serves the user from user:auth cache without querying MongoDB', async () => {
    cache.get.mockResolvedValue(cachedUser);
    const req = request();

    await expect(guard.canActivate(createContext(req))).resolves.toBe(true);
    expect(cache.get).toHaveBeenCalledWith(USER_ID);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(req.user).toMatchObject({
      id: USER_ID,
      email: 'student@example.com',
      role: Role.STUDENT,
    });
  });

  it('loads from MongoDB on a miss and warms the cache for 15 minutes', async () => {
    prisma.user.findUnique.mockResolvedValue({
      ...cachedUser,
      authVersion: 0,
    });
    const req = request();

    await expect(guard.canActivate(createContext(req))).resolves.toBe(true);
    expect(cache.set).toHaveBeenCalledWith(cachedUser);
  });

  it('rejects a token whose role no longer matches the cached user', async () => {
    cache.get.mockResolvedValue({ ...cachedUser, role: Role.ADMIN });

    await expect(
      guard.canActivate(createContext(request())),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token once the account was deleted (cache miss, no row)', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      guard.canActivate(createContext(request())),
    ).rejects.toThrow('Account no longer exists');
  });
});
