variable "environment" {
  description = "Environment name, used in resource names and tags (Architecture 8.1: dev, staging, production)."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,15}$", var.environment))
    error_message = "environment must be 2 to 16 lowercase letters, digits or hyphens."
  }
}

variable "vpc_cidr" {
  description = "Address range of the environment's VPC. Split into public, app and data subnets per zone."
  type        = string
  default     = "10.20.0.0/16"
}

variable "availability_zone_count" {
  description = "Zones to spread subnets over. Two is the minimum for RDS and a highly available Redis."
  type        = number
  default     = 2

  validation {
    condition     = var.availability_zone_count >= 2 && var.availability_zone_count <= 3
    error_message = "availability_zone_count must be 2 or 3."
  }
}

variable "single_nat_gateway" {
  description = "One NAT gateway for all zones (cheaper, one zone's outage cuts egress) instead of one per zone."
  type        = bool
  default     = false
}

variable "postgres_instance_class" {
  description = "RDS instance class for PostgreSQL."
  type        = string
}

variable "postgres_allocated_storage_gb" {
  description = "Initial PostgreSQL storage in GB; storage autoscaling grows it up to four times this."
  type        = number
  default     = 20
}

variable "postgres_multi_az" {
  description = "Run a standby PostgreSQL instance in a second zone."
  type        = bool
}

variable "postgres_backup_retention_days" {
  description = "Days of daily snapshots and write-ahead log kept for point-in-time restore (Architecture 8.4, NFR-REL-02)."
  type        = number
  default     = 7

  validation {
    condition     = var.postgres_backup_retention_days >= 1
    error_message = "Backups must stay on: the 15-minute recovery point needs point-in-time restore."
  }
}

variable "deletion_protection" {
  description = "Refuse to delete the database and keep a final snapshot. Turn off only to tear down an environment on purpose."
  type        = bool
  default     = true
}

variable "redis_node_type" {
  description = "ElastiCache node type."
  type        = string
}

variable "redis_replicas" {
  description = "Read replicas next to the primary. At least one gives automatic failover (Architecture 8.4: Redis highly available)."
  type        = number
  default     = 1
}

variable "container_units" {
  description = "Deployable units that get an image repository and a log group (ADR 0001 lists six; add each when it is built)."
  type        = set(string)
  default     = ["api", "web"]
}

variable "log_retention_days" {
  description = "How long CloudWatch keeps application logs."
  type        = number
  default     = 30
}

variable "upload_origins" {
  description = "Web app origins allowed to upload KYB documents to the quarantine bucket (https://...). Empty until the domain is chosen."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for o in var.upload_origins : can(regex("^https://[a-z0-9.-]+$", o))])
    error_message = "Each upload origin must be https://<host>, with no path."
  }
}
