resource "aws_cognito_user_pool" "users" {
  name                     = "${var.project_name}-users-${var.environment}"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]

  password_policy {
    minimum_length                   = 12
    require_lowercase                = true
    require_numbers                  = true
    require_symbols                  = true
    require_uppercase                = true
    temporary_password_validity_days = 7
  }

  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }
}

resource "aws_cognito_user_pool_client" "dashboard" {
  name                                 = "${var.project_name}-dashboard-${var.environment}"
  user_pool_id                         = aws_cognito_user_pool.users.id
  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email", "profile"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = var.cognito_callback_urls
  logout_urls                          = var.cognito_logout_urls
  explicit_auth_flows                  = ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors        = "ENABLED"
  enable_token_revocation              = true
  access_token_validity                = 1
  id_token_validity                    = 1
  refresh_token_validity               = 7

  token_validity_units {
    access_token  = "hours"
    id_token      = "hours"
    refresh_token = "days"
  }
}

resource "aws_cognito_user_pool_domain" "dashboard" {
  domain       = var.cognito_domain_prefix
  user_pool_id = aws_cognito_user_pool.users.id
}

resource "aws_cognito_user_group" "super_admin" {
  name         = "SuperAdmin"
  user_pool_id = aws_cognito_user_pool.users.id
  description  = "Platform operations administrators."
}

resource "aws_cognito_user_group" "dealer" {
  name         = "Dealer"
  user_pool_id = aws_cognito_user_pool.users.id
  description  = "Dealer users; company/device scope is enforced by the API membership records."
}

resource "aws_cognito_user_group" "end_user" {
  name         = "EndUser"
  user_pool_id = aws_cognito_user_pool.users.id
  description  = "Customer users; company/device scope is enforced by the API membership records."
}
