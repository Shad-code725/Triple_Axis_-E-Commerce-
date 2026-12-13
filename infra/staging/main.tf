# Staging (Architecture 8.1): production-like rehearsal with synthetic data and the MoMo sandbox.
# The region is the ADR 0002 placeholder until decision D3 (due Sprint 5) settles hosting under the DPPL.

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
  }

  # Bucket and region come from backend.hcl (see backend.hcl.example and infra/README.md).
  backend "s3" {
    key          = "staging/terraform.tfstate"
    encrypt      = true
    use_lockfile = true
  }
}

variable "region" {
  description = "AWS region. af-south-1 (Cape Town) is a placeholder until decision D3."
  type        = string
  default     = "af-south-1"
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project     = "mercado-atlas"
      Environment = "staging"
      ManagedBy   = "opentofu"
      Source      = "infra/staging"
    }
  }
}

module "environment" {
  source = "../modules/environment"

  environment = "staging"
  vpc_cidr    = "10.20.0.0/16"

  # Production-like in shape, smaller in size: one NAT gateway and one PostgreSQL instance, but Redis
  # keeps a replica so failover behaves as in production.
  single_nat_gateway             = true
  postgres_instance_class        = "db.t4g.small"
  postgres_multi_az              = false
  postgres_backup_retention_days = 7
  redis_node_type                = "cache.t4g.micro"
  redis_replicas                 = 1
  log_retention_days             = 30
}

output "environment" {
  value = module.environment
}
