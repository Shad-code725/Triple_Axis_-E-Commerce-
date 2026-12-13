import type { RedisClient } from '../redis/redis.service';

// An in-process Redis for tests. Expiry follows Date.now(), so vi.useFakeTimers({ toFake: ['Date'] })
// moves it with the rest of the test.
export function memoryRedis(): RedisClient & { keys(): string[] } {
  const strings = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const expiry = new Map<string, number>();
  const live = (key: string) => {
    const at = expiry.get(key);
    if (at !== undefined && at <= Date.now()) {
      strings.delete(key);
      sets.delete(key);
      expiry.delete(key);
    }
    return strings.has(key) || sets.has(key);
  };
  return {
    ping: () => Promise.resolve('PONG'),
    get: (key) => Promise.resolve(live(key) ? (strings.get(key) ?? null) : null),
    set: (key, value, ttlMs) => {
      sets.delete(key);
      strings.set(key, value);
      expiry.set(key, Date.now() + Math.max(1, Math.ceil(ttlMs)));
      return Promise.resolve();
    },
    del: (keys) => {
      let n = 0;
      for (const key of keys) {
        if (live(key)) n += 1;
        strings.delete(key);
        sets.delete(key);
        expiry.delete(key);
      }
      return Promise.resolve(n);
    },
    sAdd: (key, member) => {
      if (!live(key)) sets.set(key, new Set());
      sets.get(key)?.add(member);
      return Promise.resolve();
    },
    sRem: (key, member) => {
      if (live(key)) {
        const set = sets.get(key);
        set?.delete(member);
        if (set?.size === 0) {
          sets.delete(key);
          expiry.delete(key);
        }
      }
      return Promise.resolve();
    },
    sMembers: (key) => Promise.resolve(live(key) ? [...(sets.get(key) ?? [])] : []),
    pExpire: (key, ttlMs) => {
      if (live(key)) expiry.set(key, Date.now() + Math.max(1, Math.ceil(ttlMs)));
      return Promise.resolve();
    },
    incr: (key, ttlMs) => {
      const fresh = !live(key);
      const count = (fresh ? 0 : Number(strings.get(key))) + 1;
      strings.set(key, String(count));
      if (fresh) expiry.set(key, Date.now() + Math.max(1, Math.ceil(ttlMs)));
      return Promise.resolve({ count, ttlMs: (expiry.get(key) ?? Date.now()) - Date.now() });
    },
    close: () => Promise.resolve(),
    keys: () => [...strings.keys(), ...sets.keys()].filter(live),
  };
}
