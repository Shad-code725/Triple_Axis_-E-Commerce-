import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { createClient } from 'redis';

export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

// The part of the Redis client the API uses so far. Tests stand in for it.
export interface RedisClient {
  ping(): Promise<string>;
  close(): Promise<void>;
}

const logger = new Logger('Redis');

// Connects in the background and keeps retrying, so the API starts while Redis is down and /readyz
// reports it. With the offline queue off, a command fails at once instead of waiting for a connection.
export function redisFromEnv(): RedisClient {
  const client = createClient({
    url: process.env.REDIS_URL ?? 'redis://localhost:6379',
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
