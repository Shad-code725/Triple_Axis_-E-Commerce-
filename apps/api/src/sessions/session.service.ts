import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import { REDIS_CLIENT, type RedisClient } from '../redis/redis.service';
import { SESSION_CONFIG, type SessionConfig } from './session.config';

// Server-side sessions in Redis (Architecture 5.1, DB spec 10.1, ADR 0007).
// The cookie holds a random token; Redis holds only its SHA-256, so a copy of Redis cannot be replayed
// as cookies. Each user also has a set of their session ids, for "sign out everywhere".
// __Host- binds the cookie to the API's host, over HTTPS, for every path.
export const SESSION_COOKIE = '__Host-mercado_session';
export const CSRF_HEADER = 'X-CSRF-Token';

export interface StoredSession {
  userId: string;
  csrfToken: string;
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number;
  // Set once the session acts for an organisation or as staff; from then on the idle limit applies.
  console: boolean;
  // True when the sign-in passed a second factor, or the user confirmed an authenticator in this session.
  // Admin routes need it (NFR-SEC-03). Absent on sessions from before it existed, which counts as false.
  secondFactor?: boolean;
}

export interface FoundSession extends StoredSession {
  id: string;
}

export interface NewSession {
  token: string;
  csrfToken: string;
  expiresAt: Date;
}

const sessionKey = (id: string) => `session:${id}`;
const userKey = (userId: string) => `user-sessions:${userId}`;
const hash = (token: string) => createHash('sha256').update(token).digest('base64url');

@Injectable()
export class SessionService {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(SESSION_CONFIG) private readonly config: SessionConfig,
  ) {}

  async create(userId: string, secondFactor = false): Promise<NewSession> {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const session: StoredSession = {
      userId,
      csrfToken: randomBytes(32).toString('base64url'),
      createdAt: now,
      expiresAt: now + this.config.lifetimeMs,
      lastSeenAt: now,
      console: false,
      secondFactor,
    };
    const id = hash(token);
    await this.redis.set(sessionKey(id), JSON.stringify(session), this.config.lifetimeMs);
    await this.redis.sAdd(userKey(userId), id);
    await this.redis.pExpire(userKey(userId), this.config.lifetimeMs);
    return { token, csrfToken: session.csrfToken, expiresAt: new Date(session.expiresAt) };
  }

  // The live session for a cookie value, or null. A console session idle past the limit is ended here.
  async find(token: string): Promise<FoundSession | null> {
    if (token === '' || token.length > 100) return null;
    const id = hash(token);
    const raw = await this.redis.get(sessionKey(id));
    if (raw === null) return null;
    const session = JSON.parse(raw) as StoredSession;
    const now = Date.now();
    if (now >= session.expiresAt || (session.console && now - session.lastSeenAt > this.config.consoleIdleMs)) {
      await this.end(id, session.userId);
      return null;
    }
    return { ...session, id };
  }

  // Records activity. console marks a request that acted for an organisation or as staff.
  async touch(session: FoundSession, console: boolean): Promise<void> {
    const { id, ...stored } = session;
    const now = Date.now();
    const next: StoredSession = { ...stored, lastSeenAt: now, console: stored.console || console };
    await this.redis.set(sessionKey(id), JSON.stringify(next), session.expiresAt - now);
  }

  async markSecondFactor(session: FoundSession): Promise<void> {
    const { id, ...stored } = session;
    await this.redis.set(sessionKey(id), JSON.stringify({ ...stored, secondFactor: true }), session.expiresAt - Date.now());
  }

  async end(id: string, userId: string): Promise<void> {
    await this.redis.del([sessionKey(id)]);
    await this.redis.sRem(userKey(userId), id);
  }

  // Sign out everywhere (FR-PLT-05); also for a password reset or a suspended account.
  async endAll(userId: string): Promise<number> {
    const ids = await this.redis.sMembers(userKey(userId));
    await this.redis.del([userKey(userId), ...ids.map(sessionKey)]);
    return ids.length;
  }

  static csrfMatches(session: StoredSession, sent: string | undefined): boolean {
    if (sent === undefined) return false;
    const a = Buffer.from(session.csrfToken);
    const b = Buffer.from(sent);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  setCookie(res: Response, created: NewSession): void {
    res.cookie(SESSION_COOKIE, created.token, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      expires: created.expiresAt,
    });
  }

  clearCookie(res: Response): void {
    res.clearCookie(SESSION_COOKIE, { httpOnly: true, secure: true, sameSite: 'lax', path: '/' });
  }
}

// The session cookie from a Cookie header, without a parser dependency.
export function sessionToken(cookieHeader: string | undefined): string | undefined {
  if (cookieHeader === undefined) return undefined;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === SESSION_COOKIE) return part.slice(eq + 1).trim();
  }
  return undefined;
}
