# ADR 0001: Modular core and stack (decision D1)

- Status: Accepted
- Date: 2026-12-07
- Decided by: product team, at the start of Sprint 1 (Project Plan section 6, D1)
- Confirms: Architecture ADR-01 to ADR-09, which were all marked Proposed

## Context

The SRS (2.5) names microservices as the stack baseline. The System Architecture and Design document (ADR-01) proposes a modular core instead, splitting out only the parts that scale or fail differently. A team of four has to run whatever is chosen. Every later sprint builds on this decision, so the Project Plan requires it in Sprint 1.

## Decision

The architecture is accepted as proposed:

| Area | Choice | Architecture ADR |
|---|---|---|
| Shape | One modular core plus separate payments, realtime, worker and AI gateway units: six deployment units in all | ADR-01 |
| Language | TypeScript across front end and back end | ADR-02 |
| Front end | One Next.js app (React, Tailwind) with route groups: shop, business, enterprise, console, admin | Architecture section 2 |
| API | Node.js, TypeScript and a NestJS-style module framework; nine domain modules | Architecture sections 2 and 3 |
| System of record | PostgreSQL, including the ledger, with a transactional outbox | ADR-03 |
| Search | PostgreSQL full-text plus trigram matching at launch | ADR-04 |
| Sessions | Server-side sessions in HttpOnly cookies, not long-lived browser tokens | ADR-05 |
| Money | Integers with a currency code | ADR-06 |
| Credit | Sellers carry credit risk; the platform tracks terms | ADR-07 |
| Assistants | Read-only tools and drafts; a human confirms every change | ADR-08 |
| Auction clocks | Server time, with end times stored in the database | ADR-09 |
| Cache, queues, realtime | Redis, with a WebSocket gateway over Redis pub/sub | Architecture section 2 |
| Files | S3-compatible object storage, private buckets, signed URLs | Architecture section 2 |
| Testing | Vitest, Supertest and Testcontainers, Playwright, k6 | Test Plan section 2 |

Module rules (Architecture section 3) are binding. A module reads another module's data only through its interface or events. Cross-module foreign keys point only at `identity.users` and `identity.organisations`. Dependencies run one way.

## Not decided here

- ADR-10: hosting region and AI data-flow level. Decision D3, due Sprint 5. Staging uses a placeholder until then.
- ADR-11: who may hold buyer funds. Decision D2, due Sprint 5.
- Tooling inside the stack: package manager and monorepo runner, migration tool, infrastructure-as-code tool, cloud provider for staging. These are recorded in ADR 0002.

## Consequences

- The SRS 2.5 wording ("microservices") is superseded by this ADR. The SRS change log should record that.
- Four units (payments, realtime, worker, AI gateway) are separate deployables from the start. Every other module ships in the core API and can be split out later without rewriting callers.
- CI must enforce module boundaries, because they are not process boundaries inside the core API.
