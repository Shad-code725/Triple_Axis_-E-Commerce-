import { Controller, Get } from '@nestjs/common';

@Controller()
export class HealthController {
  @Get('healthz')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  // Readiness gains database and Redis checks when those connections exist (Sprint 1 task 4).
  @Get('readyz')
  ready(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
