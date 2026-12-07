import { createHash } from 'node:crypto';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis, { RedisOptions } from 'ioredis';
import { parseRedisConnection } from './redis-connection.util';

const DEFAULT_CONNECT_TIMEOUT_MS = 1000;
const DEFAULT_PING_TIMEOUT_MS = 1500;
const DEFAULT_QUIT_TIMEOUT_MS = 1000;

/**
 * Type-safe wrapper around the shared ioredis connection.
 *
 * Redis stays optional: when neither REDIS_URL nor REDIS_HOST is configured
 * (and no client is injected) every operation fails fast with a clear error so
 * callers can fall back to MongoDB instead of taking the whole process down.
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis | null;
  private readonly scriptShas = new Map<string, string>();
  private connectPromise: Promise<void> | null = null;

  constructor(
    private readonly configService: ConfigService,
    @Optional() customClient?: Redis,
  ) {
    if (customClient) {
      this.client = customClient;
      this.attachErrorListener(customClient);
      return;
    }

    const connection = parseRedisConnection(this.configService);

    if (!connection.isConfigured) {
      this.client = null;
      this.logger.warn(
        'Redis is not configured (neither REDIS_URL nor REDIS_HOST is set); Redis-backed features will fall back or report down',
      );
      return;
    }

    const commonOptions: RedisOptions = {
      lazyConnect: true,
      connectTimeout: DEFAULT_CONNECT_TIMEOUT_MS,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    };

    if (connection.url) {
      this.client = new Redis(connection.url, {
        ...commonOptions,
        ...(connection.password !== undefined
          ? { password: connection.password }
          : {}),
        ...(connection.db !== undefined ? { db: connection.db } : {}),
      });
    } else {
      this.client = new Redis({
        ...commonOptions,
        host: connection.host,
        port: connection.port,
        ...(connection.password !== undefined
          ? { password: connection.password }
          : {}),
        ...(connection.db !== undefined ? { db: connection.db } : {}),
      });
    }

    this.attachErrorListener(this.client);
  }

  private attachErrorListener(client: Redis): void {
    client.on('error', (error: Error) => {
      this.logger.warn(`Redis client error: ${error.message}`);
    });
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  getClient(): Redis | null {
    return this.client;
  }

  async onModuleInit(): Promise<void> {
    if (!this.client) {
      return;
    }
    try {
      if (this.client.status === 'wait') {
        await this.client.connect();
        this.logger.log('Redis client connected successfully');
      }
    } catch (error) {
      this.logger.warn(
        `Redis connection could not be established on startup: ${
          error instanceof Error ? error.message : String(error)
        }. Operations will retry on demand.`,
      );
    }
  }

  private requireClient(): Redis {
    if (!this.client) {
      throw new Error('Redis is not configured');
    }
    return this.client;
  }

  private async ensureConnected(client: Redis): Promise<void> {
    if (client.status === 'ready') {
      return;
    }

    if (this.connectPromise) {
      await this.connectPromise;
      return;
    }

    if (
      client.status === 'wait' ||
      client.status === 'end' ||
      client.status === 'close' ||
      client.status === 'reconnecting'
    ) {
      this.connectPromise = client.connect().finally(() => {
        this.connectPromise = null;
      });
      await this.connectPromise;
    }
  }

  // ----------------------------------------------------
  // Basic cache operations
  // ----------------------------------------------------

  async get(key: string): Promise<string | null> {
    return this.requireClient().get(key);
  }

  async mget(keys: string[]): Promise<Array<string | null>> {
    if (keys.length === 0) {
      return [];
    }
    return this.requireClient().mget(...keys);
  }

  async set(
    key: string,
    value: string,
    ttlSeconds?: number,
  ): Promise<'OK' | null> {
    const client = this.requireClient();
    if (ttlSeconds && ttlSeconds > 0) {
      return client.set(key, value, 'EX', ttlSeconds);
    }
    return client.set(key, value);
  }

  async del(key: string | string[]): Promise<number> {
    const client = this.requireClient();
    if (Array.isArray(key)) {
      if (key.length === 0) return 0;
      return client.del(...key);
    }
    return client.del(key);
  }

  async setWithExpiryAt(
    key: string,
    value: string,
    timestampSeconds: number,
  ): Promise<'OK' | null> {
    return this.requireClient().set(key, value, 'EXAT', timestampSeconds);
  }

  // ----------------------------------------------------
  // Hash operations (write-behind buffer)
  // ----------------------------------------------------

  async hset(
    key: string,
    fieldOrData: string | Record<string, string>,
    value?: string,
  ): Promise<number> {
    const client = this.requireClient();
    if (typeof fieldOrData === 'string') {
      return client.hset(key, fieldOrData, value ?? '');
    }
    return client.hset(key, fieldOrData);
  }

  async hget(key: string, field: string): Promise<string | null> {
    return this.requireClient().hget(key, field);
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    return this.requireClient().hgetall(key);
  }

  async hdel(key: string, ...fields: string[]): Promise<number> {
    if (fields.length === 0) return 0;
    return this.requireClient().hdel(key, ...fields);
  }

  async hlen(key: string): Promise<number> {
    return this.requireClient().hlen(key);
  }

  // ----------------------------------------------------
  // Key expiration & diagnostics
  // ----------------------------------------------------

  async expire(key: string, seconds: number): Promise<number> {
    return this.requireClient().expire(key, seconds);
  }

  async incr(key: string): Promise<number> {
    return this.requireClient().incr(key);
  }

  async pexpire(key: string, milliseconds: number): Promise<number> {
    return this.requireClient().pexpire(key, milliseconds);
  }

  async pttl(key: string): Promise<number> {
    return this.requireClient().pttl(key);
  }

  /**
   * Executes a Lua script in a single round-trip via EVALSHA, falling back
   * to EVAL automatically if Redis has not yet cached the script (NOSCRIPT).
   */
  async evalScript(
    script: string,
    keys: string[],
    args: Array<string | number>,
  ): Promise<unknown> {
    const client = this.requireClient();
    let sha = this.scriptShas.get(script);
    if (!sha) {
      sha = createHash('sha1').update(script).digest('hex');
      this.scriptShas.set(script, sha);
    }

    try {
      return await client.evalsha(sha, keys.length, ...keys, ...args);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('NOSCRIPT')) {
        throw error;
      }
      return client.eval(script, keys.length, ...keys, ...args);
    }
  }

  async ttl(key: string): Promise<number> {
    return this.requireClient().ttl(key);
  }

  async exists(key: string): Promise<number> {
    return this.requireClient().exists(key);
  }

  async ping(timeoutMs = DEFAULT_PING_TIMEOUT_MS): Promise<string> {
    const client = this.requireClient();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const pingPromise = (async () => {
      await this.ensureConnected(client);
      return client.ping();
    })();
    void pingPromise.catch(() => undefined);

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Redis ping timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
    });

    try {
      return await Promise.race([pingPromise, timeoutPromise]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.client) {
      return;
    }

    const client = this.client;
    if (client.status === 'wait' || client.status === 'end') {
      client.disconnect();
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const quitPromise = client.quit().then(() => undefined);
      void quitPromise.catch(() => undefined);

      const timeoutPromise = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          client.disconnect();
          resolve();
        }, DEFAULT_QUIT_TIMEOUT_MS);
        timer.unref?.();
      });

      await Promise.race([quitPromise, timeoutPromise]);
    } catch {
      client.disconnect();
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
