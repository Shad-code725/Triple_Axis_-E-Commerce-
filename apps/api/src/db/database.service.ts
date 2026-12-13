import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { ApiError } from '../common/errors';
import { type DbRole, requestContext } from '../common/request-context';

export const DB_POOL = Symbol('DB_POOL');

// The login role behind DATABASE_URL owns no data. It must be a member of app_public, app_user and
// app_service (ADR 0003) so each transaction can SET LOCAL ROLE to the one the access rule chose.
// An idle connection that the server closes (restart, failover) makes the pool emit 'error'. Without a
// listener Node ends the process; with one the pool drops that connection and /readyz reports the outage.
export function poolFromEnv(): Pool {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
    application_name: 'mercado-atlas-api',
  });
  pool.on('error', (e: Error) => new Logger('Database').warn(`idle connection lost: ${e.message}`));
  return pool;
}

export interface TransactionSettings {
  role: DbRole;
  orgId?: string | undefined;
  userId?: string | undefined;
  requestId: string;
}

const ROLES: readonly DbRole[] = ['app_public', 'app_user', 'app_service'];

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  // One transaction under one role, with the RLS settings local to it (ADR 0004 "One transaction per request").
  async transaction<T>(settings: TransactionSettings, work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!ROLES.includes(settings.role)) throw new Error(`unknown database role ${settings.role}`);
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${settings.role}`);
      await client.query(
        `SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true), set_config('app.request_id', $3, true)`,
        [settings.orgId ?? '', settings.userId ?? '', settings.requestId],
      );
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch {
        broken = true;
      }
      throw e;
    } finally {
      client.release(broken);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

// The current request's transaction client. Only valid inside a handler wrapped by TransactionInterceptor.
export function currentDb(): PoolClient {
  const db = requestContext.getStore()?.db;
  if (db === undefined) throw new ApiError('internal_error', 'No database transaction is open for this request.');
  return db;
}
