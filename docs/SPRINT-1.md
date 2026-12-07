# Sprint 1 (Release R1, foundation)

From Project Plan 4.1: repository, CI, infrastructure as code, six database modules, API conventions, audit log.
Outside the code, start in the same sprint: MoMo sandbox request, brief counsel with the SRS 10.3 questions, choose the SMS gateway.

## Engineering tasks
1. Confirm ADR-01 and the stack (decision D1); record the outcome in `docs/adr/0001-stack.md`
2. Monorepo: `apps/web` (Next.js), `apps/api` (Node + TypeScript modules), `packages/shared` (types, money, ids)
3. CI: lint, typecheck, unit tests, and `pnpm db:check` (schema, RLS and migration checks) on every PR
4. Local environment: docker compose with PostgreSQL 13+, Redis, object storage emulator
5. Database migrations: turn `db/schema/01..06` into the chosen migration tool, keeping load order; add RLS policies (pattern in DB spec section 1)
6. API conventions: error format, pagination, idempotency-key middleware, request IDs, role guard
7. Audit log module with the hash chain from `db/schema`
8. Infrastructure as code for staging (hosting region is decision D3, due Sprint 5; use a placeholder)
9. Seed script with Kigali demo data and RWF amounts (SRS 10.2)

## Not in this sprint
Payments (build starts Sprint 8), auctions (R3), AI assistants (R3), seller webhooks (R4).
