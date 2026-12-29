// NFR-SEC-05 ("Secrets shall live in a secret store, never in source control"), TC-NFR-SEC-05 ("The
// application starts with its secrets from the secret store and fails to start without them"). In staging
// and production ECS puts them in the environment from AWS Secrets Manager (ADR 0006). Without one the API
// does not start, and says which are missing and what each is for, never a value. Outside production the
// local defaults stand in (a localhost database and Redis, fixed development keys).
// There is no session secret: session ids and CSRF tokens are random values kept in Redis, nothing signs them.
export const REQUIRED_SECRETS = [
  { name: 'DATABASE_URL', what: 'the database connection, as the login role mercado_api' },
  { name: 'REDIS_URL', what: 'Redis, which holds sessions and rate limits' },
  { name: 'DOCUMENT_ENCRYPTION_KEY', what: 'the key that encrypts KYB documents and ID and TIN numbers' },
  { name: 'MFA_ENCRYPTION_KEY', what: 'the key that encrypts authenticator-app secrets' },
] as const;

export function missingSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.NODE_ENV !== 'production') return [];
  return REQUIRED_SECRETS.filter((s) => (env[s.name] ?? '').trim() === '').map((s) => s.name);
}

export function assertSecrets(env: NodeJS.ProcessEnv = process.env): void {
  const missing = missingSecrets(env);
  if (missing.length === 0) return;
  const list = REQUIRED_SECRETS.filter((s) => missing.includes(s.name)).map((s) => `${s.name} (${s.what})`);
  throw new Error(`The API cannot start: ${missing.length === 1 ? 'a secret is' : 'secrets are'} not set: ${list.join('; ')}. Set them from the secret store (NFR-SEC-05).`);
}
