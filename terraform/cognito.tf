# ==============================================================================
# AWS Cognito User Pool for Role-Based Multi-Tenant Authentication
# ==============================================================================

resource "aws_cognito_user_pool" "pool" {
  name = "${var.project_name}-user-pool-${var.environment}"

  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]

  password_policy {
    minimum_length    = 8
    require_lowercase = true
    require_numbers   = true
    require_symbols   = false
    require_uppercase = true
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  admin_create_user_config {
    allow_admin_create_user_only = false
  }

  schema {
    name                = "dealerId"
    attribute_data_type = "String"
    mutable             = true
    required            = false
    string_attribute_constraints {
      min_length = 0
      max_length = 64
    }
  }

  schema {
    name                = "companyName"
    attribute_data_type = "String"
    mutable             = true
    required            = false
    string_attribute_constraints {
      min_length = 0
      max_length = 128
    }
  }
}

# SPA Web Client (No Client Secret for browser-based dashboard)
resource "aws_cognito_user_pool_client" "client" {
  name         = "${var.project_name}-web-client-${var.environment}"
  user_pool_id = aws_cognito_user_pool.pool.id

  generate_secret = false

  explicit_auth_flows = [
    "ALLOW_USER_SRP_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
    "ALLOW_USER_PASSWORD_AUTH",
    "ALLOW_ADMIN_USER_PASSWORD_AUTH"
  ]

  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true

  access_token_validity  = 24
  id_token_validity      = 24
  refresh_token_validity = 30

  token_validity_units {
    access_token  = "hours"
    id_token      = "hours"
    refresh_token = "days"
  }
}

# ------------------------------------------------------------------------------
# User Groups for 3-Tier RBAC Flowchart
# ------------------------------------------------------------------------------
resource "aws_cognito_user_group" "super_admin" {
  name         = "SuperAdmin"
  user_pool_id = aws_cognito_user_pool.pool.id
  description  = "Super Admin: Full fleet access, dealer provisioning, white-label branding"
  precedence   = 1
}

resource "aws_cognito_user_group" "dealer" {
  name         = "Dealer"
  user_pool_id = aws_cognito_user_pool.pool.id
  description  = "Dealer: Manage up to 5 customer users, view assigned telemetry, delegate edits"
  precedence   = 2
}

resource "aws_cognito_user_group" "end_user" {
  name         = "EndUser"
  user_pool_id = aws_cognito_user_pool.pool.id
  description  = "End User: Live telemetry monitoring, unit conversion, CSV/PDF reports"
  precedence   = 3
}

# ==============================================================================
# AWS Cognito Identity Pool (Federated Identities) for Zero-Key Browser Access
# ==============================================================================
resource "aws_cognito_identity_pool" "identity_pool" {
  identity_pool_name               = replace("${var.project_name}_identity_pool_${var.environment}", "-", "_")
  allow_unauthenticated_identities = true
  allow_classic_flow               = false

  cognito_identity_providers {
    client_id               = aws_cognito_user_pool_client.client.id
    provider_name           = aws_cognito_user_pool.pool.endpoint
    server_side_token_check = false
  }
}

# IAM Role for Authenticated / Dashboard Users (Read-only IoT Core stream)
resource "aws_iam_role" "cognito_authenticated_role" {
  name = "${var.project_name}-cognito-auth-role-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Principal = {
          Federated = "cognito-identity.amazonaws.com"
        }
        Action = "sts:AssumeRoleWithWebIdentity"
        Condition = {
          StringEquals = {
            "cognito-identity.amazonaws.com:aud" = aws_cognito_identity_pool.identity_pool.id
          }
          "ForAnyValue:StringLike" = {
            "cognito-identity.amazonaws.com:amr" = "authenticated"
          }
        }
      }
    ]
  })
}

# IAM Role for Unauthenticated / Guest Simulator Users
resource "aws_iam_role" "cognito_unauthenticated_role" {
  name = "${var.project_name}-cognito-unauth-role-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Principal = {
          Federated = "cognito-identity.amazonaws.com"
        }
        Action = "sts:AssumeRoleWithWebIdentity"
        Condition = {
          StringEquals = {
            "cognito-identity.amazonaws.com:aud" = aws_cognito_identity_pool.identity_pool.id
          }
          "ForAnyValue:StringLike" = {
            "cognito-identity.amazonaws.com:amr" = "unauthenticated"
          }
        }
      }
    ]
  })
}

# Attach Identity Pool Roles
resource "aws_cognito_identity_pool_roles_attachment" "identity_pool_roles" {
  identity_pool_id = aws_cognito_identity_pool.identity_pool.id

  roles = {
    authenticated   = aws_iam_role.cognito_authenticated_role.arn
    unauthenticated = aws_iam_role.cognito_unauthenticated_role.arn
  }
}

# Scoped Policy: Allows browser to connect to AWS IoT Core and subscribe to flowmeter topics
resource "aws_iam_policy" "cognito_iot_policy" {
  name = "${var.project_name}-cognito-iot-policy-${var.environment}"

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "iot:Connect"
        ]
        Resource = "arn:aws:iot:${var.aws_region}:*:client/AuraPortal_*"
      },
      {
        Effect = "Allow"
        Action = [
          "iot:Subscribe"
        ]
        Resource = [
          "arn:aws:iot:${var.aws_region}:*:topicfilter/esp32/flowmeter/*"
        ]
      },
      {
        Effect = "Allow"
        Action = [
          "iot:Receive"
        ]
        Resource = [
          "arn:aws:iot:${var.aws_region}:*:topic/esp32/flowmeter/*"
        ]
      },
      {
        Effect = "Allow"
        Action = [
          "iot:Publish"
        ]
        Resource = [
          "arn:aws:iot:${var.aws_region}:*:topic/esp32/flowmeter/settings"
        ]
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "cognito_auth_attach" {
  role       = aws_iam_role.cognito_authenticated_role.name
  policy_arn = aws_iam_policy.cognito_iot_policy.arn
}

resource "aws_iam_role_policy_attachment" "cognito_unauth_attach" {
  role       = aws_iam_role.cognito_unauthenticated_role.name
  policy_arn = aws_iam_policy.cognito_iot_policy.arn
}
