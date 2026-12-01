import { Injectable, Logger, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { RedisService } from '../redis/redis.service';

export const REVOKED_TOKEN_KEY_PREFIX = 'revoked:';

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class TokenRevocationService {
  private readonly logger = new Logger(TokenRevocationService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  static key(tokenHash: string): string {
    return `${REVOKED_TOKEN_KEY_PREFIX}${tokenHash}`;
  }

  private hash(token: string) {
    return hashToken(token);
  }

  private getRedis(): RedisService | null {
    try {
      return this.redis?.isConfigured?.() === true ? this.redis : null;
    } catch {
      return null;
    }
  }

  /**
   * Fast path: revoked token hashes live in Redis and expire with the token
   * itself (EXAT), so the blacklist never grows past the JWT lifetime.
   * MongoDB remains the fallback when Redis is unconfigured or unreachable.
   */
  async isRevoked(token: string) {
    const tokenHash = this.hash(token);
    const redis = this.getRedis();

    if (redis) {
      try {
        const marker = await redis.get(
          TokenRevocationService.key(tokenHash),
        );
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

  async revoke(token: string, expiresAt: number) {
    const tokenHash = this.hash(token);
    const redis = this.getRedis();
    let storedInRedis = false;

    if (redis) {
      try {
        await redis.setWithExpiryAt(
          TokenRevocationService.key(tokenHash),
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
      // Redis already guarantees immediate revocation; keep logout working
      // during a database incident instead of returning a 500.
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
}
