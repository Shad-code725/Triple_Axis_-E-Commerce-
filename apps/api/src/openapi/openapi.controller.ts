import { Controller, Get } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { Public } from '../common/access';
import { openApiDocument } from './document';
import { routesOf } from './routes';

// GET /api/v1/openapi.json (DB spec 11, Caller Public; FR-INT-13, TC-INT-13). Built once from the routes
// as registered.
@Controller()
export class OpenApiController {
  private document: Record<string, unknown> | undefined;

  constructor(private readonly modules: ModulesContainer) {}

  @Get('openapi.json') @Public()
  get(): Record<string, unknown> {
    this.document ??= openApiDocument(routesOf(this.modules));
    return this.document;
  }
}
