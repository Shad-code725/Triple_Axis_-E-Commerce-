import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { Pool } from 'pg';

const SCHEMA_DIR = join(__dirname, '..', '..', '..', '..', 'db', 'schema');

export interface TestDb {
  db: PGlite;
  url: string;
  // A pool of one: PGlite is a single session, so two clients would interleave their transactions.
  pool(): Pool;
  stop(): Promise<void>;
}

// The real migrations in PostgreSQL compiled to WebAssembly, served over the wire protocol so the API
// talks to it through node-postgres exactly as it will to a server.
export async function startTestDb(): Promise<TestDb> {
  const db = await PGlite.create();
  for (const file of readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(SCHEMA_DIR, file), 'utf8'));
  }
  const port = 56432 + Math.floor(Math.random() * 2000);
  const server = new PGLiteSocketServer({ db, port, host: '127.0.0.1', maxConnections: 4 });
  await server.start();
  const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
  return {
    db,
    url,
    pool: () => new Pool({ connectionString: url, max: 1 }),
    async stop() {
      await server.stop();
      await db.close();
    },
  };
}
