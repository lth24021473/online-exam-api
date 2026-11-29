import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RedisService } from './redis.service';

/**
 * Registers the shared Redis connection for every feature module.
 *
 * The module is global because caching, queues, health checks and throttling
 * all need the same client; RedisService itself tolerates an unconfigured
 * environment so the API can still boot without Redis.
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [RedisService],
  exports: [RedisService],
})
export class RedisModule {}
