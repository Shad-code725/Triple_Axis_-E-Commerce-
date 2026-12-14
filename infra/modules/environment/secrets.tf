# Secrets live in Secrets Manager, separate per environment (Architecture 5.1). Values that this code
# cannot know (the API role's password, the MoMo sandbox keys) are created empty and filled by hand;
# tasks read them at start through the execution role.

resource "aws_secretsmanager_secret" "redis_auth" {
  name        = "${local.name}/redis-auth"
  description = "Redis auth token for ${local.name}"
  kms_key_id  = aws_kms_key.main.arn
}

resource "aws_secretsmanager_secret_version" "redis_auth" {
  secret_id     = aws_secretsmanager_secret.redis_auth.id
  secret_string = random_password.redis_auth.result
}

resource "aws_secretsmanager_secret" "api_database" {
  name        = "${local.name}/api-database"
  description = "Password of mercado_api, the API's login role that owns nothing (ADR 0003). Set by hand."
  kms_key_id  = aws_kms_key.main.arn
}

# The key that encrypts authenticator-app secrets (NFR-SEC-03, ADR 0007): 32 random bytes, base64, read by
# the API as MFA_ENCRYPTION_KEY. Set by hand (openssl rand -base64 32), so it is never in OpenTofu state.
resource "aws_secretsmanager_secret" "mfa_key" {
  name        = "${local.name}/mfa-key"
  description = "AES-256 key for authenticator secrets in ${local.name}. Set by hand; rotating it needs MFA_KEY_VERSION raised."
  kms_key_id  = aws_kms_key.main.arn
}

# The key that encrypts KYB documents and ID and TIN numbers (NFR-SEC-01, ADR 0008): 32 random bytes,
# base64, read by the API as DOCUMENT_ENCRYPTION_KEY. Set by hand, so it is never in OpenTofu state.
resource "aws_secretsmanager_secret" "document_key" {
  name        = "${local.name}/document-key"
  description = "AES-256 key for KYB documents and ID numbers in ${local.name}. Set by hand; rotating it needs DOCUMENT_KEY_VERSION raised and the lookup hashes recomputed."
  kms_key_id  = aws_kms_key.main.arn
}

# The payments service keeps its own credentials (Architecture 1 and 5.1). Sandbox only outside
# production (Architecture 8.1).
resource "aws_secretsmanager_secret" "momo" {
  name        = "${local.name}/momo"
  description = "MTN MoMo ${var.environment == "production" ? "live" : "sandbox"} credentials for the payments service. Set by hand."
  kms_key_id  = aws_kms_key.main.arn
}
