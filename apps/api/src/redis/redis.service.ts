import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { createClient } from 'redis';

export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

// The part of Redis the API uses. Tests stand in for it with memoryRedis(); redis.contract.test.ts runs
// the same checks against both. TTLs are in milliseconds.
export interface RedisClient {
  ping(): Promise<string>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs: number): Promise<void>;
  del(keys: string[]): Promise<number>;
  sAdd(key: string, member: string): Promise<void>;
  sRem(key: string, member: string): Promise<void>;
  sMembers(key: string): Promise<string[]>;
  pExpire(key: string, ttlMs: number): Promise<void>;
  // Adds one to a counter. The first increment starts its TTL; later ones leave it. Returns the new count
  // and the milliseconds left, for fixed-window rate limits.
  incr(key: string, ttlMs: number): Promise<{ count: number; ttlMs: number }>;
  close(): Promise<void>;
}

const logger = new Logger('Redis');

// Connects in the background and keeps retrying, so the API starts while Redis is down and /readyz
// reports it. With the offline queue off, a command fails at once instead of waiting for a connection.
export function redisFromEnv(url = process.env.REDIS_URL ?? 'redis://localhost:6379'): RedisClient {
  const client = createClient({
    url,
    disableOfflineQueue: true,
    socket: { connectTimeout: 2000, reconnectStrategy: (retries: number) => Math.min(retries * 200, 5000) },
  });
  let reported = false;
  client.on('error', (e: Error) => {
    if (!reported) logger.warn(`Redis unavailable: ${e.message}`);
    reported = true;
  });
  client.on('ready', () => {
    reported = false;
  });
  void client.connect().catch(() => undefined);
  return {
    ping: () => client.ping(),
    get: (key) => client.get(key),
    set: async (key, value, ttlMs) => {
      await client.set(key, value, { expiration: { type: 'PX', value: Math.max(1, Math.ceil(ttlMs)) } });
    },
    del: (keys) => (keys.length === 0 ? Promise.resolve(0) : client.del(keys)),
    sAdd: async (key, member) => {
      await client.sAdd(key, member);
    },
    sRem: async (key, member) => {
      await client.sRem(key, member);
    },
    sMembers: (key) => client.sMembers(key),
    pExpire: async (key, ttlMs) => {
      await client.pExpire(key, Math.max(1, Math.ceil(ttlMs)));
    },
    incr: async (key, ttlMs) => {
      const [count, , left] = (await client
        .multi()
        .incr(key)
        .pExpire(key, Math.max(1, Math.ceil(ttlMs)), 'NX')
        .pTTL(key)
        .exec()) as unknown as [number, number, number];
      return { count, ttlMs: left };
    },
    close: async () => {
      if (client.isOpen) await client.close();
      else client.destroy();
    },
  };
}

@Injectable()
export class RedisService implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly client: RedisClient) {}

  async ping(): Promise<boolean> {
    try {
      return (await this.client.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.close();
  }
}
