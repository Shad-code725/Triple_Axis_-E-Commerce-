import { describe, expect, it } from 'vitest';
import { poolFromEnv } from './database.service';

describe('database pool', () => {
  it('survives the server closing an idle connection', async () => {
    const pool = poolFromEnv();
    try {
      // pg-pool emits this when PostgreSQL ends an idle client; unhandled, it would end the process.
      expect(() => pool.emit('error', new Error('terminating connection due to administrator command'))).not.toThrow();
    } finally {
      await pool.end();
    }
  });
});
