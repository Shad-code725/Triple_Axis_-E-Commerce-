# Mercado Atlas database

PostgreSQL schema for Mercado Atlas, as published in the Database Schema and API Specification (sections 3 to 8), plus the smoke test that was run against it.

## Contents

- `schema/01_identity.sql` to `schema/06_platform.sql`: the schema in load order. Each file depends on the ones before it.
- `mercado_atlas_schema.sql`: the same six files joined into one script, for `psql -f`.
- `tests/test_schema.cjs`: loads the six files on an in-memory PostgreSQL (PGlite) and runs 78 checks on the rules the schema claims: trust decay, stock reservations, price lookup, order status guard, ledger balance, append-only tables, auction bid rules and anti-sniping, audit hash chain and row-level security.

## Run the checks

```
npm install @electric-sql/pglite
node tests/test_schema.cjs schema
```

Expected last line: `78 checks passed, 0 failed`.

## Load into PostgreSQL

```
psql -d mercado -f mercado_atlas_schema.sql
```

The schema needs PostgreSQL 13 or later (`gen_random_uuid()` and `sha256()` are built in). It creates the schemas `platform`, `identity`, `catalog`, `orders`, `payments` and `rfq`.

## Not included

Row-level security policies are shown as a pattern in section 1 of the specification and are exercised by the test, but they are not part of these files. Webhook endpoint and delivery tables arrive with the seller API in release R4.
