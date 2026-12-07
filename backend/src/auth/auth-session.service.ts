import {
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role, User } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { RedisService } from '../redis/redis.service';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
export const USER_AUTH_CACHE_TTL_SECONDS = 15 * 60;
export const REVOKED_TOKEN_KEY_PREFIX = 'revoked:';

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

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: Role;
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

interface VerifiedTokenClaims {
  sub: string;
  exp: number;
  email: string;
  role: Role;
  authVersion?: number;
  tokenType?: string;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthSessionService {
  private readonly logger = new Logger(AuthSessionService.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  static revokedKey(tokenHash: string): string {
    return `${REVOKED_TOKEN_KEY_PREFIX}${tokenHash}`;
  }

  static userCacheKey(userId: string): string {
    return `user:auth:${userId}`;
  }

  private getRedis(): RedisService | null {
    try {
      return this.redis?.isConfigured?.() === true ? this.redis : null;
    } catch {
      return null;
    }
  }

  async isTokenRevoked(token: string): Promise<boolean> {
    const tokenHash = hashToken(token);
    const redis = this.getRedis();

    if (redis) {
      try {
        const marker = await redis.get(AuthSessionService.revokedKey(tokenHash));
        return marker !== null;
      } catch (error) {
        this.logger.warn(
          `Redis revocation lookup failed, falling back to MongoDB: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    return (
      (await this.prisma.revokedToken.findUnique({
        where: { tokenHash },
      })) !== null
    );
  }

  async revokeToken(token: string, expiresAt: number): Promise<void> {
    const tokenHash = hashToken(token);
    const redis = this.getRedis();
    let storedInRedis = false;

    if (redis) {
      try {
        await redis.setWithExpiryAt(
          AuthSessionService.revokedKey(tokenHash),
          '1',
          expiresAt,
        );
        storedInRedis = true;
      } catch (error) {
        this.logger.warn(
          `Redis revocation write failed, relying on MongoDB: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    try {
      await this.prisma.revokedToken.upsert({
        where: { tokenHash },
        create: { tokenHash, expiresAt: new Date(expiresAt * 1000) },
        update: {},
      });
    } catch (error) {
      if (!storedInRedis) {
        throw error;
      }
      this.logger.warn(
        `MongoDB revocation backup failed (Redis marker is active): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async getCachedUser(userId: string): Promise<CachedAuthUser | null> {
    const redis = this.getRedis();
    if (!redis) {
      return null;
    }

    try {
      const raw = await redis.get(AuthSessionService.userCacheKey(userId));
      if (!raw) {
        return null;
      }
      return this.deserializeCachedUser(userId, raw);
    } catch (error) {
      this.logger.warn(
        `User auth cache read failed for ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  async cacheUser(user: CachedAuthUser): Promise<void> {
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
        AuthSessionService.userCacheKey(user.id),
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

  async invalidateCachedUser(userId: string): Promise<void> {
    const redis = this.getRedis();
    if (!redis) {
      return;
    }

    try {
      await redis.del(AuthSessionService.userCacheKey(userId));
    } catch (error) {
      this.logger.warn(
        `User auth cache invalidation failed for ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async issueAccessToken(user: User): Promise<string> {
    const accessToken = await this.jwtService.signAsync(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
        authVersion: user.authVersion ?? 0,
        tokenType: 'access',
        jti: randomUUID(),
      },
      { expiresIn: ACCESS_TOKEN_TTL_SECONDS },
    );
    await this.cacheUser(this.toCachedSnapshot(user));
    return accessToken;
  }

  async issueTokens(
    user: User,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const baseClaims = {
      sub: user.id,
      email: user.email,
      role: user.role,
      authVersion: user.authVersion ?? 0,
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(
        { ...baseClaims, tokenType: 'access', jti: randomUUID() },
        { expiresIn: ACCESS_TOKEN_TTL_SECONDS },
      ),
      this.jwtService.signAsync(
        { ...baseClaims, tokenType: 'refresh', jti: randomUUID() },
        { expiresIn: REFRESH_TOKEN_TTL_SECONDS },
      ),
    ]);

    await this.cacheUser(this.toCachedSnapshot(user));
    return { accessToken, refreshToken };
  }

  async verifyAccessToken(token: string): Promise<{
    user: AuthenticatedUser;
    auth: { token: string; sub: string; exp: number };
  }> {
    const payload = await this.verifyJwtClaims(
      token,
      'Invalid or expired token',
    );

    if (payload.tokenType === 'refresh') {
      throw new UnauthorizedException(
        'Refresh token cannot be used as access token',
      );
    }

    const { revoked, cachedUser } = await this.readVerifyState(
      token,
      payload.sub,
    );
    if (revoked) {
      throw new UnauthorizedException('Token has been revoked');
    }

    const user = cachedUser ?? (await this.loadUserSnapshotFromDb(payload.sub));
    if (!user) {
      throw new UnauthorizedException('Account no longer exists');
    }
    if (
      user.role !== payload.role ||
      (user.authVersion ?? 0) !== (payload.authVersion ?? 0)
    ) {
      throw new UnauthorizedException(
        'Account permissions have changed. Please sign in again',
      );
    }

    return {
      auth: { token, sub: payload.sub, exp: payload.exp },
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        fullName: user.fullName,
        avatar: user.avatar,
        cover: user.cover,
        workplace: user.workplace,
        currentResidence: user.currentResidence,
        createdAt: user.createdAt,
      },
    };
  }

  async verifyRefreshToken(refreshToken: string): Promise<User> {
    if (!refreshToken || typeof refreshToken !== 'string') {
      throw new UnauthorizedException('Refresh token is required');
    }

    const payload = await this.verifyJwtClaims(
      refreshToken,
      'Invalid or expired refresh token',
    );

    if (payload.tokenType !== 'refresh') {
      throw new UnauthorizedException('Invalid refresh token');
    }
    if (await this.isTokenRevoked(refreshToken)) {
      throw new UnauthorizedException('Refresh token has been revoked');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
    });
    if (!user) {
      throw new UnauthorizedException('Account no longer exists');
    }
    if (
      user.role !== payload.role ||
      (user.authVersion ?? 0) !== (payload.authVersion ?? 0)
    ) {
      throw new UnauthorizedException(
        'Account permissions have changed. Please sign in again',
      );
    }

    return user;
  }

  async invalidateUserSessions(
    userId: string,
    extraUpdateData: Record<string, unknown> = {},
  ): Promise<User> {
    await this.ensureAuthVersionInitialized(userId);
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...extraUpdateData,
        authVersion: { increment: 1 },
      },
    });
    await this.invalidateCachedUser(userId);
    return updated;
  }

  async updateUserRoleAndBumpVersion(
    userId: string,
    role: Role,
  ): Promise<void> {
    await this.ensureAuthVersionInitialized(userId);
    await this.prisma.user.updateMany({
      where: { id: userId, role: { not: role } },
      data: { role, authVersion: { increment: 1 } },
    });
    await this.invalidateCachedUser(userId);
  }

  private async ensureAuthVersionInitialized(userId: string): Promise<void> {
    await this.prisma.user.updateMany({
      where: {
        id: userId,
        OR: [{ authVersion: { isSet: false } }, { authVersion: null }],
      },
      data: { authVersion: 0 },
    });
  }

  private async verifyJwtClaims(
    token: string,
    failureMessage: string,
  ): Promise<VerifiedTokenClaims> {
    try {
      const payload = await this.jwtService.verifyAsync<VerifiedTokenClaims>(
        token,
        { algorithms: ['HS256'] },
      );
      if (
        typeof payload.sub !== 'string' ||
        !/^[a-f\d]{24}$/i.test(payload.sub) ||
        typeof payload.email !== 'string' ||
        !payload.email ||
        !Object.values(Role).includes(payload.role) ||
        !Number.isFinite(payload.exp) ||
        (payload.authVersion !== undefined &&
          (!Number.isSafeInteger(payload.authVersion) ||
            payload.authVersion < 0))
      ) {
        throw new Error('Invalid token claims');
      }
      return payload;
    } catch {
      throw new UnauthorizedException(failureMessage);
    }
  }

  private async readVerifyState(
    token: string,
    userId: string,
  ): Promise<{ revoked: boolean; cachedUser: CachedAuthUser | null }> {
    const tokenHash = hashToken(token);
    const redis = this.getRedis();

    if (redis && typeof redis.mget === 'function') {
      try {
        const [revokedMarker, rawUser] = await redis.mget([
          AuthSessionService.revokedKey(tokenHash),
          AuthSessionService.userCacheKey(userId),
        ]);
        if (revokedMarker !== null && revokedMarker !== undefined) {
          return { revoked: true, cachedUser: null };
        }
        let cachedUser: CachedAuthUser | null = null;
        if (rawUser) {
          try {
            cachedUser = this.deserializeCachedUser(userId, rawUser);
          } catch (error) {
            this.logger.warn(
              `User auth cache parse failed for ${userId}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
        return { revoked: false, cachedUser };
      } catch (error) {
        this.logger.warn(
          `Redis MGET auth check failed, falling back: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    if (await this.isTokenRevoked(token)) {
      return { revoked: true, cachedUser: null };
    }
    const cachedUser = await this.getCachedUser(userId);
    return { revoked: false, cachedUser };
  }

  private async loadUserSnapshotFromDb(
    userId: string,
  ): Promise<CachedAuthUser | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        role: true,
        authVersion: true,
        fullName: true,
        avatar: true,
        cover: true,
        workplace: true,
        currentResidence: true,
        createdAt: true,
      },
    });
    if (!user) {
      return null;
    }

    const snapshot: CachedAuthUser = {
      ...user,
      authVersion: user.authVersion ?? 0,
    };
    await this.cacheUser(snapshot);
    return snapshot;
  }

  private toCachedSnapshot(user: User): CachedAuthUser {
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      authVersion: user.authVersion ?? 0,
      fullName: user.fullName,
      avatar: user.avatar,
      cover: user.cover,
      workplace: user.workplace,
      currentResidence: user.currentResidence,
      createdAt: user.createdAt,
    };
  }

  private deserializeCachedUser(
    userId: string,
    raw: string,
  ): CachedAuthUser | null {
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
