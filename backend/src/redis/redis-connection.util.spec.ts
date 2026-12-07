import { ConfigService } from '@nestjs/config';
import { parseRedisConnection } from './redis-connection.util';

function createConfigService(values: Record<string, unknown>): ConfigService {
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
}

describe('parseRedisConnection', () => {
  it('returns isConfigured=false when neither REDIS_URL nor REDIS_HOST is set', () => {
    const conn = parseRedisConnection(createConfigService({}));
    expect(conn).toEqual({
      isConfigured: false,
      host: '127.0.0.1',
      port: 6379,
    });
  });

  it('parses redis:// REDIS_URL with host, port, password, and db', () => {
    const conn = parseRedisConnection(
      createConfigService({
        REDIS_URL: 'redis://:s3cr%23t@redis.internal:6380/2',
      }),
    );
    expect(conn).toEqual({
      isConfigured: true,
      host: 'redis.internal',
      port: 6380,
      password: 's3cr#t',
      db: 2,
      url: 'redis://:s3cr%23t@redis.internal:6380/2',
    });
  });

  it('parses rediss:// REDIS_URL with tls enabled and default port 6379', () => {
    const conn = parseRedisConnection(
      createConfigService({
        REDIS_URL: 'rediss://cache.prod.example',
      }),
    );
    expect(conn).toEqual({
      isConfigured: true,
      host: 'cache.prod.example',
      port: 6379,
      tls: {},
      url: 'rediss://cache.prod.example',
    });
  });

  it('allows explicit REDIS_PASSWORD and REDIS_DB to override REDIS_URL parts', () => {
    const conn = parseRedisConnection(
      createConfigService({
        REDIS_URL: 'redis://:oldpass@redis.internal:6381/1',
        REDIS_PASSWORD: 'newpass',
        REDIS_DB: 4,
      }),
    );
    expect(conn).toEqual({
      isConfigured: true,
      host: 'redis.internal',
      port: 6381,
      password: 'newpass',
      db: 4,
      url: 'redis://:oldpass@redis.internal:6381/1',
    });
  });

  it('parses discrete REDIS_HOST, REDIS_PORT, REDIS_PASSWORD, REDIS_DB', () => {
    const conn = parseRedisConnection(
      createConfigService({
        REDIS_HOST: '  10.0.0.5  ',
        REDIS_PORT: '6388',
        REDIS_PASSWORD: '  pw  ',
        REDIS_DB: '3',
      }),
    );
    expect(conn).toEqual({
      isConfigured: true,
      host: '10.0.0.5',
      port: 6388,
      password: 'pw',
      db: 3,
    });
  });
});
