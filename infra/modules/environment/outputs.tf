output "vpc_id" {
  value = aws_vpc.main.id
}

output "public_subnet_ids" {
  value = aws_subnet.public[*].id
}

output "app_subnet_ids" {
  value = aws_subnet.app[*].id
}

output "app_security_group_id" {
  description = "Security group for Fargate tasks; PostgreSQL and Redis accept connections only from it."
  value       = aws_security_group.app.id
}

output "postgres_endpoint" {
  value = aws_db_instance.postgres.endpoint
}

output "postgres_owner_secret_arn" {
  description = "Secret holding mercado_owner's password, managed and rotated by RDS. For migrations only."
  value       = aws_db_instance.postgres.master_user_secret[0].secret_arn
}

output "redis_primary_endpoint" {
  value = aws_elasticache_replication_group.redis.primary_endpoint_address
}

output "uploads_bucket" {
  value = aws_s3_bucket.uploads.bucket
}

output "kyb_buckets" {
  value = { for k, b in aws_s3_bucket.kyb : k => b.bucket }
}

output "secret_arns" {
  value = {
    redis_auth   = aws_secretsmanager_secret.redis_auth.arn
    api_database = aws_secretsmanager_secret.api_database.arn
    momo         = aws_secretsmanager_secret.momo.arn
    mfa_key      = aws_secretsmanager_secret.mfa_key.arn
    document_key = aws_secretsmanager_secret.document_key.arn
  }
}

output "image_repositories" {
  value = { for unit, repo in aws_ecr_repository.unit : unit => repo.repository_url }
}

output "ecs_cluster_name" {
  value = aws_ecs_cluster.main.name
}

output "task_execution_role_arn" {
  value = aws_iam_role.task_execution.arn
}

output "kms_key_arn" {
  value = aws_kms_key.main.arn
}
