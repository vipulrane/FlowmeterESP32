resource "aws_cloudfront_origin_access_control" "dashboard" {
  name                              = "${var.project_name}-dashboard-${var.environment}"
  description                       = "Private S3 access for the Aggavant dashboard."
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "dashboard" {
  enabled             = true
  default_root_object = "index.html"
  price_class         = "PriceClass_100"

  origin {
    domain_name              = aws_s3_bucket.dashboard.bucket_regional_domain_name
    origin_id                = "private-dashboard-s3"
    origin_access_control_id = aws_cloudfront_origin_access_control.dashboard.id
  }

  default_cache_behavior {
    target_origin_id       = "private-dashboard-s3"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true

    forwarded_values {
      query_string = false
      cookies {
        forward = "none"
      }
    }

    min_ttl                    = 0
    default_ttl                = 0
    max_ttl                    = 0
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }
}

resource "aws_cloudfront_response_headers_policy" "security" {
  name = "${var.project_name}-dashboard-security-${var.environment}"

  security_headers_config {
    content_security_policy {
      content_security_policy = "default-src 'self'; connect-src 'self' https://*.execute-api.${var.aws_region}.amazonaws.com https://*.auth.${var.aws_region}.amazoncognito.com https://cognito-idp.${var.aws_region}.amazonaws.com https://${aws_s3_bucket.firmware.bucket_regional_domain_name}; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'"
      override                = true
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
    strict_transport_security {
      access_control_max_age_sec = 63072000
      include_subdomains         = true
      preload                    = true
      override                   = true
    }
  }
}

resource "aws_s3_bucket_policy" "dashboard" {
  bucket = aws_s3_bucket.dashboard.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "AllowCloudFrontReadOnly"
      Effect    = "Allow"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.dashboard.arn}/*"
      Condition = {
        StringEquals = {
          "AWS:SourceArn" = aws_cloudfront_distribution.dashboard.arn
        }
      }
    }]
  })
}

locals {
  dashboard_files = setsubtract(
    fileset("${path.module}/../../AggavantDashboard", "**"),
    toset(["config.js", "data.js", "app.js"])
  )
}

resource "aws_s3_object" "dashboard" {
  for_each = local.dashboard_files

  bucket        = aws_s3_bucket.dashboard.id
  key           = each.value
  source        = "${path.module}/../../AggavantDashboard/${each.value}"
  etag          = filemd5("${path.module}/../../AggavantDashboard/${each.value}")
  cache_control = each.value == "production-app.js" ? "no-cache, no-store, must-revalidate" : null
  content_type = lookup({
    ".css"  = "text/css"
    ".html" = "text/html"
    ".jpeg" = "image/jpeg"
    ".js"   = "application/javascript"
    ".png"  = "image/png"
  }, lower(regex("\\.[^.]+$", each.value)), "application/octet-stream")
}

resource "aws_s3_object" "dashboard_config" {
  bucket       = aws_s3_bucket.dashboard.id
  key          = "config.js"
  content_type = "application/javascript"
  content = templatefile("${path.module}/dashboard-config.js.tftpl", {
    api_url          = aws_apigatewayv2_api.http.api_endpoint
    client_id        = aws_cognito_user_pool_client.dashboard.id
    user_pool_id     = aws_cognito_user_pool.users.id
    hosted_ui_domain = "https://${aws_cognito_user_pool_domain.dashboard.domain}.auth.${var.aws_region}.amazoncognito.com"
  })
}
