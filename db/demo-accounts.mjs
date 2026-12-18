// Local only: accounts to sign in with by hand, one per role, so the screens can be tried without
// reading codes from the API's output. The seeded demo world (seed/world.mjs) has no passwords, so it
// cannot be signed in to. Each account is registered through the running API, as a person would be,
// with an email on the reserved example.test domain; staff roles are then granted in the database.
// Safe to run again: an account that exists is left as it is.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const dbUrl = process.env.MIGRATION_DATABASE_URL ?? 'postgres://mercado_owner:mercado_owner@127.0.0.1:5432/mercado';
const apiUrl = process.env.API_URL ?? 'http://localhost:3001';
for (const url of [dbUrl, apiUrl]) {
  const host = new URL(url).hostname;
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error(`demo accounts are for the local environment only, not ${host}`);
}

export const DEMO_PASSWORD = 'mercado demo password';
const ACCOUNTS = [
  { email: 'shopper@demo.example.test', name: 'Demo Shopper', type: 'shopper' },
  { email: 'seller@demo.example.test', name: 'Demo Seller', type: 'seller', organisation: 'Demo Duka Ltd' },
  { email: 'buyer@demo.example.test', name: 'Demo Buyer', type: 'business_buyer', organisation: 'Demo Cafe Ltd' },
  { email: 'enterprise@demo.example.test', name: 'Demo Enterprise', type: 'enterprise', organisation: 'Demo Hotel Ltd' },
  { email: 'officer@demo.example.test', name: 'Demo Officer', type: 'shopper', staff: 'verification_officer' },
  { email: 'admin@demo.example.test', name: 'Demo Admin', type: 'shopper', staff: 'admin' },
];

const db = new pg.Client({ connectionString: dbUrl, application_name: 'mercado-atlas-demo-accounts' });
await db.connect();
try {
  for (const a of ACCOUNTS) {
    const res = await fetch(`${apiUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        account_type: a.type,
        full_name: a.name,
        email: a.email,
        password: DEMO_PASSWORD,
        terms_version: process.env.TERMS_VERSION ?? 'draft',
        privacy_version: process.env.PRIVACY_VERSION ?? 'draft',
        age_18: true,
        ...(a.organisation === undefined ? {} : { organisation_name: a.organisation }),
      }),
    }).catch(() => {
      throw new Error(`the API does not answer at ${apiUrl}; start it first`);
    });
    const body = await res.json().catch(() => ({}));
    const exists = Array.isArray(body.errors) && body.errors.some((e) => e.code === 'already_registered');
    if (res.status !== 201 && !exists) throw new Error(`${a.email}: ${res.status} ${JSON.stringify(body)}`);
    if (a.staff !== undefined) {
      await db.query(
        `INSERT INTO identity.staff_roles (user_id, role) SELECT id, $2 FROM identity.users WHERE email = $1 ON CONFLICT DO NOTHING`,
        [a.email, a.staff],
      );
    }
    console.log(`${res.status === 201 ? 'created' : 'exists '}  ${a.email.padEnd(30)} ${a.organisation ?? ''}${a.staff ?? ''}`);
  }
  console.log(`password for all of them: ${DEMO_PASSWORD}`);
} finally {
  await db.end();
}
