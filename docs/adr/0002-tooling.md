# ADR 0002: Sprint 1 tooling inside the stack

- Status: Accepted
- Date: 2026-12-07
- Follows: ADR 0001 (decision D1)

## Context

ADR 0001 fixed the stack but left four tools open. Sprint 1 tasks 2, 5 and 8 (docs/SPRINT-1.md) need them.

## Decision

| Need | Choice | Why |
|---|---|---|
| Package manager and monorepo runner | pnpm workspaces with Turborepo | Strict workspace isolation; cached lint, typecheck and test tasks keep CI fast |
| Database migrations | Plain SQL run by node-pg-migrate | `db/schema/01..06` become the first six migrations unchanged, in load order. The schema relies on triggers, plpgsql functions and CHECK constraints, which an ORM would split into two styles. The 78 schema checks keep running against the same SQL |
| Infrastructure as code | OpenTofu (Terraform-compatible) | Works with any provider, so the D3 region decision stays open |
| Lint | ESLint with typescript-eslint (type-aware rules), Next.js and React Hooks rules, one config in `tooling/lint` | Next.js ships ESLint rules; type-aware rules catch unawaited promises in request handlers. Added in Sprint 1 task 3 |
| CI | GitHub Actions (`.github/workflows/ci.yml`) with `pnpm audit` and gitleaks | Architecture names GitHub-based CI; NFR-SEC-04 and NFR-SEC-05 need dependency and secret scans from R1 |
| Staging cloud (placeholder) | AWS af-south-1 (Cape Town) | Matches option B, "African cloud region", in Architecture 6.3, with managed PostgreSQL, Redis and S3 |

## Limits

- The staging region is a placeholder. D3 (ADR-10, due Sprint 5) decides production hosting under the DPPL. If counsel rules for in-country hosting (option A), staging moves too.
- typescript-eslint supports TypeScript up to 6.0 only. `tooling/lint` pins TypeScript 6.0.3 for the linter alone; builds and typechecks stay on 7. TypeScript 7 is a port of 6.0 with the same syntax. Drop the pin when typescript-eslint supports 7.
- Coverage gates (NFR-MNT-01: 70% on domain modules, 90% on payments and ledger) join CI with the first domain module; Sprint 1 has none yet. Container scans join CI with the first container image.
- No real personal data goes into staging under any option (Test Plan 3.1).
- Repository layout: `apps/web`, `apps/api`, `packages/shared` (docs/SPRINT-1.md task 2). Later deployable units (payments, realtime, worker, AI gateway) are added as `apps/*` when they are built.
