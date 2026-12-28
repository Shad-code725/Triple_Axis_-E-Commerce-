# The shared demo database (Supabase)

One PostgreSQL database that the whole team can reach, for demos and testing with **synthetic data only** (ADR 0010). Production and staging hosting wait for decision D3; nothing here changes them.

| | |
|---|---|
| Project | `mercado-atlas` in the Supabase organisation |
| Region | eu-central-1 (Frankfurt) |
| PostgreSQL | 17 |
| Schema | migrations `01` to `17` applied, recorded in `public.pgmigrations` |
| Demo data | not loaded yet: step 3 |

Never put a real person's name, phone number, ID or document here. The data is stored outside Rwanda, and the DPPL question is still with counsel.

## 1. Get the connection string

In the Supabase dashboard, open the project and press **Connect**. Choose **Session pooler** (port 5432). The direct connection needs IPv6, which many home and office networks lack. The string looks like this:

```
postgres://postgres.<project ref>:<password>@<pooler host>:5432/postgres
```

The password is the database password set when the project was made. If nobody has it, reset it under Project Settings, Database. Keep it out of the repository, chat and screenshots: put it only in your own `.env` or your terminal.

Connections must use TLS. Download the CA certificate under Project Settings, Database, SSL Configuration, and add it to the string: `?sslmode=verify-full&sslrootcert=/path/to/prod-ca-2021.crt`.

## 2. Create the API's login role

The API connects as a role that owns nothing and switches to `app_public`, `app_user` or `app_service` in each transaction (ADR 0003). In the dashboard's SQL editor, with a password you choose:

```sql
CREATE ROLE mercado_api LOGIN PASSWORD '<a long random password>';
GRANT app_public, app_user, app_service TO mercado_api;
```

Through the session pooler this role signs in as `mercado_api.<project ref>`.

## 3. Load the demo world (once)

From a clone of the repository, as the owner role (`postgres`), on your own computer:

```
DATABASE_URL="<connection string from step 1>" pnpm --filter @mercado-atlas/db seed
```

It makes the Kigali demo world: 26 people, 14 organisations, 20 categories, 200 products and 48 sample orders marked `DEMO-`, with no payments. It refuses to run a second time. The seeded people have no passwords, so nobody can sign in as them. `pnpm local:demo-accounts` refuses any database that is not on your own machine, so sign-in accounts here are made by signing up through the web app (step 4), with test details only.

## 4. Point the API at it

In your `.env`:

```
DATABASE_URL=postgres://mercado_api.<project ref>:<role password>@<pooler host>:5432/postgres?sslmode=verify-full&sslrootcert=/path/to/prod-ca-2021.crt
MIGRATION_DATABASE_URL=<connection string from step 1>
```

Redis, file storage and the virus scanner still run locally (`pnpm local:up`). Uploads of documents and product photos go to your local storage, not to Supabase.

## 5. New migrations

Add the file as usual (`db/schema/18_...sql`, see CLAUDE.md). Then, as the owner:

```
DATABASE_URL="<connection string from step 1>" pnpm --filter @mercado-atlas/db migrate
```

node-pg-migrate reads `public.pgmigrations` and applies only what is new.

## Not tested from the repository

The schema was applied and checked through Supabase's own tools: 59 tables, all with row-level security, 171 policies, and no access for Supabase's `anon` and `authenticated` roles. Steps 1 to 5 connect from your computer and have not yet been run end to end. Report what fails and this page will be corrected.

## Resetting

The audit log refuses `TRUNCATE` and deletes (migration 16), so there is no quick wipe. Make a new project, or drop the six schemas (`identity`, `catalog`, `orders`, `payments`, `rfq`, `platform`) and `public.pgmigrations` as the owner, then migrate and seed again.
