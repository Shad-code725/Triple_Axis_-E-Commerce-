import { afterAll, describe, expect, it } from 'vitest';
import { memoryRedis } from '../testing/memory-redis';
import { type RedisClient, redisFromEnv } from './redis.service';

// The same checks against the in-process stand-in and, when REDIS_TEST_URL is set (the CI "Local
// environment" job), against a real Redis, so the stand-in cannot drift from the adapter.
const targets: Array<[string, () => RedisClient]> = [['memory', memoryRedis]];
const url = process.env.REDIS_TEST_URL;
if (url !== undefined && url !== '') targets.push(['redis', () => redisFromEnv(url)]);

describe.each(targets)('Redis client (%s)', (_name, make) => {
  const client = make();
  const prefix = `contract:${crypto.randomUUID()}:`;
  const k = (s: string) => prefix + s;
  const ready = async () => {
    for (let i = 0; i < 50 && (await client.ping().catch(() => '')) !== 'PONG'; i += 1) await new Promise((r) => setTimeout(r, 100));
  };

  afterAll(async () => {
    await client.del([k('a'), k('b'), k('set'), k('short')]);
    await client.close();
  });

  it('stores, reads and deletes strings', async () => {
    await ready();
    expect(await client.get(k('a'))).toBeNull();
    await client.set(k('a'), 'one', 60_000);
    await client.set(k('b'), 'two', 60_000);
    expect(await client.get(k('a'))).toBe('one');
    expect(await client.del([k('a'), k('b'), k('missing')])).toBe(2);
    expect(await client.get(k('a'))).toBeNull();
    expect(await client.del([])).toBe(0);
  });

  it('expires keys after their TTL', async () => {
    await client.set(k('short'), 'x', 50);
    await new Promise((r) => setTimeout(r, 120));
    expect(await client.get(k('short'))).toBeNull();
  });

  it('keeps sets and their expiry', async () => {
    await client.sAdd(k('set'), 'm1');
    await client.sAdd(k('set'), 'm2');
    await client.sAdd(k('set'), 'm2');
    expect((await client.sMembers(k('set'))).sort()).toEqual(['m1', 'm2']);
    await client.sRem(k('set'), 'm1');
    expect(await client.sMembers(k('set'))).toEqual(['m2']);
    await client.pExpire(k('set'), 50);
    await new Promise((r) => setTimeout(r, 120));
    expect(await client.sMembers(k('set'))).toEqual([]);
  });
});
