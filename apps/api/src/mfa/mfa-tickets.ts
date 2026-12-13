import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { REDIS_CLIENT, type RedisClient } from '../redis/redis.service';
import { MFA_CONFIG, type MfaConfig } from './mfa.config';

// The step between a right password and a session (ADR 0007). A 'verify' ticket waits for a code from the
// user's authenticator; a 'setup' ticket, given to an admin with no authenticator, can do nothing but set
// one up. Tickets live in Redis under the SHA-256 of a random token, expire, allow a few wrong codes, and
// are used once.
export type TicketPurpose = 'verify' | 'setup';

export interface Ticket {
  id: string;
  userId: string;
  purpose: TicketPurpose;
}

const key = (id: string) => `mfa-ticket:${id}`;
const failKey = (id: string) => `mfa-ticket-failures:${id}`;
const hash = (token: string) => createHash('sha256').update(token).digest('base64url');

@Injectable()
export class MfaTickets {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(MFA_CONFIG) private readonly config: MfaConfig,
  ) {}

  async issue(userId: string, purpose: TicketPurpose): Promise<{ ticket: string; expiresAt: Date }> {
    const token = randomBytes(32).toString('base64url');
    await this.redis.set(key(hash(token)), JSON.stringify({ userId, purpose }), this.config.ticketTtlMs);
    return { ticket: token, expiresAt: new Date(Date.now() + this.config.ticketTtlMs) };
  }

  // The live ticket for this purpose, or null.
  async find(token: string, purpose: TicketPurpose): Promise<Ticket | null> {
    if (token === '' || token.length > 100) return null;
    const id = hash(token);
    const raw = await this.redis.get(key(id));
    if (raw === null) return null;
    const t = JSON.parse(raw) as { userId: string; purpose: TicketPurpose };
    return t.purpose === purpose ? { id, userId: t.userId, purpose } : null;
  }

  // A wrong code. After the last allowed one the ticket is void and the user signs in again.
  async failed(t: Ticket): Promise<void> {
    const { count } = await this.redis.incr(failKey(t.id), this.config.ticketTtlMs);
    if (count >= this.config.ticketMaxAttempts) await this.redis.del([key(t.id), failKey(t.id)]);
  }

  // True for the one caller that removes the ticket, so a ticket starts at most one session.
  async consume(t: Ticket): Promise<boolean> {
    const removed = await this.redis.del([key(t.id)]);
    await this.redis.del([failKey(t.id)]);
    return removed > 0;
  }
}
