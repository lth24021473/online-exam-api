import { Injectable, Logger, Optional } from '@nestjs/common';
import { Role } from '@prisma/client';
import { RedisService } from '../redis/redis.service';

export interface CachedAuthUser {
  id: string;
  email: string;
  role: Role;
  authVersion: number;
  fullName: string;
  avatar: string | null;
  cover: string | null;
  workplace: string | null;
  currentResidence: string | null;
  createdAt: Date;
}

type SerializedAuthUser = Omit<CachedAuthUser, 'createdAt'> & {
  createdAt: string;
};

export const USER_AUTH_CACHE_TTL_SECONDS = 15 * 60;

/**
 * Cache-aside store for the authenticated user snapshot used by
 * JwtAuthGuard. Redis is optional: without it the guard falls back to
 * MongoDB on every request.
 */
@Injectable()
export class UserAuthCacheService {
  private readonly logger = new Logger(UserAuthCacheService.name);

  constructor(@Optional() private readonly redis?: RedisService) {}

  static key(userId: string): string {
    return `user:auth:${userId}`;
  }

  private getRedis(): RedisService | null {
    try {
      return this.redis?.isConfigured?.() === true ? this.redis : null;
    } catch {
      return null;
    }
  }

  async get(userId: string): Promise<CachedAuthUser | null> {
    const redis = this.getRedis();
    if (!redis) {
      return null;
    }

    try {
      const raw = await redis.get(UserAuthCacheService.key(userId));
      if (!raw) {
        return null;
      }
      return this.deserialize(userId, raw);
    } catch (error) {
      this.logger.warn(
        `User auth cache read failed for ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  async set(user: CachedAuthUser): Promise<void> {
    const redis = this.getRedis();
    if (!redis) {
      return;
    }

    try {
      const payload: SerializedAuthUser = {
        ...user,
        createdAt: user.createdAt.toISOString(),
      };
      await redis.set(
        UserAuthCacheService.key(user.id),
        JSON.stringify(payload),
        USER_AUTH_CACHE_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.warn(
        `User auth cache write failed for ${user.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Drop the snapshot immediately after a role change, password change or
   * account deletion so the next request reloads authoritative data.
   */
  async invalidate(userId: string): Promise<void> {
    const redis = this.getRedis();
    if (!redis) {
      return;
    }

    try {
      await redis.del(UserAuthCacheService.key(userId));
    } catch (error) {
      this.logger.warn(
        `User auth cache invalidation failed for ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private deserialize(userId: string, raw: string): CachedAuthUser | null {
    const parsed = JSON.parse(raw) as Partial<SerializedAuthUser>;
    if (
      parsed.id !== userId ||
      typeof parsed.email !== 'string' ||
      typeof parsed.fullName !== 'string' ||
      typeof parsed.authVersion !== 'number' ||
      !Object.values(Role).includes(parsed.role as Role) ||
      typeof parsed.createdAt !== 'string'
    ) {
      return null;
    }
    const createdAt = new Date(parsed.createdAt);
    if (Number.isNaN(createdAt.getTime())) {
      return null;
    }

    return {
      id: parsed.id,
      email: parsed.email,
      role: parsed.role as Role,
      authVersion: parsed.authVersion,
      fullName: parsed.fullName,
      avatar: parsed.avatar ?? null,
      cover: parsed.cover ?? null,
      workplace: parsed.workplace ?? null,
      currentResidence: parsed.currentResidence ?? null,
      createdAt,
    };
  }
}
