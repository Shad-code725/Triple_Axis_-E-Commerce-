// Starting values from ADR 0007. They are configuration: change them through the environment.
const minutes = (name: string, fallback: number): number => {
  const raw = process.env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number of minutes`);
  return value * 60_000;
};

export interface SessionConfig {
  // How long a session lasts from sign-in, however active it is.
  lifetimeMs: number;
  // Idle limit for a session that has acted for an organisation or as staff (FR-PLT-05).
  consoleIdleMs: number;
}

export function sessionConfigFromEnv(): SessionConfig {
  return {
    lifetimeMs: minutes('SESSION_LIFETIME_MINUTES', 30 * 24 * 60),
    consoleIdleMs: minutes('SESSION_CONSOLE_IDLE_MINUTES', 30),
  };
}

export const SESSION_CONFIG = Symbol('SESSION_CONFIG');
