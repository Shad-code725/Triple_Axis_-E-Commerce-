// Sprint 1 task 4: prepares the local database from compose.yaml. Migrates as the owner role, grants
// the API login role the three request roles (ADR 0003), then seeds the demo world once.
// Safe to run again: applied migrations, existing grants and an already seeded database are skipped.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
import pg from 'pg';
import { seed } from './seed/seed.mjs';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const url = process.env.MIGRATION_DATABASE_URL ?? 'postgres://mercado_owner:mercado_owner@127.0.0.1:5432/mercado';
const apiRole = process.env.API_DATABASE_ROLE ?? 'mercado_api';
if (!/^[a-z_][a-z0-9_]*$/.test(apiRole)) throw new Error(`API_DATABASE_ROLE is not a plain role name: ${apiRole}`);

const applied = await runner({
  databaseUrl: url,
  dir: fileURLToPath(new URL('./schema', import.meta.url)),
  direction: 'up',
  migrationsTable: 'pgmigrations',
  checkOrder: true,
  log: () => {},
});
console.log(applied.length === 0 ? 'migrations: up to date' : `migrations: applied ${applied.map((m) => m.name).join(', ')}`);

const client = new pg.Client({ connectionString: url, application_name: 'mercado-atlas-setup' });
await client.connect();
try {
  const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [apiRole]);
  if (rowCount === 0) throw new Error(`role ${apiRole} does not exist; recreate the database volume (pnpm local:reset)`);
  await client.query(`GRANT app_public, app_user, app_service TO ${apiRole}`);
  console.log(`roles: ${apiRole} may SET ROLE app_public, app_user, app_service`);

  const { rows } = await client.query('SELECT (SELECT count(*) FROM identity.users)::int AS users');
  if (rows[0].users > 0) {
    console.log('seed: skipped, the database already holds users');
  } else {
    await client.query('BEGIN');
    const summary = await seed(client);
    await client.query('COMMIT');
    console.log('seed:', Object.entries(summary).map(([k, v]) => `${v} ${k}`).join(', '));
  }
} catch (e) {
  await client.query('ROLLBACK').catch(() => {});
  console.error(`setup failed: ${e.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
