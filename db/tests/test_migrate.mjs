// Runs node-pg-migrate against PGlite over the Postgres wire protocol, so the migration tool itself is
// exercised without a database server. Checks: every migration applies in order, a second run applies
// nothing, and the result holds the 59 tables the schema defines (55, plus the case history and suspensions of migration 13, and the unit costs and product images of migration 17).
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { runner } from 'node-pg-migrate';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../schema', import.meta.url));
const expected = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => f.replace(/\.sql$/, ''));
const port = 55432 + Math.floor(Math.random() * 1000);

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port, host: '127.0.0.1', maxConnections: 4 });
await server.start();

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' -> ' + detail}`);
  if (!ok) failed += 1;
};

const migrate = () =>
  runner({
    databaseUrl: `postgres://postgres@127.0.0.1:${port}/postgres`,
    dir,
    direction: 'up',
    migrationsTable: 'pgmigrations',
    checkOrder: true,
    count: Infinity,
    log: () => {},
  });

try {
  const first = await migrate();
  const names = first.map((m) => m.name);
  check('first run applies every migration in file order', JSON.stringify(names) === JSON.stringify(expected), JSON.stringify(names));

  const second = await migrate();
  check('second run applies nothing', second.length === 0, `${second.length} applied`);

  const tables = await db.query(
    `SELECT count(*)::int AS n FROM information_schema.tables
      WHERE table_type = 'BASE TABLE'
        AND table_schema IN ('identity', 'catalog', 'orders', 'payments', 'rfq', 'platform')`,
  );
  check('the schema holds 59 tables', tables.rows[0].n === 59, String(tables.rows[0].n));
} catch (e) {
  check('migrations run', false, e.message);
} finally {
  await server.stop();
  await db.close();
}

console.log(`\nmigration checks: ${failed === 0 ? 'all passed' : failed + ' failed'}`);
process.exit(failed === 0 ? 0 : 1);
