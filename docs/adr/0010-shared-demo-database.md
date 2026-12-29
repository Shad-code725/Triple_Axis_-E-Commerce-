# ADR 0010: A shared demo database on Supabase

- Status: Proposed
- Date: 2026-12-28
- Proposed by: engineering, at the product owner's request ("Let's add database", hosting chosen: Supabase)
- Follows: ADR 0002 (node-pg-migrate), ADR 0003 (row-level security), ADR 0006 (staging infrastructure)
- Not to be confused with Architecture ADR-10 (production hosting region, decision D3), which this does not decide

## Context

The team has two databases today: the local one each person runs in Docker (`compose.yaml`) and the staging PostgreSQL planned on AWS in af-south-1 (ADR 0006), which cannot be created until there is an AWS account. Nobody can show the product on a database that others reach, or test against one shared copy of the data.

Where personal data may be stored is not decided. The SRS (10.3, question 3) and the Architecture (6.3) leave the hosting region to counsel under the DPPL, and decision D3 is due in Sprint 5. Supabase offers no region in Africa.

The Project Plan (section 3) admits new work only through a change request. This changes no requirement and displaces no sprint work, but the product owner decides whether it needs one.

## Decision (proposed)

| Question | Choice | Why |
|---|---|---|
| What | One Supabase project, `mercado-atlas`, used as a shared demo and test database | The product owner chose hosted Supabase. It is plain PostgreSQL 17, which our migrations need, with no account setup beyond the organisation's existing free plan |
| Region | eu-central-1 (Frankfurt) | Supabase has no African region. Frankfurt is the region of the organisation's other project and among the closest to Kigali |
| Data | Synthetic only: the demo world from `db/seed` and test accounts | Data in Frankfurt is stored outside Rwanda. Until counsel rules on D3, no real person's data goes here |
| Schema | The same migrations, `db/schema/01` to `17`, applied unchanged | One schema everywhere. Every rule the database holds (row-level security, order states, bid guards, the verification lock, append-only ledger and audit log) holds here too |
| Migration record | node-pg-migrate's `public.pgmigrations` holds the 17 applied migrations | A later `migrate` run applies only new files. Supabase's own record (`supabase_migrations`) also lists them, because they were applied through Supabase's tools |
| Access | Our six schemas are not exposed through Supabase's Data API; its `anon` and `authenticated` roles hold no grant on them | The only way in is our API, with the role checks of ADR 0004 and the roles of ADR 0003. The anonymous key Supabase issues reaches none of our tables |
| API login | A login role `mercado_api` that owns nothing and is a member of `app_public`, `app_user` and `app_service`, as locally | ADR 0003 unchanged. Its password is set by the product owner in the Supabase dashboard and never written to the repository |

Production and staging hosting are unchanged: ADR 0006 stays the plan, and D3 decides the region.

## Consequences

- Synthetic data only, on every screen that writes to this database. A demo that lets outside people sign up would collect real phone numbers and names: that waits for D3.
- Supabase's security advisor reports 14 warnings that functions without `SECURITY DEFINER` (for example `platform.forbid_change`, `platform.current_user_id`) do not pin `search_path`. They run with the caller's rights, so the warning is about a caller who can create objects in our schemas, which the application roles cannot. Decided 29 December 2026 (Sprint 5 task 9): migration 19 pins 12 of them; `platform.current_org_id()` and `platform.current_user_id()` stay unpinned so the row-level security policies can inline them, and the advisor's two remaining warnings on them are accepted (reasons in `db/schema/19_search_path.sql`). This database gets migration 19 when it is next migrated.
- The audit log cannot be truncated or purged here either (migration 16). Resetting the demo means a new project, or dropping and recreating the six schemas as the owner and migrating again.
- The free plan pauses a project after a week without use and has limited storage and connections. It is for demos, not load tests.
- Uploaded files (documents, product photos) still need object storage and the virus scanner. This database does not provide them; screens that upload need the local environment until staging exists.
- Setup steps: `docs/SHARED-DATABASE.md`.
