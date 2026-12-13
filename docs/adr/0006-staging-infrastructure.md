# ADR 0006: Staging infrastructure on ECS Fargate

- Status: Accepted
- Date: 2026-12-13
- Decided by: product team, Sprint 1 task 8
- Follows: ADR 0001 (containers), ADR 0002 (OpenTofu, AWS af-south-1 placeholder)

## Context

The Architecture document (section 2) asks for containers and infrastructure as code but names no compute platform. Staging must be production-like, with synthetic data and the MoMo sandbox (section 8.1). Images are built once and promoted unchanged (8.2). The recovery point is 15 minutes, and Redis must be highly available (8.4). No container image and no AWS account exist yet.

## Decision

| Question | Choice | Why |
|---|---|---|
| Compute | ECS on Fargate | No servers or cluster to patch; rolling deploys and autoscaling built in; least operations work for a team of four |
| Scope of task 8 | Foundation only | Network, PostgreSQL, Redis, uploads bucket, secrets, image registries, ECS cluster, logs, state bucket. Services, load balancer, TLS certificates and deploys come with the first images |
| CI | Validate only | Format, validate and mocked-provider tests. Plan and apply wait for an AWS account and a GitHub OIDC role |
| Layout | One module per environment shape, a thin root per environment | Staging and production differ in sizes, not in shape |

Sizing for staging: PostgreSQL 17 on `db.t4g.small`, single zone; Redis 7.1 on `cache.t4g.micro` with one replica and automatic failover; one NAT gateway.

## Consequences

- af-south-1 is an opt-in region: enable it in the account before the first apply.
- D3 (hosting under the DPPL, due Sprint 5) can move staging. The module takes the region from its provider, so a move changes the root, not the module.
- The OpenTofu lock file (`.terraform.lock.hcl`) is generated and committed at the first `tofu init` with access to the OpenTofu registry.
- State holds the Redis auth token, so the state bucket is private, encrypted, versioned and TLS-only.
