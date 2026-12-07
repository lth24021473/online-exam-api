import { Injectable, Logger, Optional } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { RedisService } from '../../redis/redis.service';

export interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

interface MemoryCounter {
  totalHits: number;
  expiresAt: number;
  blockedUntil: number;
}

const THROTTLE_LUA_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  return { current, tonumber(ARGV[1]) }
end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return { current, pttl }
`.trim();

/**
 * Gatekeeper-style throttler storage shared across API replicas.
 *
 * Counters are INCR-ed in Redis and given a TTL on first use, so several
 * instances agree on the same quota. When Redis is unavailable the storage
 * degrades to a process-local counter rather than failing the request.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly memory = new Map<string, MemoryCounter>();

  constructor(@Optional() private readonly redis?: RedisService) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    _throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const redis = this.getRedis();
    if (redis) {
      try {
        return await this.incrementRedis(
          redis,
          key,
          ttl,
          limit,
          blockDuration,
        );
      } catch (error) {
        this.logger.warn(
          `Redis throttler increment failed, using in-process counter: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return this.incrementMemory(key, ttl, limit, blockDuration);
  }

  private getRedis(): RedisService | null {
    try {
      return this.redis?.isConfigured?.() === true ? this.redis : null;
    } catch {
      return null;
    }
  }

  private async incrementRedis(
    redis: RedisService,
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
  ): Promise<ThrottlerStorageRecord> {
    const redisKey = `throttle:${key}`;
    let totalHits: number;
    let timeToExpire: number;

    if (typeof redis.evalScript === 'function') {
      const result = (await redis.evalScript(
        THROTTLE_LUA_SCRIPT,
        [redisKey],
        [ttl],
      )) as [number | string, number | string];
      totalHits = Number(result[0]);
      const pttl = Number(result[1]);
      timeToExpire = Number.isFinite(pttl) && pttl > 0 ? pttl : ttl;
    } else {
      totalHits = await redis.incr(redisKey);
      if (totalHits === 1) {
        await redis.pexpire(redisKey, ttl);
      }

      const pttl = await redis.pttl(redisKey);
      timeToExpire = pttl > 0 ? pttl : ttl;
    }

    const isBlocked = totalHits > limit;

    return {
      totalHits,
      timeToExpire,
      isBlocked,
      timeToBlockExpire: isBlocked
        ? Math.max(timeToExpire, blockDuration)
        : 0,
    };
  }

  private incrementMemory(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
  ): ThrottlerStorageRecord {
    const now = Date.now();
    const record =
      this.memory.get(key) ??
      ({
        totalHits: 0,
        expiresAt: now + ttl,
        blockedUntil: 0,
      } satisfies MemoryCounter);

    if (now >= record.expiresAt) {
      record.totalHits = 0;
      record.expiresAt = now + ttl;
      record.blockedUntil = 0;
    }

    const wasBlocked = now < record.blockedUntil;
    if (!wasBlocked) {
      record.totalHits += 1;
    }
    if (!wasBlocked && record.totalHits > limit) {
      record.blockedUntil = now + blockDuration;
    }

    this.memory.set(key, record);
    this.evictExpired(now);

    return {
      totalHits: record.totalHits,
      timeToExpire: Math.max(0, record.expiresAt - now),
      isBlocked: now < record.blockedUntil,
      timeToBlockExpire: Math.max(0, record.blockedUntil - now),
    };
  }

  private evictExpired(now: number): void {
    for (const [key, record] of this.memory) {
      if (record.expiresAt <= now && record.blockedUntil <= now) {
        this.memory.delete(key);
      }
    }
  }
}
