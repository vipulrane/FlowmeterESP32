data "aws_iot_endpoint" "data" {
  endpoint_type = "iot:Data-ATS"
}

resource "aws_iam_role" "api" {
  name = "${var.project_name}-api-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "api_data" {
  name = "${var.project_name}-api-data-${var.environment}"
  role = aws_iam_role.api.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["iot:Publish", "iot:RetainPublish"]
        Resource = "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/esp32/flowmeter/settings/*"
      },
      {
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
          "dynamodb:Query",
          "dynamodb:Scan"
        ]
        Resource = [
          aws_dynamodb_table.devices.arn,
          "${aws_dynamodb_table.devices.arn}/index/*",
          aws_dynamodb_table.memberships.arn,
          "${aws_dynamodb_table.memberships.arn}/index/*",
          aws_dynamodb_table.companies.arn,
          aws_dynamodb_table.preferences.arn
        ]
      },
      {
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = "${aws_s3_bucket.dashboard.arn}/company-logos/*"
      },
      {
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = aws_s3_bucket.firmware.arn
        Condition = {
          StringLike = {
            "s3:prefix" = ["firmware/", "firmware/*"]
          }
        }
      },
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:GetObjectVersion", "s3:PutObject"]
        Resource = "${aws_s3_bucket.firmware.arn}/firmware/*"
      },
      {
        Effect = "Allow"
        Action = [
          "iot:DescribeJob",
          "iot:ListJobExecutionsForJob"
        ]
        Resource = "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:job/*"
      },
      {
        Effect = "Allow"
        Action = ["iot:DescribeJobExecution"]
        Resource = [
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:job/*",
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:thing/*"
        ]
      },
      {
        Effect = "Allow"
        Action = ["iot:CreateJob"]
        Resource = [
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:job/*",
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:thing/*"
        ]
      },
      {
        Effect   = "Allow"
        Action   = ["iot:DescribeThing"]
        Resource = "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:thing/*"
      },
      {
        Effect = "Allow"
        Action = ["dynamodb:Query"]
        Resource = [
          aws_dynamodb_table.summaries.arn,
          aws_dynamodb_table.alarms.arn
        ]
      },
      {
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:Query"
        ]
        Resource = aws_dynamodb_table.batch_summaries.arn
      },
      {
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem"]
        Resource = aws_dynamodb_table.device_parameter_commands.arn
      },
      {
        Effect = "Allow"
        Action = [
          "cognito-idp:AdminAddUserToGroup",
          "cognito-idp:AdminCreateUser",
          "cognito-idp:AdminDisableUser",
          "cognito-idp:AdminEnableUser",
          "cognito-idp:AdminListGroupsForUser",
          "cognito-idp:AdminRemoveUserFromGroup",
          "cognito-idp:AdminUpdateUserAttributes",
          "cognito-idp:ListUsers"
        ]
        Resource = [aws_cognito_user_pool.users.arn]
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.api.arn}:*"
      }
    ]
  })
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${var.project_name}-api-${var.environment}"
  retention_in_days = 3
}

resource "aws_cloudwatch_log_group" "batch_summary_processor" {
  name              = "/aws/lambda/${var.project_name}-batch-summary-${var.environment}"
  retention_in_days = 3
}

resource "aws_iam_role" "batch_summary_processor" {
  name = "${var.project_name}-batch-summary-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "batch_summary_processor" {
  name = "${var.project_name}-batch-summary-data-${var.environment}"
  role = aws_iam_role.batch_summary_processor.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:Query"
        ]
        Resource = [
          aws_dynamodb_table.devices.arn,
          "${aws_dynamodb_table.devices.arn}/index/*",
          aws_dynamodb_table.preferences.arn,
          aws_dynamodb_table.summaries.arn,
          aws_dynamodb_table.batch_summaries.arn
        ]
      },
      {
        Effect = "Allow"
        Action = [
          "logs:CreateLogGroup",
          "logs:CreateLogStream",
          "logs:PutLogEvents"
        ]
        Resource = "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:${aws_cloudwatch_log_group.batch_summary_processor.name}:*"
      }
    ]
  })
}

resource "aws_lambda_function" "batch_summary_processor" {
  function_name    = "${var.project_name}-batch-summary-${var.environment}"
  role             = aws_iam_role.batch_summary_processor.arn
  runtime          = "java17"
  handler          = "com.aggavant.flowmeter.BatchSummaryHandler::handleRequest"
  filename         = var.lambda_artifact_path
  source_code_hash = filebase64sha256(var.lambda_artifact_path)
  memory_size      = 512
  timeout          = 30

  environment {
    variables = {
      DEVICES_TABLE         = aws_dynamodb_table.devices.name
      PREFERENCES_TABLE     = aws_dynamodb_table.preferences.name
      TELEMETRY_TABLE       = aws_dynamodb_table.summaries.name
      BATCH_SUMMARIES_TABLE = aws_dynamodb_table.batch_summaries.name
    }
  }

  depends_on = [aws_cloudwatch_log_group.batch_summary_processor]
}

resource "aws_lambda_function" "api" {
  function_name    = "${var.project_name}-api-${var.environment}"
  role             = aws_iam_role.api.arn
  runtime          = "java17"
  handler          = "com.aggavant.flowmeter.ApiHandler::handleRequest"
  filename         = var.lambda_artifact_path
  source_code_hash = filebase64sha256(var.lambda_artifact_path)
  memory_size      = 512
  timeout          = 10

  environment {
    variables = {
      DEVICES_TABLE                   = aws_dynamodb_table.devices.name
      MEMBERSHIPS_TABLE               = aws_dynamodb_table.memberships.name
      TELEMETRY_TABLE                 = aws_dynamodb_table.summaries.name
      ALARMS_TABLE                    = aws_dynamodb_table.alarms.name
      DEVICE_PARAMETER_COMMANDS_TABLE = aws_dynamodb_table.device_parameter_commands.name
      BATCH_SUMMARIES_TABLE           = aws_dynamodb_table.batch_summaries.name
      COMPANIES_TABLE                 = aws_dynamodb_table.companies.name
      PREFERENCES_TABLE               = aws_dynamodb_table.preferences.name
      USER_POOL_ID                    = aws_cognito_user_pool.users.id
      IOT_ENDPOINT                    = data.aws_iot_endpoint.data.endpoint_address
      DASHBOARD_BUCKET                = aws_s3_bucket.dashboard.id
      FIRMWARE_BUCKET                 = aws_s3_bucket.firmware.id
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.api,
    aws_iam_role_policy.api_data
  ]
}

resource "aws_apigatewayv2_api" "http" {
  name          = "${var.project_name}-api-${var.environment}"
  protocol_type = "HTTP"

  cors_configuration {
    allow_origins = var.dashboard_origins
    allow_methods = ["GET", "POST", "PUT", "PATCH", "OPTIONS"]
    allow_headers = ["authorization", "content-type"]
    max_age       = 300
  }
}

resource "aws_apigatewayv2_authorizer" "cognito" {
  api_id           = aws_apigatewayv2_api.http.id
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]
  name             = "${var.project_name}-cognito-jwt"

  jwt_configuration {
    audience = [aws_cognito_user_pool_client.dashboard.id]
    issuer   = "https://${aws_cognito_user_pool.users.endpoint}"
  }
}

resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.http.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  integration_method     = "POST"
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "devices" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "GET /v1/devices"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "companies" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "GET /v1/companies"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "latest" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "GET /v1/devices/{deviceId}/latest"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "latest_company" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "GET /v1/devices/latest"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "batch_summaries" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "GET /v1/batch-summaries"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "batch_summaries_recalculate" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "POST /v1/admin/batch-summaries/recalculate"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "device_parameter_write" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "POST /v1/devices/{deviceId}/configuration"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "device_parameter_read" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "POST /v1/devices/{deviceId}/configuration/read"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "device_parameter_command_status" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "GET /v1/devices/{deviceId}/configuration/commands/{requestId}"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "history" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "GET /v1/devices/{deviceId}/telemetry"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "alarms" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "GET /v1/devices/{deviceId}/alarms"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "admin_companies" {
  for_each = toset(["GET", "POST"])

  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "${each.value} /v1/admin/companies"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "admin_company_logo" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "PUT /v1/admin/companies/{companyId}/logo"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "admin_company_preferences" {
  for_each = toset(["GET", "PUT"])

  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "${each.value} /v1/admin/companies/{companyId}/preferences"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "company_preferences" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "GET /v1/companies/{companyId}/preferences"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "admin_devices" {
  for_each = toset(["GET", "POST"])

  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "${each.value} /v1/admin/devices"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "admin_device" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "PATCH /v1/admin/devices/{deviceId}"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "admin_firmware_upload" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "POST /v1/admin/firmware/uploads"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "admin_firmware_list" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "GET /v1/admin/firmware"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "admin_firmware_jobs" {
  for_each = toset(["GET", "POST"])

  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "${each.value} /v1/admin/firmware/jobs${each.value == "GET" ? "/{jobId}" : ""}"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "admin_users" {
  for_each = toset(["GET", "POST"])

  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "${each.value} /v1/admin/users"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_route" "admin_user" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "PATCH /v1/admin/users/{userId}"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.http.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_burst_limit = 50
    throttling_rate_limit  = 10
  }
}

resource "aws_lambda_permission" "api_gateway" {
  statement_id  = "AllowHttpApiInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.http.execution_arn}/*/*"
}
