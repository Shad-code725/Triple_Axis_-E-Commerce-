import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../common/access';
import { DatabaseService } from '../db/database.service';
import { NoTransaction } from '../db/transaction.interceptor';
import { NoRateLimit } from '../rate-limit/rate-limit';
import { RedisService } from '../redis/redis.service';

@Controller()
@Public()
@NoTransaction()
@NoRateLimit()
export class HealthController {
  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
  ) {}

  @Get('healthz')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  // Ready only when PostgreSQL and Redis both answer.
  @Get('readyz')
  async ready(@Res({ passthrough: true }) res: Response): Promise<{ status: 'ok' | 'unavailable' }> {
    const [db, redis] = await Promise.all([this.db.ping(), this.redis.ping()]);
    if (db && redis) return { status: 'ok' };
    res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return { status: 'unavailable' };
  }
}
