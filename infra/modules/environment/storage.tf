# Private object storage for uploads: product images and KYB documents (Architecture 2 and 5.1).
# Versioned so a replaced or deleted file can be recovered (Architecture 8.4). No public access;
# files are served through short-lived signed URLs.

resource "aws_s3_bucket" "uploads" {
  bucket = "${local.name}-uploads-${local.account_id}"
}

resource "aws_s3_bucket_public_access_block" "uploads" {
  bucket                  = aws_s3_bucket.uploads.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "uploads" {
  bucket = aws_s3_bucket.uploads.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "uploads" {
  bucket = aws_s3_bucket.uploads.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "uploads" {
  bucket = aws_s3_bucket.uploads.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.main.arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "uploads" {
  bucket = aws_s3_bucket.uploads.id
  rule {
    id     = "abort-incomplete-uploads"
    status = "Enabled"
    filter {}
    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}

data "aws_iam_policy_document" "uploads" {
  statement {
    sid       = "DenyWithoutTls"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.uploads.arn, "${aws_s3_bucket.uploads.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "uploads" {
  bucket = aws_s3_bucket.uploads.id
  policy = data.aws_iam_policy_document.uploads.json

  depends_on = [aws_s3_bucket_public_access_block.uploads]
}

# KYB documents (ADR 0008, NFR-SEC-01). The browser uploads to the quarantine bucket through a short-lived
# signed URL; the API checks each file, encrypts it with its own data key and writes it to the documents
# bucket, then deletes the quarantine copy. Quarantine keeps nothing for long: what the API never collected
# expires after a day, and it is not versioned, so a deleted upload is gone. Documents are versioned like
# uploads. Both are private, encrypted with the environment key and reachable over TLS only.
locals {
  kyb_buckets = {
    quarantine = { versioned = false, expire_days = 1 }
    documents  = { versioned = true, expire_days = null }
  }
}

resource "aws_s3_bucket" "kyb" {
  for_each = local.kyb_buckets
  bucket   = "${local.name}-${each.key}-${local.account_id}"
}

resource "aws_s3_bucket_public_access_block" "kyb" {
  for_each                = local.kyb_buckets
  bucket                  = aws_s3_bucket.kyb[each.key].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "kyb" {
  for_each = local.kyb_buckets
  bucket   = aws_s3_bucket.kyb[each.key].id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "kyb" {
  for_each = { for k, v in local.kyb_buckets : k => v if v.versioned }
  bucket   = aws_s3_bucket.kyb[each.key].id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "kyb" {
  for_each = local.kyb_buckets
  bucket   = aws_s3_bucket.kyb[each.key].id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.main.arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "kyb" {
  for_each = local.kyb_buckets
  bucket   = aws_s3_bucket.kyb[each.key].id
  rule {
    id     = "abort-incomplete-uploads"
    status = "Enabled"
    filter {}
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
  dynamic "rule" {
    for_each = each.value.expire_days == null ? [] : [each.value.expire_days]
    content {
      id     = "expire-uncollected-uploads"
      status = "Enabled"
      filter {}
      expiration {
        days = rule.value
      }
    }
  }
}

# The browser PUTs to quarantine from the web app's origins. None until the domain is chosen.
resource "aws_s3_bucket_cors_configuration" "quarantine" {
  count  = length(var.upload_origins) > 0 ? 1 : 0
  bucket = aws_s3_bucket.kyb["quarantine"].id
  cors_rule {
    allowed_methods = ["PUT"]
    allowed_origins = var.upload_origins
    allowed_headers = ["content-type"]
    max_age_seconds = 300
  }
}

data "aws_iam_policy_document" "kyb" {
  for_each = local.kyb_buckets
  statement {
    sid       = "DenyWithoutTls"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.kyb[each.key].arn, "${aws_s3_bucket.kyb[each.key].arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "kyb" {
  for_each = local.kyb_buckets
  bucket   = aws_s3_bucket.kyb[each.key].id
  policy   = data.aws_iam_policy_document.kyb[each.key].json

  depends_on = [aws_s3_bucket_public_access_block.kyb]
}
