import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { from, lastValueFrom, type Observable } from 'rxjs';
import { writeAudit } from '../audit/audit.service';
import { ApiError } from '../common/errors';
import { type ApiRequest, requestContext } from '../common/request-context';
import { DatabaseService } from './database.service';

export const NO_TRANSACTION = 'mercado-atlas:no-transaction';

// For probes and anything that must not hold a connection while it runs (outside provider calls, ADR 0004).
export const NoTransaction = () => SetMetadata(NO_TRANSACTION, true);

// Wraps every handler in one transaction, under the role the access guard chose. Guards run before
// interceptors, so req.dbRole, req.orgId and req.principal are settled here. Route interceptors such as
// the idempotency one run inside this transaction.
@Injectable()
export class TransactionInterceptor implements NestInterceptor {
  constructor(
    private readonly db: DatabaseService,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const skip = this.reflector.getAllAndOverride<boolean | undefined>(NO_TRANSACTION, [context.getHandler(), context.getClass()]);
    if (skip === true) return next.handle();

    const req = context.switchToHttp().getRequest<ApiRequest>();
    const settings = {
      role: req.dbRole ?? 'app_public',
      orgId: req.orgId,
      userId: req.principal?.userId,
      requestId: req.requestId,
    };
    const run = async () => {
      try {
        return await this.db.transaction(settings, async (client) => {
          const store = requestContext.getStore() ?? { requestId: req.requestId };
          return requestContext.run({ ...store, db: client, userId: settings.userId, orgId: settings.orgId }, () => lastValueFrom<unknown, undefined>(next.handle(), { defaultValue: undefined }));
        });
      } catch (e) {
        // The request rolled back and its connection is free again: a refusal that must be audited is
        // written now, under the same role and caller, before the error reaches the client.
        if (e instanceof ApiError && e.refusalAudit !== undefined) {
          const audit = e.refusalAudit;
          await this.db.transaction(settings, (client) => writeAudit(client, settings, audit));
        }
        throw e;
      }
    };
    return from(run());
  }
}
