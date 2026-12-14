# Runs the module against a mocked AWS provider: no account or credentials needed. Run with
# `tofu test` in infra/modules/environment. Each run checks a rule the module promises.

mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["af-south-1a", "af-south-1b", "af-south-1c"] }
  }
  mock_data "aws_region" {
    defaults = { region = "af-south-1" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "111122223333" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:af-south-1:111122223333:key/00000000-0000-0000-0000-000000000000" }
  }
  mock_resource "aws_db_instance" {
    defaults = {
      master_user_secret = [{
        secret_arn    = "arn:aws:secretsmanager:af-south-1:111122223333:secret:rds-mock"
        kms_key_id    = "arn:aws:kms:af-south-1:111122223333:key/00000000-0000-0000-0000-000000000000"
        secret_status = "active"
      }]
    }
  }
}

mock_provider "random" {
  mock_resource "random_password" {
    defaults = { result = "mockredisauthtokenmockredisauthtokenmockredisauthtokenmockredis0" }
  }
}

variables {
  environment             = "staging"
  postgres_instance_class = "db.t4g.small"
  postgres_multi_az       = false
  redis_node_type         = "cache.t4g.micro"
}

run "network_tiers" {
  command = apply # mocked: nothing reaches AWS, but resource ids get values

  # Mocked ids are arbitrary and can repeat, so the route tables get known ids to compare.
  override_resource {
    target = aws_route_table.data
    values = { id = "rtb-data" }
  }

  override_resource {
    target = aws_route_table.app
    values = { id = "rtb-app" }
  }

  assert {
    condition     = length(aws_subnet.public) == 2 && length(aws_subnet.app) == 2 && length(aws_subnet.data) == 2
    error_message = "Each of the two zones needs a public, an app and a data subnet."
  }

  assert {
    condition     = length(aws_nat_gateway.main) == 2
    error_message = "Without single_nat_gateway every zone gets its own NAT gateway."
  }

  assert {
    condition     = alltrue([for a in aws_route_table_association.data : a.route_table_id == "rtb-data"])
    error_message = "Data subnets must use the data route table."
  }

  assert {
    condition     = alltrue([for r in aws_route.app_nat : r.route_table_id == "rtb-app"])
    error_message = "Data subnets must have no route out: NAT routes belong to the app route tables only."
  }
}

run "single_nat_gateway" {
  command = plan

  variables {
    single_nat_gateway = true
  }

  assert {
    condition     = length(aws_nat_gateway.main) == 1 && length(aws_route.app_nat) == 2
    error_message = "One NAT gateway serves the app subnets of both zones."
  }
}

run "postgres_is_private_encrypted_and_backed_up" {
  command = plan

  assert {
    condition     = aws_db_instance.postgres.publicly_accessible == false
    error_message = "PostgreSQL must not be reachable from the internet."
  }

  assert {
    condition     = aws_db_instance.postgres.storage_encrypted && aws_db_instance.postgres.manage_master_user_password
    error_message = "PostgreSQL storage must be encrypted and the owner password kept by RDS."
  }

  assert {
    condition     = aws_db_instance.postgres.backup_retention_period >= 1 && aws_db_instance.postgres.deletion_protection
    error_message = "Point-in-time restore and deletion protection must be on by default (NFR-REL-02)."
  }

  assert {
    condition     = contains([for p in aws_db_parameter_group.postgres.parameter : "${p.name}=${p.value}"], "rds.force_ssl=1")
    error_message = "PostgreSQL must refuse connections without TLS."
  }

  assert {
    condition     = aws_db_instance.postgres.username == "mercado_owner"
    error_message = "The master user is the owner role that runs migrations (ADR 0003)."
  }
}

run "redis_is_encrypted_and_fails_over" {
  command = plan

  assert {
    condition     = aws_elasticache_replication_group.redis.transit_encryption_enabled && aws_elasticache_replication_group.redis.at_rest_encryption_enabled
    error_message = "Redis must encrypt in transit and at rest."
  }

  assert {
    condition     = aws_elasticache_replication_group.redis.automatic_failover_enabled && aws_elasticache_replication_group.redis.num_cache_clusters == 2
    error_message = "With one replica Redis fails over automatically."
  }
}

run "uploads_bucket_is_private_and_versioned" {
  command = plan

  assert {
    condition = alltrue([
      aws_s3_bucket_public_access_block.uploads.block_public_acls,
      aws_s3_bucket_public_access_block.uploads.block_public_policy,
      aws_s3_bucket_public_access_block.uploads.ignore_public_acls,
      aws_s3_bucket_public_access_block.uploads.restrict_public_buckets,
    ])
    error_message = "The uploads bucket must block every kind of public access."
  }

  assert {
    condition     = aws_s3_bucket_versioning.uploads.versioning_configuration[0].status == "Enabled"
    error_message = "Uploads must be versioned (Architecture 8.4)."
  }
}

run "images_are_immutable" {
  command = plan

  assert {
    condition     = alltrue([for r in aws_ecr_repository.unit : r.image_tag_mutability == "IMMUTABLE"])
    error_message = "Images are promoted unchanged, so tags must be immutable (Architecture 8.2)."
  }

  assert {
    condition     = toset(keys(aws_ecr_repository.unit)) == toset(["api", "web"])
    error_message = "The api and web units get a repository by default."
  }
}

run "backups_cannot_be_turned_off" {
  command = plan

  variables {
    postgres_backup_retention_days = 0
  }

  expect_failures = [var.postgres_backup_retention_days]
}

run "kyb_buckets_are_private_encrypted_and_quarantine_forgets" {
  command = plan

  assert {
    condition     = toset(keys(aws_s3_bucket.kyb)) == toset(["quarantine", "documents"])
    error_message = "KYB documents need a quarantine bucket and a documents bucket (ADR 0008)."
  }

  assert {
    condition = alltrue(flatten([for b in aws_s3_bucket_public_access_block.kyb : [
      b.block_public_acls, b.block_public_policy, b.ignore_public_acls, b.restrict_public_buckets,
    ]]))
    error_message = "KYB buckets must block every kind of public access."
  }

  assert {
    condition = alltrue([for c in aws_s3_bucket_server_side_encryption_configuration.kyb :
    one(c.rule).apply_server_side_encryption_by_default[0].sse_algorithm == "aws:kms"])
    error_message = "KYB buckets are encrypted at rest with the environment key (NFR-SEC-01)."
  }

  assert {
    condition     = toset(keys(aws_s3_bucket_versioning.kyb)) == toset(["documents"])
    error_message = "Documents are versioned; quarantine is not, so a deleted upload is gone."
  }

  assert {
    condition = anytrue([for r in aws_s3_bucket_lifecycle_configuration.kyb["quarantine"].rule :
    length(r.expiration) > 0 && r.expiration[0].days == 1])
    error_message = "Uploads the API never collected expire from quarantine after a day."
  }

  assert {
    condition = alltrue([for r in aws_s3_bucket_lifecycle_configuration.kyb["documents"].rule :
    length(r.expiration) == 0])
    error_message = "Checked documents never expire on their own."
  }

  assert {
    condition     = length(aws_s3_bucket_cors_configuration.quarantine) == 0
    error_message = "No browser origin may upload until one is named."
  }
}

run "uploads_come_only_from_named_https_origins" {
  command = plan

  variables {
    upload_origins = ["https://staging.example.rw"]
  }

  assert {
    condition     = one(aws_s3_bucket_cors_configuration.quarantine[0].cors_rule).allowed_origins == toset(["https://staging.example.rw"]) && one(aws_s3_bucket_cors_configuration.quarantine[0].cors_rule).allowed_methods == toset(["PUT"])
    error_message = "Only the named origin may PUT to quarantine."
  }
}

run "upload_origins_must_be_https" {
  command = plan

  variables {
    upload_origins = ["http://staging.example.rw"]
  }

  expect_failures = [var.upload_origins]
}
