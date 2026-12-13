import { Global, Module } from '@nestjs/common';
import { REDIS_CLIENT, RedisService, redisFromEnv } from './redis.service';

@Global()
@Module({
  providers: [{ provide: REDIS_CLIENT, useFactory: redisFromEnv }, RedisService],
  exports: [RedisService],
})
export class RedisModule {}
