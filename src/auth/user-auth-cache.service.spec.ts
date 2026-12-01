import { Logger } from '@nestjs/common';
import { Role } from '@prisma/client';
import {
  CachedAuthUser,
  USER_AUTH_CACHE_TTL_SECONDS,
  UserAuthCacheService,
} from './user-auth-cache.service';
import { RedisService } from '../redis/redis.service';

const user: CachedAuthUser = {
  id: '507f1f77bcf86cd799439011',
  email: 'student@example.com',
  role: Role.STUDENT,
  authVersion: 3,
  fullName: 'Test Student',
  avatar: 'https://cdn.example.com/a.png',
  cover: null,
  workplace: null,
  currentResidence: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
};

function createRedis(overrides: Partial<Record<string, jest.Mock>> = {}) {
  return {
    isConfigured: jest.fn(() => true),
    get: jest.fn(),
    set: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(1),
    ...overrides,
  } as unknown as RedisService & {
    get: jest.Mock;
    set: jest.Mock;
    del: jest.Mock;
  };
}

describe('UserAuthCacheService', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('uses the user:auth:{userId} key and a 15 minute TTL', async () => {
    const redis = createRedis();
    const service = new UserAuthCacheService(redis);

    await service.set(user);

    expect(redis.set).toHaveBeenCalledWith(
      'user:auth:507f1f77bcf86cd799439011',
      JSON.stringify({ ...user, createdAt: '2026-01-01T00:00:00.000Z' }),
      USER_AUTH_CACHE_TTL_SECONDS,
    );
    expect(USER_AUTH_CACHE_TTL_SECONDS).toBe(900);
  });

  it('deserializes a cached snapshot back into typed user data', async () => {
    const redis = createRedis({
      get: jest.fn().mockResolvedValue(
        JSON.stringify({ ...user, createdAt: '2026-01-01T00:00:00.000Z' }),
      ),
    });
    const service = new UserAuthCacheService(redis);

    await expect(service.get(user.id)).resolves.toEqual(user);
    expect(redis.get).toHaveBeenCalledWith(
      'user:auth:507f1f77bcf86cd799439011',
    );
  });

  it('returns null when the key is missing or Redis is unconfigured', async () => {
    const redis = createRedis({ get: jest.fn().mockResolvedValue(null) });
    const service = new UserAuthCacheService(redis);
    await expect(service.get(user.id)).resolves.toBeNull();

    const unconfigured = new UserAuthCacheService(undefined);
    await expect(unconfigured.get(user.id)).resolves.toBeNull();
    await expect(unconfigured.set(user)).resolves.toBeUndefined();
    await expect(unconfigured.invalidate(user.id)).resolves.toBeUndefined();
  });

  it('treats corrupt or mismatched cache entries as misses', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const corrupt = createRedis({
      get: jest.fn().mockResolvedValue('{not-json'),
    });
    await expect(new UserAuthCacheService(corrupt).get(user.id)).resolves.toBeNull();

    const mismatched = createRedis({
      get: jest.fn().mockResolvedValue(
        JSON.stringify({ ...user, id: 'another-id', createdAt: '2026-01-01' }),
      ),
    });
    await expect(
      new UserAuthCacheService(mismatched).get(user.id),
    ).resolves.toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('invalidates by deleting the cached key', async () => {
    const redis = createRedis();
    const service = new UserAuthCacheService(redis);

    await service.invalidate(user.id);

    expect(redis.del).toHaveBeenCalledWith(
      'user:auth:507f1f77bcf86cd799439011',
    );
  });

  it('degrades to a cache miss when Redis throws', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const redis = createRedis({
      get: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    });
    const service = new UserAuthCacheService(redis);

    await expect(service.get(user.id)).resolves.toBeNull();
  });
});
