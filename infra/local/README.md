# Local environment

Sprint 1 task 4. `compose.yaml` at the repository root runs the three services ADR 0001 names, plus the malware scanner for uploads (ADR 0008):

| Service | Image | Address | Stands in for |
|---|---|---|---|
| `postgres` | `postgres:17-alpine` | `127.0.0.1:5432`, database `mercado` | managed PostgreSQL (13 or later) |
| `redis` | `redis:8-alpine` | `127.0.0.1:6379` | managed Redis (cache, queues, pub/sub) |
| `objects` | `chrislusf/seaweedfs:4.57` | `127.0.0.1:8333`, buckets `mercado-uploads`, `mercado-quarantine`, `mercado-documents` | S3 (private buckets, signed URLs) |
| `clamav` | `clamav/clamav:1.4` | `127.0.0.1:3310` (clamd) | the malware scanner in staging |

Every password and key here is a local placeholder, and every port binds to 127.0.0.1 only.

## Start

Needs Docker with Compose v2, Node 22 or later, and pnpm.

```
pnpm install
cp .env.example .env
pnpm local:up       # start the three services and wait until each is healthy
pnpm local:setup    # migrate, grant the API role, seed the demo world
pnpm --filter @mercado-atlas/shared --filter @mercado-atlas/api build
pnpm --filter @mercado-atlas/api start   # http://localhost:3001/readyz answers {"status":"ok"}
```

To sign in by hand, run `pnpm local:demo-accounts` once the API is up: it registers one account per role through the API and grants the staff roles (see `docs/TRY-IT-LOCALLY.md`). It refuses any database or API that is not on this machine.

`pnpm local:setup` is safe to run again. It applies only new migrations, repeats the grants, and seeds only an empty database.

## Stop and reset

```
pnpm local:down     # stop; data stays in the volumes
pnpm local:reset    # delete the volumes and start empty, then run pnpm local:setup again
```

## Database roles

- `mercado_owner` owns the tables. It runs migrations and the seed, through `MIGRATION_DATABASE_URL`.
- `mercado_api` is the API's login (`DATABASE_URL`). It owns nothing and inherits nothing, so it can read no table directly. `postgres/01-api-role.sql` creates it with the volume, and `pnpm local:setup` grants it `app_public`, `app_user` and `app_service`, which every request transaction switches to (ADR 0003, ADR 0004).

## Readiness

`/healthz` answers while the process runs. `/readyz` answers 200 only while PostgreSQL and Redis both respond, and 503 otherwise. The API starts with either one down and becomes ready when it returns.

## Object storage

SeaweedFS runs in its single-process `mini` mode, with the access key from `s3.json`. The bucket is private: unsigned requests get 403. MinIO was the usual choice, but its images are no longer published on Docker Hub. KYB documents use the quarantine and documents buckets (ADR 0008): the browser uploads to quarantine through a signed URL, and the API moves each checked file, encrypted, to documents. `mercado-uploads` waits for product photos.

ClamAV starts with the signatures shipped in its image and updates them when it can reach the ClamAV mirror. Loading them takes about a minute on a slow machine, and the container needs about 1.5 GB of memory. Without `CLAMAV_HOST` the API passes no document.
