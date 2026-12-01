import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  AuthSessionService,
  AuthenticatedUser,
} from './auth-session.service';

export type { AuthenticatedUser };

export interface AuthenticatedRequest extends Request {
  user: AuthenticatedUser;
  auth: { token: string; sub: string; exp: number };
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly authSession: AuthSessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const match = /^Bearer ([^\s]+)$/i.exec(
      request.headers.authorization ?? '',
    );
    if (!match) {
      throw new UnauthorizedException('Bearer token is required');
    }

    const { user, auth } = await this.authSession.verifyAccessToken(match[1]);
    request.auth = auth;
    request.user = user;
    return true;
  }
}
