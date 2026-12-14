import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { DatabaseService } from '../db/database.service';
import { DocumentIntake } from './intake.service';

export const DOCUMENT_CHECK_INTERVAL = Symbol('DOCUMENT_CHECK_INTERVAL');

export function checkIntervalFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.DOCUMENT_CHECK_INTERVAL_MS;
  const value = raw === undefined || raw === '' ? 2000 : Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error('DOCUMENT_CHECK_INTERVAL_MS must be a whole number of milliseconds (0 turns the checker off)');
  return value;
}

interface Quarantined {
  id: string;
  storage_key: string;
  sha256: string;
  uploaded_by: string | null;
}

// The platform checks attached documents, not the owner (ADR 0008): an owner's request records the upload
// as quarantined, and this checker, running as app_service like a background worker, takes each one, runs
// the checks and stores the result. Only app_service may write a check result (migration 13), so no owner
// can mark their own file clean. One document at a time, locked with SKIP LOCKED, so several API instances
// never check the same file. If the store or the scanner cannot be reached, the transaction rolls back and
// the document waits for the next round.
@Injectable()
export class DocumentChecker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('DocumentChecker');
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<number> | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly intake: DocumentIntake,
    @Inject(DOCUMENT_CHECK_INTERVAL) private readonly intervalMs: number,
  ) {}

  onApplicationBootstrap(): void {
    if (this.intervalMs === 0) return;
    this.timer = setInterval(() => void this.runOnce().catch(() => undefined), this.intervalMs);
    this.timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer !== undefined) clearInterval(this.timer);
    await this.running?.catch(() => undefined);
  }

  // Checks waiting documents until none is left or one cannot be checked now. Returns how many it settled.
  runOnce(max = 20): Promise<number> {
    if (this.running !== null) return this.running;
    this.running = this.drain(max).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async drain(max: number): Promise<number> {
    let settled = 0;
    while (settled < max) {
      try {
        if (!(await this.checkOne())) break;
        settled += 1;
      } catch (e) {
        this.log.warn(`document check postponed: ${(e as Error).message}`);
        break;
      }
    }
    return settled;
  }

  private checkOne(): Promise<boolean> {
    return this.db.transaction({ role: 'app_service', requestId: 'document-checker' }, async (client) => {
      const rows = await client.query<Quarantined>(
        `SELECT id, storage_key, sha256, uploaded_by FROM identity.documents
          WHERE scan_status = 'quarantined' ORDER BY uploaded_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
      );
      const doc = rows.rows[0];
      if (doc === undefined) return false;
      const result = await this.intake.admit(doc.uploaded_by ?? '', doc.storage_key, doc.sha256);
      if (result.status === 'clean') {
        await client.query(
          `UPDATE identity.documents SET scan_status = 'clean', checked_at = now(), storage_key = $2, content_type = $3,
                  size_bytes = $4, data_key_enc = $5, key_version = $6 WHERE id = $1`,
          [doc.id, result.storageKey, result.contentType, result.sizeBytes, result.dataKeyEnc, result.keyVersion],
        );
      } else {
        const detail = result.status === 'missing' ? 'No file arrived for this upload. Upload it again.' : result.detail;
        await client.query(`UPDATE identity.documents SET scan_status = 'refused', checked_at = now(), scan_detail = $2 WHERE id = $1`, [doc.id, detail]);
      }
      return true;
    });
  }
}
