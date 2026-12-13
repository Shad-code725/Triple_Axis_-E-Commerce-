// Starting values from ADR 0007. They are configuration: change them through the environment.
const positive = (env: NodeJS.ProcessEnv, name: string, fallback: number): number => {
  const raw = env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive whole number`);
  return value;
};

export interface AuthConfig {
  otpTtlMs: number;
  otpMaxAttempts: number;
  otpPerMinute: number;
  otpPerHour: number;
  passwordMaxFailures: number;
  passwordLockoutMs: number;
}

export function authConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  return {
    otpTtlMs: positive(env, 'OTP_TTL_MINUTES', 10) * 60_000,
    otpMaxAttempts: positive(env, 'OTP_MAX_ATTEMPTS', 5),
    otpPerMinute: positive(env, 'OTP_SENDS_PER_MINUTE', 1),
    otpPerHour: positive(env, 'OTP_SENDS_PER_HOUR', 5),
    passwordMaxFailures: positive(env, 'PASSWORD_MAX_FAILURES', 5),
    passwordLockoutMs: positive(env, 'PASSWORD_LOCKOUT_MINUTES', 15) * 60_000,
  };
}

export const AUTH_CONFIG = Symbol('AUTH_CONFIG');
