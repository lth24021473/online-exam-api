import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { Role } from '@prisma/client';
import { TokenRevocationService } from './token-revocation.service';
import {
  CachedAuthUser,
  UserAuthCacheService,
} from './user-auth-cache.service';
import { PrismaService } from '../database/prisma.service';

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

export interface AuthenticatedRequest extends Request {
  user: AuthenticatedUser;
  auth: { token: string; sub: string; exp: number };
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly revocations: TokenRevocationService,
    private readonly prisma: PrismaService,
    @Optional()
    private readonly authCache?: UserAuthCacheService,
  ) {}

  /**
   * Cache-aside lookup: serve the user snapshot from Redis for 15 minutes,
   * otherwise reload it from MongoDB and warm the cache. Role/password
   * changes explicitly invalidate `user:auth:{userId}`.
   */
  private async loadUser(userId: string): Promise<CachedAuthUser | null> {
    const cached = await this.authCache?.get(userId);
    if (cached) {
      return cached;
    }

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
    await this.authCache?.set(snapshot);
    return snapshot;
  }

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const match = /^Bearer ([^\s]+)$/i.exec(
      request.headers.authorization ?? '',
    );
    if (!match) throw new UnauthorizedException('Bearer token is required');
    const token = match[1];
    let payload: {
      sub: string;
      exp: number;
      email: string;
      role: Role;
      authVersion?: number;
      tokenType?: string;
    };
    try {
      payload = await this.jwtService.verifyAsync(token, {
        algorithms: ['HS256'],
      });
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
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
    if (payload.tokenType === 'refresh') {
      throw new UnauthorizedException(
        'Refresh token cannot be used as access token',
      );
    }
    if (await this.revocations.isRevoked(token)) {
      throw new UnauthorizedException('Token has been revoked');
    }
    const user = await this.loadUser(payload.sub);
    if (!user) {
      throw new UnauthorizedException('Account no longer exists');
    }
    // Legacy accounts/tokens start at version zero. Once permissions change,
    // every earlier session stays invalid, even if the old role is restored.
    if (
      user.role !== payload.role ||
      (user.authVersion ?? 0) !== (payload.authVersion ?? 0)
    ) {
      throw new UnauthorizedException(
        'Account permissions have changed. Please sign in again',
      );
    }
    request.auth = { token, sub: payload.sub, exp: payload.exp };
    request.user = {
      id: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      avatar: user.avatar,
      cover: user.cover,
      workplace: user.workplace,
      currentResidence: user.currentResidence,
      createdAt: user.createdAt,
    };
    return true;
  }
}
