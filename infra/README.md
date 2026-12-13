# Infrastructure

Sprint 1 task 8, decided in ADR 0006. OpenTofu (ADR 0002) defines the AWS foundation for staging in af-south-1, the placeholder region until decision D3.

| Directory | What it is |
|---|---|
| `bootstrap/` | The state bucket. Applied once per AWS account, with local state |
| `modules/environment/` | One environment: network, PostgreSQL, Redis, uploads bucket, secrets, image registries, ECS cluster, logs |
| `staging/` | The staging root: the module with staging sizes and the S3 backend |
| `local/` | Not OpenTofu: the docker compose environment for developers (task 4) |

## What the module builds

- **Network:** a VPC across two zones with three subnet tiers:
  - public: load balancer and NAT
  - app: Fargate tasks, reaching the internet through NAT
  - data: PostgreSQL and Redis, with no route out

  An S3 gateway endpoint keeps upload traffic off NAT. PostgreSQL and Redis accept connections only from the app security group.
- **PostgreSQL 17:**
  - private and encrypted with the environment's KMS key
  - TLS required (`rds.force_ssl`, TLS 1.2 minimum)
  - 7 days of point-in-time restore, which meets the 15-minute recovery point
  - deletion protection, with a final snapshot
  - The master user is `mercado_owner`, which runs migrations; RDS keeps its password in Secrets Manager. The API's `mercado_api` role is created as in `infra/local/postgres/01-api-role.sql`, and its password goes in the `api-database` secret.
- **Redis 7.1:** a primary and a replica in another zone with automatic failover, encrypted at rest and in transit, behind an auth token. The API connects with `rediss://`.
- **Uploads bucket:** private (all public access blocked), versioned, KMS-encrypted, TLS-only.
- **Secrets:** `redis-auth` (generated), plus `api-database` and `momo`, which are created empty and filled by hand. The payments service keeps its own MoMo credentials.
- **Containers:** an image repository per unit (immutable tags, scan on push), an ECS cluster with Container Insights, a log group per unit, and the task execution role.

## Checks without an AWS account

```
tofu fmt -check -recursive infra
tofu -chdir=infra/staging init -backend=false && tofu -chdir=infra/staging validate
tofu -chdir=infra/modules/environment init -backend=false && tofu -chdir=infra/modules/environment test
```

The tests run the module against a mocked AWS provider. They check that:
- data subnets have no route out
- PostgreSQL is private, encrypted, backed up and TLS-only
- Redis fails over and encrypts
- the uploads bucket is private and versioned
- image tags are immutable
- backups cannot be switched off

CI runs all of this in the Infrastructure job.

## First apply (once an AWS account exists)

1. Enable af-south-1 in the account (it is an opt-in region).
2. `tofu -chdir=infra/bootstrap init && tofu -chdir=infra/bootstrap apply`. Note the `state_bucket` output.
3. Copy `staging/backend.hcl.example` to `staging/backend.hcl` and set the bucket.
4. `tofu -chdir=infra/staging init -backend-config=backend.hcl`, then commit the generated `.terraform.lock.hcl`.
5. `tofu -chdir=infra/staging plan`, review, `apply`.
6. Fill the `api-database` and `momo` secrets. Create the `mercado_api` role with that password, then migrate as `mercado_owner`.

## Not yet included

- ECS services, task definitions and the load balancer with TLS certificates: they come with the first container images.
- GitHub OIDC role for plan and apply in CI: it comes with the AWS account.
- Dev and production roots: production waits for D3.
