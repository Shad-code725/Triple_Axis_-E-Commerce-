# PostgreSQL 17, the system of record (ADR 0001). The schema needs 13 or later (db/README.md).
# Recovery (Architecture 8.4, NFR-REL-02): automated backups with continuous log archiving give
# point-in-time restore to within 5 minutes, inside the 15-minute recovery point.

resource "aws_db_subnet_group" "main" {
  name       = local.name
  subnet_ids = aws_subnet.data[*].id
}

resource "aws_db_parameter_group" "postgres" {
  name   = "${local.name}-postgres17"
  family = "postgres17"

  # Refuse connections without TLS (Architecture 5.1: TLS 1.2 or higher).
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }

  parameter {
    name  = "ssl_min_protocol_version"
    value = "TLSv1.2"
  }

  # Log statements slower than one second, to find queries that miss NFR-PERF-02.
  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }
}

resource "aws_db_instance" "postgres" {
  identifier     = local.name
  engine         = "postgres"
  engine_version = "17"
  instance_class = var.postgres_instance_class

  db_name  = "mercado"
  username = "mercado_owner"
  # RDS creates the owner's password and keeps it, rotated, in Secrets Manager. It runs migrations
  # only; the API logs in as a role that owns nothing (ADR 0003).
  manage_master_user_password   = true
  master_user_secret_kms_key_id = aws_kms_key.main.arn

  allocated_storage     = var.postgres_allocated_storage_gb
  max_allocated_storage = var.postgres_allocated_storage_gb * 4
  storage_type          = "gp3"
  storage_encrypted     = true
  kms_key_id            = aws_kms_key.main.arn

  multi_az               = var.postgres_multi_az
  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.postgres.id]
  publicly_accessible    = false
  parameter_group_name   = aws_db_parameter_group.postgres.name

  backup_retention_period    = var.postgres_backup_retention_days
  backup_window              = "00:00-01:00" # 02:00-03:00 in Kigali
  maintenance_window         = "sun:01:30-sun:02:30"
  copy_tags_to_snapshot      = true
  auto_minor_version_upgrade = true

  deletion_protection       = var.deletion_protection
  skip_final_snapshot       = !var.deletion_protection
  final_snapshot_identifier = var.deletion_protection ? "${local.name}-final" : null

  performance_insights_enabled    = true
  performance_insights_kms_key_id = aws_kms_key.main.arn
  enabled_cloudwatch_logs_exports = ["postgresql", "upgrade"]
}
