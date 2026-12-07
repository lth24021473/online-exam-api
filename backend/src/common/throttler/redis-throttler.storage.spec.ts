import { Logger } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';
import { RedisThrottlerStorage } from './redis-throttler.storage';

function createRedis(overrides: Partial<Record<string, jest.Mock>> = {}) {
  return {
    isConfigured: jest.fn(() => true),
    incr: jest.fn().mockResolvedValue(1),
    pexpire: jest.fn().mockResolvedValue(1),
    pttl: jest.fn().mockResolvedValue(59_000),
    ...overrides,
  } as unknown as RedisService & {
    incr: jest.Mock;
    pexpire: jest.Mock;
    pttl: jest.Mock;
  };
}

describe('RedisThrottlerStorage (TV1-05)', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('INCRs the shared throttle key and sets the window TTL on the first hit', async () => {
    const redis = createRedis();
    const storage = new RedisThrottlerStorage(redis);

    const record = await storage.increment('abc', 60_000, 5, 60_000, 'default');

    expect(redis.incr).toHaveBeenCalledWith('throttle:abc');
    expect(redis.pexpire).toHaveBeenCalledWith('throttle:abc', 60_000);
    expect(redis.pttl).toHaveBeenCalledWith('throttle:abc');
    expect(record).toEqual({
      totalHits: 1,
      timeToExpire: 59_000,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it('does not reset the TTL on subsequent hits in the same window', async () => {
    const redis = createRedis({ incr: jest.fn().mockResolvedValue(3) });
    const storage = new RedisThrottlerStorage(redis);

    await storage.increment('abc', 60_000, 5, 60_000, 'default');

    expect(redis.pexpire).not.toHaveBeenCalled();
  });

  it('blocks once totalHits exceeds the limit and reports the block window', async () => {
    const redis = createRedis({
      incr: jest.fn().mockResolvedValue(6),
      pttl: jest.fn().mockResolvedValue(10_000),
    });
    const storage = new RedisThrottlerStorage(redis);

    const record = await storage.increment('abc', 60_000, 5, 60_000, 'default');

    expect(record).toMatchObject({
      totalHits: 6,
      isBlocked: true,
      timeToBlockExpire: 60_000,
    });
  });

  it('falls back to an in-process counter when Redis is unconfigured', async () => {
    const storage = new RedisThrottlerStorage(undefined);

    for (let hit = 1; hit <= 5; hit += 1) {
      const record = await storage.increment('memo', 60_000, 5, 60_000, 'default');
      expect(record.isBlocked).toBe(false);
      expect(record.totalHits).toBe(hit);
    }

    const blocked = await storage.increment('memo', 60_000, 5, 60_000, 'default');
    expect(blocked.isBlocked).toBe(true);
    expect(blocked.timeToBlockExpire).toBeGreaterThan(0);
  });

  it('falls back to the in-process counter when a Redis command throws', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const redis = createRedis({
      incr: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    });
    const storage = new RedisThrottlerStorage(redis);

    const record = await storage.increment('abc', 60_000, 5, 60_000, 'default');

    expect(record).toMatchObject({ totalHits: 1, isBlocked: false });
  });

  it('resets the in-process window after the TTL elapses', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-29T00:00:00Z'));
    const storage = new RedisThrottlerStorage(undefined);

    await storage.increment('memo', 60_000, 1, 60_000, 'default');
    const blocked = await storage.increment('memo', 60_000, 1, 60_000, 'default');
    expect(blocked.isBlocked).toBe(true);

    jest.setSystemTime(new Date('2026-11-29T00:02:00Z'));
    const reset = await storage.increment('memo', 60_000, 1, 60_000, 'default');
    expect(reset.isBlocked).toBe(false);
    expect(reset.totalHits).toBe(1);
  });

  it('uses atomic evalScript in 1 RTT when available on RedisService', async () => {
    const evalScript = jest.fn().mockResolvedValue([2, 45_000]);
    const redis = createRedis({ evalScript });
    const storage = new RedisThrottlerStorage(redis);

    const record = await storage.increment('lua-key', 60_000, 5, 60_000, 'default');

    expect(evalScript).toHaveBeenCalledWith(
      expect.stringContaining('INCR'),
      ['throttle:lua-key'],
      [60_000],
    );
    expect(redis.incr).not.toHaveBeenCalled();
    expect(record).toEqual({
      totalHits: 2,
      timeToExpire: 45_000,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });
});
