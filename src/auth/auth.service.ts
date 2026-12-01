import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash, randomInt } from 'node:crypto';
import { AuthSessionService } from './auth-session.service';
import { UsersService } from '../users/users.service';
import { PrismaService } from '../database/prisma.service';
import { MailService } from '../mail/mail.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly authSession: AuthSessionService,
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
  ) {}

  async register(registerDto: RegisterDto) {
    const existingUser = await this.usersService.findByEmail(registerDto.email);
    if (existingUser) {
      throw new ConflictException('Email is already registered');
    }

    const passwordHash = await bcrypt.hash(registerDto.password, 12);
    let user: User;
    try {
      user = await this.usersService.create({
        email: registerDto.email,
        fullName: registerDto.fullName,
        passwordHash,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Email is already registered');
      }
      throw error;
    }

    return this.createAuthResponse(user);
  }

  async login(loginDto: LoginDto) {
    const user = await this.usersService.findByEmail(loginDto.email);

    if (!user) {
      throw new UnauthorizedException('Email or password is incorrect');
    }

    const passwordMatches = await bcrypt.compare(
      loginDto.password,
      user.passwordHash,
    );

    if (!passwordMatches) {
      throw new UnauthorizedException('Email or password is incorrect');
    }

    return this.createAuthResponse(user);
  }

  async logout(token: string, expiresAt: number) {
    await this.authSession.revokeToken(token, expiresAt);
  }

  async forgotPassword(
    dto: ForgotPasswordDto,
  ): Promise<{ message: string }> {
    const user = await this.usersService.findByEmail(dto.email);
    if (!user) {
      return {
        message:
          'If your email is registered in our system, you will receive a password reset code shortly.',
      };
    }

    let rawToken: string;
    let tokenHash: string;
    let attempts = 0;
    do {
      rawToken = randomInt(100000, 1000000).toString();
      tokenHash = createHash('sha256').update(rawToken).digest('hex');
      const existing = await this.prisma.passwordResetToken.findUnique({
        where: { tokenHash },
      });
      if (!existing) break;
      attempts++;
    } while (attempts < 5);

    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    await this.prisma.passwordResetToken.deleteMany({
      where: { email: user.email },
    });

    await this.prisma.passwordResetToken.create({
      data: {
        tokenHash,
        email: user.email,
        expiresAt,
      },
    });

    await this.mailService.sendPasswordResetEmail(user.email, rawToken);

    return {
      message:
        'If your email is registered in our system, you will receive a password reset code shortly.',
    };
  }

  async resetPassword(dto: ResetPasswordDto): Promise<{ message: string }> {
    const normalizedToken = dto.token.replace(/\s+|-/g, '').trim();
    const tokenHash = createHash('sha256').update(normalizedToken).digest('hex');

    const resetToken = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
    });

    if (!resetToken || resetToken.email !== dto.email) {
      throw new BadRequestException('Invalid or expired password reset token');
    }

    if (resetToken.expiresAt.getTime() < Date.now()) {
      await this.prisma.passwordResetToken
        .delete({ where: { tokenHash } })
        .catch(() => {});
      throw new BadRequestException(
        'Password reset token has expired. Please request a new one',
      );
    }

    const user = await this.usersService.findByEmail(dto.email);
    if (!user) {
      throw new BadRequestException('User not found');
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 12);
    await this.authSession.invalidateUserSessions(user.id, { passwordHash });

    await this.prisma.passwordResetToken
      .deleteMany({ where: { email: user.email } })
      .catch(() => {});

    return {
      message:
        'Password has been reset successfully. Please log in with your new password.',
    };
  }

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
  ): Promise<{ message: string; accessToken: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });
    if (!user) {
      throw new NotFoundException('Account no longer exists');
    }

    const passwordMatches = await bcrypt.compare(
      dto.currentPassword,
      user.passwordHash,
    );
    if (!passwordMatches) {
      throw new BadRequestException('Current password is incorrect');
    }

    if (dto.currentPassword === dto.newPassword) {
      throw new BadRequestException(
        'New password must be different from current password',
      );
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 12);
    const updated = await this.authSession.invalidateUserSessions(user.id, {
      passwordHash,
    });
    const accessToken = await this.authSession.issueAccessToken(updated);

    return {
      message: 'Password changed successfully',
      accessToken,
    };
  }

  async refresh(dto: RefreshTokenDto) {
    const user = await this.authSession.verifyRefreshToken(dto?.refreshToken);
    return this.createAuthResponse(user);
  }

  private async createAuthResponse(user: User) {
    const { accessToken, refreshToken } =
      await this.authSession.issueTokens(user);

    const {
      passwordHash: _passwordHash,
      authVersion: _authVersion,
      ...safeUser
    } = user;

    return {
      accessToken,
      refreshToken,
      user: safeUser,
    };
  }
}
