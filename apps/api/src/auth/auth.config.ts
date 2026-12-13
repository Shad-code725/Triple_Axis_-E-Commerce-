// Starting values from ADR 0007. They are configuration: change them through the environment.
const positive = (env: NodeJS.ProcessEnv, name: string, fallback: number): number => {
  const raw = env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive whole number`);
  return value;
};

const version = (env: NodeJS.ProcessEnv, name: string): string => {
  const value = env[name] === undefined || env[name] === '' ? 'draft' : env[name];
  if (!/^[\w.-]{1,40}$/.test(value)) throw new Error(`${name} must be 1 to 40 letters, digits, dots, dashes or underscores`);
  return value;
};

export interface AuthConfig {
  otpTtlMs: number;
  otpMaxAttempts: number;
  otpPerMinute: number;
  otpPerHour: number;
  passwordMaxFailures: number;
  passwordLockoutMs: number;
  // The terms and privacy notice versions a sign-up must accept (NFR-CMP-01). The texts await counsel
  // (NFR-CMP-02); until then the versions are drafts.
  termsVersion: string;
  privacyVersion: string;
}

export function authConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  return {
    otpTtlMs: positive(env, 'OTP_TTL_MINUTES', 10) * 60_000,
    otpMaxAttempts: positive(env, 'OTP_MAX_ATTEMPTS', 5),
    otpPerMinute: positive(env, 'OTP_SENDS_PER_MINUTE', 1),
    otpPerHour: positive(env, 'OTP_SENDS_PER_HOUR', 5),
    passwordMaxFailures: positive(env, 'PASSWORD_MAX_FAILURES', 5),
    passwordLockoutMs: positive(env, 'PASSWORD_LOCKOUT_MINUTES', 15) * 60_000,
    termsVersion: version(env, 'TERMS_VERSION'),
    privacyVersion: version(env, 'PRIVACY_VERSION'),
  };
}

export const AUTH_CONFIG = Symbol('AUTH_CONFIG');
