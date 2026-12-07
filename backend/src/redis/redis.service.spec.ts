import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type Redis from 'ioredis';
import { RedisModule } from './redis.module';
import { RedisService } from './redis.service';

interface MockRedisInstance extends EventEmitter {
  status: string;
  connect: jest.Mock<Promise<void>, []>;
  ping: jest.Mock<Promise<string>, []>;
  quit: jest.Mock<Promise<string>, []>;
  disconnect: jest.Mock<void, []>;
}

const mockRedisConstructor = jest.fn();
let nextMockClientFactory: (() => MockRedisInstance) | null = null;

function createMockRedisClient(
  overrides: Partial<Pick<MockRedisInstance, 'status'>> = {},
): MockRedisInstance {
  const emitter = new EventEmitter() as MockRedisInstance;
  emitter.status = overrides.status ?? 'wait';
  emitter.connect = jest.fn(async () => {
    emitter.status = 'ready';
  });
  emitter.ping = jest.fn(async () => 'PONG');
  emitter.quit = jest.fn(async () => {
    emitter.status = 'end';
    return 'OK';
  });
  emitter.disconnect = jest.fn(() => {
    emitter.status = 'end';
  });
  return emitter;
}

jest.mock('ioredis', () => {
  const MockRedis = jest.fn((...args: unknown[]) => {
    mockRedisConstructor(...args);
    return nextMockClientFactory
      ? nextMockClientFactory()
      : createMockRedisClient();
  });

  return {
    __esModule: true,
    default: MockRedis,
    Redis: MockRedis,
  };
});

describe('RedisService', () => {
  const createConfigService = (
    values: Record<string, unknown>,
  ): ConfigService =>
    ({
      get: jest.fn((key: string) => values[key]),
    }) as unknown as ConfigService;

  beforeEach(() => {
    mockRedisConstructor.mockClear();
    nextMockClientFactory = null;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  describe('RedisModule DI compilation', () => {
    it('compiles cleanly and provides RedisService when Redis is unconfigured', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            ignoreEnvFile: true,
            load: [() => ({})],
          }),
          RedisModule,
        ],
      }).compile();

      const service = moduleRef.get(RedisService);
      expect(service).toBeInstanceOf(RedisService);
      expect(service.isConfigured()).toBe(false);
      expect(mockRedisConstructor).not.toHaveBeenCalled();

      await moduleRef.close();
    });
  });

  describe('unconfigured Redis', () => {
    it('keeps client null without defaulting to localhost when neither REDIS_URL nor REDIS_HOST is set', async () => {
      const service = new RedisService(createConfigService({}));

      expect(service.isConfigured()).toBe(false);
      expect(service.getClient()).toBeNull();
      expect(mockRedisConstructor).not.toHaveBeenCalled();
      await expect(service.ping()).rejects.toThrow('Redis is not configured');
      await expect(service.onModuleDestroy()).resolves.toBeUndefined();
    });

    it('treats whitespace-only REDIS_URL and REDIS_HOST as unconfigured', async () => {
      const service = new RedisService(
        createConfigService({
          REDIS_URL: '   ',
          REDIS_HOST: '  ',
        }),
      );

      expect(service.isConfigured()).toBe(false);
      expect(mockRedisConstructor).not.toHaveBeenCalled();
      await expect(service.ping()).rejects.toThrow('Redis is not configured');
    });

    it('rejects cache operations with a clear error when Redis is not configured', async () => {
      const service = new RedisService(createConfigService({}));

      await expect(service.get('key')).rejects.toThrow('Redis is not configured');
      await expect(service.set('key', 'value')).rejects.toThrow(
        'Redis is not configured',
      );
      await expect(service.hgetall('hash')).rejects.toThrow(
        'Redis is not configured',
      );
    });
  });

  describe('initialization options and error handling', () => {
    it('initializes ioredis with REDIS_URL and lazy non-blocking options', () => {
      const client = createMockRedisClient();
      nextMockClientFactory = () => client;

      const service = new RedisService(
        createConfigService({
          REDIS_URL: '  redis://:secret@redis.internal:6379/1  ',
        }),
      );

      expect(service.isConfigured()).toBe(true);
      expect(mockRedisConstructor).toHaveBeenCalledTimes(1);
      const [urlArg, optionsArg] = mockRedisConstructor.mock.calls[0] as [
        string,
        Record<string, unknown>,
      ];
      expect(urlArg).toBe('redis://:secret@redis.internal:6379/1');
      expect(optionsArg).toMatchObject({
        lazyConnect: true,
        connectTimeout: 1000,
        maxRetriesPerRequest: 0,
        enableOfflineQueue: false,
      });
      expect(typeof optionsArg.retryStrategy).toBe('function');
      expect((optionsArg.retryStrategy as () => null)()).toBeNull();
      expect(client.connect).not.toHaveBeenCalled();
      expect(client.ping).not.toHaveBeenCalled();
      expect(client.listenerCount('error')).toBeGreaterThanOrEqual(1);
    });

    it('initializes ioredis with REDIS_HOST and defaults port to 6379 when REDIS_PORT is omitted', () => {
      const client = createMockRedisClient();
      nextMockClientFactory = () => client;

      new RedisService(
        createConfigService({
          REDIS_HOST: '  cache.local  ',
        }),
      );

      expect(mockRedisConstructor).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'cache.local',
          port: 6379,
          lazyConnect: true,
          connectTimeout: 1000,
          maxRetriesPerRequest: 0,
          enableOfflineQueue: false,
        }),
      );
    });

    it('passes explicit REDIS_PORT, REDIS_PASSWORD, and REDIS_DB when configured with REDIS_HOST', () => {
      const client = createMockRedisClient();
      nextMockClientFactory = () => client;

      new RedisService(
        createConfigService({
          REDIS_HOST: 'cache.local',
          REDIS_PORT: '6380',
          REDIS_PASSWORD: '  pw  ',
          REDIS_DB: 2,
        }),
      );

      expect(mockRedisConstructor).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'cache.local',
          port: 6380,
          password: 'pw',
          db: 2,
        }),
      );
    });

    it('attaches an error listener so Redis error events log a warning instead of crashing', () => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const client = createMockRedisClient();
      nextMockClientFactory = () => client;

      new RedisService(
        createConfigService({
          REDIS_HOST: 'localhost',
        }),
      );

      expect(() =>
        client.emit('error', new Error('connect ECONNREFUSED 127.0.0.1:6379')),
      ).not.toThrow();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('connect ECONNREFUSED'),
      );
    });

    it('connects to Redis on module init if status is wait', async () => {
      const client = createMockRedisClient({ status: 'wait' });
      nextMockClientFactory = () => client;
      const service = new RedisService(
        createConfigService({ REDIS_HOST: 'localhost' }),
      );

      await service.onModuleInit();

      expect(client.connect).toHaveBeenCalled();
    });

    it('handles a connection error on startup without throwing an unhandled exception', async () => {
      const client = createMockRedisClient({ status: 'wait' });
      client.connect.mockRejectedValue(new Error('Connection refused'));
      nextMockClientFactory = () => client;
      const service = new RedisService(
        createConfigService({ REDIS_HOST: 'localhost' }),
      );

      await expect(service.onModuleInit()).resolves.toBeUndefined();
    });
  });

  describe('ping', () => {
    it('connects first when client status is wait (lazyConnect + enableOfflineQueue=false) and returns PONG', async () => {
      const client = createMockRedisClient({ status: 'wait' });
      const callOrder: string[] = [];
      client.connect.mockImplementation(async () => {
        callOrder.push('connect');
        client.status = 'ready';
      });
      client.ping.mockImplementation(async () => {
        callOrder.push('ping');
        return 'PONG';
      });
      nextMockClientFactory = () => client;

      const service = new RedisService(
        createConfigService({ REDIS_HOST: 'localhost' }),
      );

      const response = await service.ping();

      expect(response).toBe('PONG');
      expect(callOrder).toEqual(['connect', 'ping']);
    });

    it('calls ping directly without reconnecting when client status is already ready', async () => {
      const client = createMockRedisClient({ status: 'ready' });
      nextMockClientFactory = () => client;

      const service = new RedisService(
        createConfigService({ REDIS_HOST: 'localhost' }),
      );

      const response = await service.ping();

      expect(response).toBe('PONG');
      expect(client.connect).not.toHaveBeenCalled();
      expect(client.ping).toHaveBeenCalledTimes(1);
    });

    it('reconnects when client status is end after a prior failed connection', async () => {
      const client = createMockRedisClient({ status: 'end' });
      nextMockClientFactory = () => client;

      const service = new RedisService(
        createConfigService({ REDIS_HOST: 'localhost' }),
      );

      const response = await service.ping();

      expect(response).toBe('PONG');
      expect(client.connect).toHaveBeenCalledTimes(1);
      expect(client.ping).toHaveBeenCalledTimes(1);
    });

    it('shares a single in-flight connect() promise across concurrent ping() calls', async () => {
      const client = createMockRedisClient({ status: 'wait' });
      let resolveConnect!: () => void;
      client.connect.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveConnect = () => {
              client.status = 'ready';
              resolve();
            };
          }),
      );
      nextMockClientFactory = () => client;

      const service = new RedisService(
        createConfigService({ REDIS_HOST: 'localhost' }),
      );

      const p1 = service.ping();
      const p2 = service.ping();

      expect(client.connect).toHaveBeenCalledTimes(1);
      resolveConnect();

      await expect(Promise.all([p1, p2])).resolves.toEqual(['PONG', 'PONG']);
      expect(client.ping).toHaveBeenCalledTimes(2);
    });

    it('rejects when client.connect() or client.ping() fails', async () => {
      const client = createMockRedisClient({ status: 'wait' });
      client.connect.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      nextMockClientFactory = () => client;

      const service = new RedisService(
        createConfigService({ REDIS_HOST: 'localhost' }),
      );

      await expect(service.ping()).rejects.toThrow('ECONNREFUSED');

      client.status = 'ready';
      client.ping.mockRejectedValueOnce(new Error('Connection closed'));
      await expect(service.ping()).rejects.toThrow('Connection closed');
    });

    it('rejects with timeout error when ping hangs beyond timeoutMs', async () => {
      jest.useFakeTimers();
      const client = createMockRedisClient({ status: 'ready' });
      client.ping.mockImplementation(
        () => new Promise<string>(() => undefined),
      );
      nextMockClientFactory = () => client;

      const service = new RedisService(
        createConfigService({ REDIS_HOST: 'localhost' }),
      );

      const pingPromise = service.ping(250);
      const assertion = expect(pingPromise).rejects.toThrow(
        'Redis ping timed out after 250ms',
      );
      await jest.advanceTimersByTimeAsync(250);
      await assertion;
    });
  });

  describe('onModuleDestroy', () => {
    it('calls disconnect() without calling quit() when status is wait or end', async () => {
      const waitClient = createMockRedisClient({ status: 'wait' });
      nextMockClientFactory = () => waitClient;
      const waitService = new RedisService(
        createConfigService({ REDIS_HOST: 'localhost' }),
      );

      await waitService.onModuleDestroy();
      expect(waitClient.disconnect).toHaveBeenCalledTimes(1);
      expect(waitClient.quit).not.toHaveBeenCalled();

      const endClient = createMockRedisClient({ status: 'end' });
      nextMockClientFactory = () => endClient;
      const endService = new RedisService(
        createConfigService({ REDIS_HOST: 'localhost' }),
      );

      await endService.onModuleDestroy();
      expect(endClient.disconnect).toHaveBeenCalledTimes(1);
      expect(endClient.quit).not.toHaveBeenCalled();
    });

    it('calls quit() when client is active', async () => {
      const client = createMockRedisClient({ status: 'ready' });
      nextMockClientFactory = () => client;
      const service = new RedisService(
        createConfigService({ REDIS_HOST: 'localhost' }),
      );

      await service.onModuleDestroy();
      expect(client.quit).toHaveBeenCalledTimes(1);
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('falls back to disconnect() if quit() times out', async () => {
      jest.useFakeTimers();
      const client = createMockRedisClient({ status: 'ready' });
      client.quit.mockImplementation(() => new Promise<string>(() => undefined));
      nextMockClientFactory = () => client;

      const service = new RedisService(
        createConfigService({ REDIS_HOST: 'localhost' }),
      );

      const destroyPromise = service.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(1000);
      await destroyPromise;

      expect(client.quit).toHaveBeenCalledTimes(1);
      expect(client.disconnect).toHaveBeenCalledTimes(1);
    });
  });
});

describe('RedisService (delegation)', () => {
  let service: RedisService;
  let mockClient: jest.Mocked<Partial<Redis>>;
  let configService: { get: jest.Mock };

  beforeEach(() => {
    mockClient = {
      status: 'wait',
      connect: jest.fn().mockResolvedValue(undefined as any),
      quit: jest.fn().mockResolvedValue('OK' as any),
      disconnect: jest.fn(),
      get: jest.fn(),
      set: jest.fn(),
      del: jest.fn(),
      hset: jest.fn(),
      hget: jest.fn(),
      hgetall: jest.fn(),
      hdel: jest.fn(),
      hlen: jest.fn(),
      expire: jest.fn(),
      incr: jest.fn(),
      pexpire: jest.fn(),
      pttl: jest.fn(),
      ttl: jest.fn(),
      exists: jest.fn(),
      ping: jest.fn(),
      on: jest.fn(),
    };

    configService = {
      get: jest.fn((key: string, defaultValue?: any) => {
        if (key === 'REDIS_HOST') return '127.0.0.1';
        if (key === 'REDIS_PORT') return 6379;
        if (key === 'REDIS_PASSWORD') return 'secret';
        return defaultValue;
      }),
    };

    service = new RedisService(
      configService as unknown as ConfigService,
      mockClient as unknown as Redis,
    );
  });

  describe('Lifecycle & Initialization', () => {
    it('connects to Redis on module init if status is wait', async () => {
      await service.onModuleInit();
      expect(mockClient.connect).toHaveBeenCalled();
    });

    it('handles connection error on startup without throwing unhandled exception', async () => {
      mockClient.connect = jest
        .fn()
        .mockRejectedValue(new Error('Connection refused'));
      await expect(service.onModuleInit()).resolves.toBeUndefined();
    });

    it('quits cleanly on module destroy', async () => {
      mockClient.status = 'ready';
      await service.onModuleDestroy();
      expect(mockClient.quit).toHaveBeenCalled();
    });

    it('exposes underlying client via getClient()', () => {
      expect(service.getClient()).toBe(mockClient);
    });
  });

  describe('Cache Operations (TV1-01 compatibility)', () => {
    it('delegates get to client.get', async () => {
      mockClient.get = jest.fn().mockResolvedValue('cached-val');
      const val = await service.get('test-key');
      expect(mockClient.get).toHaveBeenCalledWith('test-key');
      expect(val).toBe('cached-val');
    });

    it('delegates set without TTL', async () => {
      mockClient.set = jest.fn().mockResolvedValue('OK');
      const res = await service.set('key', 'val');
      expect(mockClient.set).toHaveBeenCalledWith('key', 'val');
      expect(res).toBe('OK');
    });

    it('delegates set with TTL in seconds (EX)', async () => {
      mockClient.set = jest.fn().mockResolvedValue('OK');
      await service.set('key', 'val', 60);
      expect(mockClient.set).toHaveBeenCalledWith('key', 'val', 'EX', 60);
    });

    it('delegates del for single key and key array', async () => {
      mockClient.del = jest.fn().mockResolvedValue(1);
      await service.del('key-1');
      expect(mockClient.del).toHaveBeenCalledWith('key-1');

      mockClient.del = jest.fn().mockResolvedValue(2);
      await service.del(['k1', 'k2']);
      expect(mockClient.del).toHaveBeenCalledWith('k1', 'k2');

      const emptyDel = await service.del([]);
      expect(emptyDel).toBe(0);
    });

    it('delegates setWithExpiryAt with EXAT unix timestamp', async () => {
      mockClient.set = jest.fn().mockResolvedValue('OK');
      const timestamp = Math.floor(Date.now() / 1000) + 3600;
      await service.setWithExpiryAt('revoked:token123', '1', timestamp);
      expect(mockClient.set).toHaveBeenCalledWith(
        'revoked:token123',
        '1',
        'EXAT',
        timestamp,
      );
    });
  });

  describe('Hash Operations (TV2-04 & TV2-05 Write-Behind Buffer)', () => {
    it('delegates hset with field and value', async () => {
      mockClient.hset = jest.fn().mockResolvedValue(1);
      const res = await service.hset('attempt:123:answers', 'q1', 'optA');
      expect(mockClient.hset).toHaveBeenCalledWith(
        'attempt:123:answers',
        'q1',
        'optA',
      );
      expect(res).toBe(1);
    });

    it('delegates hset with data object', async () => {
      mockClient.hset = jest.fn().mockResolvedValue(2);
      const data = { q1: 'optA', q2: 'optB' };
      const res = await service.hset('attempt:123:answers', data);
      expect(mockClient.hset).toHaveBeenCalledWith('attempt:123:answers', data);
      expect(res).toBe(2);
    });

    it('delegates hget to client.hget', async () => {
      mockClient.hget = jest.fn().mockResolvedValue('optA');
      const val = await service.hget('attempt:123:answers', 'q1');
      expect(mockClient.hget).toHaveBeenCalledWith('attempt:123:answers', 'q1');
      expect(val).toBe('optA');
    });

    it('delegates hgetall returning the answer mapping dictionary', async () => {
      const answers = { q1: 'optA', q2: 'optB' };
      mockClient.hgetall = jest.fn().mockResolvedValue(answers);
      const res = await service.hgetall('attempt:123:answers');
      expect(mockClient.hgetall).toHaveBeenCalledWith('attempt:123:answers');
      expect(res).toEqual(answers);
    });

    it('delegates hdel and hlen', async () => {
      mockClient.hdel = jest.fn().mockResolvedValue(1);
      mockClient.hlen = jest.fn().mockResolvedValue(3);

      await service.hdel('attempt:123:answers', 'q1', 'q2');
      expect(mockClient.hdel).toHaveBeenCalledWith(
        'attempt:123:answers',
        'q1',
        'q2',
      );

      const emptyHdel = await service.hdel('attempt:123:answers');
      expect(emptyHdel).toBe(0);

      const len = await service.hlen('attempt:123:answers');
      expect(len).toBe(3);
    });
  });

  describe('Key Expiration & Health Diagnostics (TV3-05)', () => {
    it('delegates expire, ttl, exists, and ping', async () => {
      mockClient.expire = jest.fn().mockResolvedValue(1);
      mockClient.ttl = jest.fn().mockResolvedValue(3600);
      mockClient.exists = jest.fn().mockResolvedValue(1);
      mockClient.ping = jest.fn().mockResolvedValue('PONG');

      await service.expire('key', 3600);
      expect(mockClient.expire).toHaveBeenCalledWith('key', 3600);

      const ttl = await service.ttl('key');
      expect(ttl).toBe(3600);

      const exists = await service.exists('key');
      expect(exists).toBe(1);

      const ping = await service.ping();
      expect(ping).toBe('PONG');
    });

    it('delegates incr, pexpire and pttl for the Redis throttler counter', async () => {
      mockClient.incr = jest.fn().mockResolvedValue(3);
      mockClient.pexpire = jest.fn().mockResolvedValue(1);
      mockClient.pttl = jest.fn().mockResolvedValue(42000);

      await expect(service.incr('throttle:key')).resolves.toBe(3);
      expect(mockClient.incr).toHaveBeenCalledWith('throttle:key');

      await expect(service.pexpire('throttle:key', 60000)).resolves.toBe(1);
      expect(mockClient.pexpire).toHaveBeenCalledWith('throttle:key', 60000);

      await expect(service.pttl('throttle:key')).resolves.toBe(42000);
      expect(mockClient.pttl).toHaveBeenCalledWith('throttle:key');
    });

    it('delegates mget and executes evalScript via EVALSHA with NOSCRIPT fallback', async () => {
      mockClient.mget = jest.fn().mockResolvedValue(['revoked-val', 'user-val']);
      await expect(service.mget(['k1', 'k2'])).resolves.toEqual([
        'revoked-val',
        'user-val',
      ]);
      expect(mockClient.mget).toHaveBeenCalledWith('k1', 'k2');
      await expect(service.mget([])).resolves.toEqual([]);

      const script = "return redis.call('INCR', KEYS[1])";
      mockClient.evalsha = jest
        .fn()
        .mockRejectedValueOnce(new Error('NOSCRIPT No matching script'))
        .mockResolvedValueOnce([2, 50000]);
      mockClient.eval = jest.fn().mockResolvedValue([1, 60000]);

      await expect(service.evalScript(script, ['k'], [60000])).resolves.toEqual([
        1,
        60000,
      ]);
      expect(mockClient.evalsha).toHaveBeenCalledTimes(1);
      expect(mockClient.eval).toHaveBeenCalledTimes(1);

      await expect(service.evalScript(script, ['k'], [60000])).resolves.toEqual([
        2,
        50000,
      ]);
      expect(mockClient.evalsha).toHaveBeenCalledTimes(2);
      expect(mockClient.eval).toHaveBeenCalledTimes(1);
    });
  });
});
