import { createHash } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { RedisService } from '../redis/redis.service';
import { TokenRevocationService } from './token-revocation.service';

const token = 'header.payload.signature';
const tokenHash = createHash('sha256').update(token).digest('hex');

function createPrisma(isRevoked = false) {
  return {
    revokedToken: {
      findUnique: jest.fn().mockResolvedValue(isRevoked ? { tokenHash } : null),
      upsert: jest.fn().mockResolvedValue({}),
    },
  } as unknown as PrismaService;
}

function createRedis(overrides: Partial<Record<string, jest.Mock>> = {}) {
  return {
    isConfigured: jest.fn(() => true),
    get: jest.fn().mockResolvedValue(null),
    setWithExpiryAt: jest.fn().mockResolvedValue('OK'),
    ...overrides,
  } as unknown as RedisService & {
    get: jest.Mock;
    setWithExpiryAt: jest.Mock;
  };
}

describe('TokenRevocationService', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('writes revoked:{tokenHash} to Redis with an EXAT expiry and backs it up in MongoDB', async () => {
    const prisma = createPrisma();
    const redis = createRedis();
    const service = new TokenRevocationService(prisma, redis);
    const expiresAt = Math.floor(Date.now() / 1000) + 900;

    await service.revoke(token, expiresAt);

    expect(redis.setWithExpiryAt).toHaveBeenCalledWith(
      `revoked:${tokenHash}`,
      '1',
      expiresAt,
    );
    expect(prisma.revokedToken.upsert).toHaveBeenCalledWith({
      where: { tokenHash },
      create: { tokenHash, expiresAt: new Date(expiresAt * 1000) },
      update: {},
    });
  });

  it('detects a revoked token from Redis without touching MongoDB', async () => {
    const prisma = createPrisma();
    const redis = createRedis({ get: jest.fn().mockResolvedValue('1') });
    const service = new TokenRevocationService(prisma, redis);

    await expect(service.isRevoked(token)).resolves.toBe(true);
    expect(redis.get).toHaveBeenCalledWith(`revoked:${tokenHash}`);
    expect(prisma.revokedToken.findUnique).not.toHaveBeenCalled();
  });

  it('treats a missing Redis marker as not revoked', async () => {
    const prisma = createPrisma(true);
    const redis = createRedis({ get: jest.fn().mockResolvedValue(null) });
    const service = new TokenRevocationService(prisma, redis);

    await expect(service.isRevoked(token)).resolves.toBe(false);
    expect(prisma.revokedToken.findUnique).not.toHaveBeenCalled();
  });

  it('falls back to the MongoDB blacklist when Redis is unconfigured', async () => {
    const prisma = createPrisma(true);
    const service = new TokenRevocationService(prisma, undefined);

    await expect(service.isRevoked(token)).resolves.toBe(true);
    expect(prisma.revokedToken.findUnique).toHaveBeenCalledWith({
      where: { tokenHash },
    });
  });

  it('falls back to MongoDB when the Redis lookup throws', async () => {
    const prisma = createPrisma(true);
    const redis = createRedis({
      get: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    });
    const service = new TokenRevocationService(prisma, redis);

    await expect(service.isRevoked(token)).resolves.toBe(true);
    expect(prisma.revokedToken.findUnique).toHaveBeenCalled();
  });

  it('keeps logout working when Redis fails but MongoDB accepts the write', async () => {
    const prisma = createPrisma();
    const redis = createRedis({
      setWithExpiryAt: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    });
    const service = new TokenRevocationService(prisma, redis);

    await expect(
      service.revoke(token, Math.floor(Date.now() / 1000) + 60),
    ).resolves.toBeUndefined();
    expect(prisma.revokedToken.upsert).toHaveBeenCalled();
  });
});
