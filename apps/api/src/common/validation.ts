import type { PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { ApiError } from './errors';

// Validates a request body against a zod schema. Failures are 422 validation_failed with one entry per
// field (DB spec 10.1); the field is the dotted path, so nested lines read as lines.0.quantity.
export class ZodBodyPipe<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  // Public so the OpenAPI document (src/openapi) can describe the body from the same schema.
  constructor(readonly schema: S) {}

  transform(value: unknown): z.output<S> {
    const parsed = this.schema.safeParse(value);
    if (parsed.success) return parsed.data;
    throw new ApiError(
      'validation_failed',
      undefined,
      parsed.error.issues.map((issue) => ({
        field: issue.path.length > 0 ? issue.path.map(String).join('.') : '(body)',
        code: issue.code,
        message: issue.message,
      })),
    );
  }
}
