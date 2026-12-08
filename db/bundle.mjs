// Writes mercado_atlas_schema.sql: every migration in schema/, joined in load order, for `psql -f`.
// `node bundle.mjs --check` exits 1 if the committed file is out of date.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const files = readdirSync(here('schema')).filter((f) => f.endsWith('.sql')).sort();
const bundle = files.map((f) => readFileSync(here(`schema/${f}`), 'utf8')).join('');
const target = here('mercado_atlas_schema.sql');

if (process.argv.includes('--check')) {
  const current = readFileSync(target, 'utf8');
  if (current !== bundle) {
    console.error('mercado_atlas_schema.sql is out of date: run `pnpm --filter @mercado-atlas/db bundle`');
    process.exit(1);
  }
  console.log(`bundle check: mercado_atlas_schema.sql matches ${files.length} migrations`);
} else {
  writeFileSync(target, bundle);
  console.log(`wrote mercado_atlas_schema.sql from ${files.length} migrations`);
}
