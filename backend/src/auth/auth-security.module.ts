import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { RolesGuard } from './roles.guard';
import { PrismaModule } from '../database/prisma.module';
import { JwtAuthGuard } from './jwt-auth.guard';
import { AuthSessionService } from './auth-session.service';

@Module({
  imports: [
    PrismaModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.getOrThrow<string>('JWT_SECRET'),
        signOptions: {
          expiresIn: Number(
            configService.get<string>('JWT_EXPIRES_IN') ?? 86400,
          ),
        },
      }),
    }),
  ],
  providers: [JwtAuthGuard, RolesGuard, AuthSessionService],
  exports: [
    JwtAuthGuard,
    RolesGuard,
    JwtModule,
    AuthSessionService,
    PrismaModule,
  ],
})
export class AuthSecurityModule {}
