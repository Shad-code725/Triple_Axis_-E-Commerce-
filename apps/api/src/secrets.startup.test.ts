import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { assertSecrets, missingSecrets, REQUIRED_SECRETS } from './common/secrets';

// TC-NFR-SEC-05 (NFR-SEC-05): "The application starts with its secrets from the secret store and fails to
// start without them." The API is compiled into a cache folder and its real entry point started in
// production, once with every secret and once without each one: it must stop before listening, name the
// missing secret and print no value.
const API = join(__dirname, '..');
const OUT = join(API, 'node_modules', '.cache', 'secrets-startup');

// Values that look real but are made up here; the check is that none of them is ever printed.
const SECRETS: Record<string, string> = {
  DATABASE_URL: 'postgres://mercado_api:not-a-real-password-1@127.0.0.1:1/mercado',
  REDIS_URL: 'redis://:not-a-real-password-2@127.0.0.1:1',
  DOCUMENT_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
};
const SETTINGS: Record<string, string> = {
  NODE_ENV: 'production',
  PORT: '0',
  NO_COLOR: '1',
  CLAMAV_HOST: '127.0.0.1',
  S3_BUCKET: 'photos',
  S3_QUARANTINE_BUCKET: 'quarantine',
  S3_DOCUMENTS_BUCKET: 'documents',
  MESSAGE_SENDER: 'dev',
};

interface Run { code: number | null; output: string; started: boolean }

// Starts dist's main.js and waits for it to exit, or to say it is listening (then stops it).
function start(env: Record<string, string>): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(OUT, 'main.js')], { cwd: API, env: { PATH: process.env.PATH ?? '', ...env } });
    let output = '';
    let started = false;
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      if (!started && output.includes('Nest application successfully started')) {
        started = true;
        child.kill('SIGTERM');
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, output, started });
    });
  });
}

beforeAll(() => {
  execFileSync(join(API, 'node_modules', '.bin', 'tsc'), ['-p', 'tsconfig.build.json', '--outDir', OUT], { cwd: API, stdio: 'inherit' });
}, 120_000);

describe('secrets at start-up (TC-NFR-SEC-05)', () => {
  it('starts in production with every secret set', async () => {
    const run = await start({ ...SETTINGS, ...SECRETS });
    expect(run.started, run.output).toBe(true);
  }, 30_000);

  for (const { name } of REQUIRED_SECRETS) {
    it(`does not start without ${name}, names it and prints no secret`, async () => {
      const env = { ...SETTINGS, ...SECRETS };
      delete env[name];
      const run = await start(env);
      expect(run.started, run.output).toBe(false);
      expect(run.code).toBe(1);
      expect(run.output).toContain(`The API cannot start: a secret is not set: ${name} (`);
      for (const value of Object.values(SECRETS)) expect(run.output).not.toContain(value);
      expect(run.output).not.toContain('not-a-real-password');
    }, 30_000);
  }

  it('names every missing secret at once, and treats blank as missing', () => {
    const env = { NODE_ENV: 'production', DATABASE_URL: '  ', REDIS_URL: SECRETS.REDIS_URL };
    expect(missingSecrets(env)).toEqual(['DATABASE_URL', 'DOCUMENT_ENCRYPTION_KEY', 'MFA_ENCRYPTION_KEY']);
    expect(() => assertSecrets(env)).toThrow(/secrets are not set: DATABASE_URL \(.*\); DOCUMENT_ENCRYPTION_KEY \(.*\); MFA_ENCRYPTION_KEY \(/);
  });

  it('keeps the local defaults outside production', () => {
    expect(missingSecrets({ NODE_ENV: 'development' })).toEqual([]);
    expect(missingSecrets({})).toEqual([]);
  });
});
