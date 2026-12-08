import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../common/access';
import { DatabaseService } from '../db/database.service';
import { NoTransaction } from '../db/transaction.interceptor';

@Controller()
@Public()
@NoTransaction()
export class HealthController {
  constructor(private readonly db: DatabaseService) {}

  @Get('healthz')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  // Redis joins this check when the cache exists (Sprint 1 task 4).
  @Get('readyz')
  async ready(@Res({ passthrough: true }) res: Response): Promise<{ status: 'ok' | 'unavailable' }> {
    if (await this.db.ping()) return { status: 'ok' };
    res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return { status: 'unavailable' };
  }
}
