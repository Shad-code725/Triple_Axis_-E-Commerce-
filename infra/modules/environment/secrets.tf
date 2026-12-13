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

# The payments service keeps its own credentials (Architecture 1 and 5.1). Sandbox only outside
# production (Architecture 8.1).
resource "aws_secretsmanager_secret" "momo" {
  name        = "${local.name}/momo"
  description = "MTN MoMo ${var.environment == "production" ? "live" : "sandbox"} credentials for the payments service. Set by hand."
  kms_key_id  = aws_kms_key.main.arn
}
