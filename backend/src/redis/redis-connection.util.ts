import { ConfigService } from '@nestjs/config';

export interface ParsedRedisConnection {
  isConfigured: boolean;
  host: string;
  port: number;
  password?: string;
  db?: number;
  tls?: Record<string, never>;
  url?: string;
}

function readOptionalString(
  configService: ConfigService,
  key: string,
): string | undefined {
  const value = configService.get<unknown>(key);
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function readOptionalInt(
  configService: ConfigService,
  key: string,
): number | undefined {
  const value = configService.get<unknown>(key);
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^-?\d+$/.test(trimmed)) {
      return Number(trimmed);
    }
  }
  return undefined;
}

function parseUrlDb(pathname: string): number | undefined {
  const cleaned = pathname.replace(/^\/+/, '').trim();
  if (!cleaned) {
    return undefined;
  }
  if (/^\d+$/.test(cleaned)) {
    return Number(cleaned);
  }
  return undefined;
}

/**
 * Resolves Redis connection settings consistently for both RedisService and BullMQ.
 * Supports REDIS_URL (redis:// or rediss://) as well as discrete REDIS_HOST/PORT/PASSWORD/DB.
 */
export function parseRedisConnection(
  configService: ConfigService,
): ParsedRedisConnection {
  const redisUrl = readOptionalString(configService, 'REDIS_URL');
  const redisHost = readOptionalString(configService, 'REDIS_HOST');
  const redisPort = readOptionalInt(configService, 'REDIS_PORT');
  const redisPassword = readOptionalString(configService, 'REDIS_PASSWORD');
  const redisDb = readOptionalInt(configService, 'REDIS_DB');

  if (!redisUrl && !redisHost) {
    return {
      isConfigured: false,
      host: '127.0.0.1',
      port: redisPort ?? 6379,
      ...(redisPassword !== undefined ? { password: redisPassword } : {}),
      ...(redisDb !== undefined ? { db: redisDb } : {}),
    };
  }

  if (redisUrl) {
    try {
      const parsed = new URL(redisUrl);
      const isTls = parsed.protocol === 'rediss:';
      const urlPort = parsed.port ? Number(parsed.port) : 6379;
      const urlPassword = parsed.password
        ? decodeURIComponent(parsed.password)
        : undefined;
      const urlDb = parseUrlDb(parsed.pathname);

      const password = redisPassword ?? urlPassword;
      const db = redisDb ?? urlDb;

      return {
        isConfigured: true,
        host: parsed.hostname || '127.0.0.1',
        port: Number.isFinite(urlPort) && urlPort > 0 ? urlPort : 6379,
        ...(password !== undefined ? { password } : {}),
        ...(db !== undefined ? { db } : {}),
        ...(isTls ? { tls: {} } : {}),
        url: redisUrl,
      };
    } catch {
      // Fall back to discrete host/port settings if URL cannot be parsed
    }
  }

  return {
    isConfigured: true,
    host: redisHost ?? '127.0.0.1',
    port: redisPort ?? 6379,
    ...(redisPassword !== undefined ? { password: redisPassword } : {}),
    ...(redisDb !== undefined ? { db: redisDb } : {}),
  };
}
