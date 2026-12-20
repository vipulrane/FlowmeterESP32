output "dashboard_url" {
  value       = "https://${aws_cloudfront_distribution.dashboard.domain_name}"
  description = "HTTPS URL for the private-origin Aggavant dashboard."
}

output "api_url" {
  value       = aws_apigatewayv2_api.http.api_endpoint
  description = "Authenticated HTTP API base URL."
}

output "cognito_user_pool_id" {
  value       = aws_cognito_user_pool.users.id
  description = "Cognito User Pool ID for the SPA."
}

output "cognito_client_id" {
  value       = aws_cognito_user_pool_client.dashboard.id
  description = "Public Cognito SPA client ID; it is not a secret."
}

output "cognito_issuer" {
  value       = "https://${aws_cognito_user_pool.users.endpoint}"
  description = "Cognito JWT issuer URL."
}

output "cognito_hosted_ui_domain" {
  value       = "https://${aws_cognito_user_pool_domain.dashboard.domain}.auth.${var.aws_region}.amazoncognito.com"
  description = "Cognito hosted UI domain for sign-in."
}

output "dynamodb_summaries_table" {
  value       = aws_dynamodb_table.summaries.name
  description = "Recent minute-summary table (90-day TTL)."
}

output "dynamodb_devices_table" {
  value       = aws_dynamodb_table.devices.name
  description = "Trusted device-to-company registry."
}

output "dynamodb_memberships_table" {
  value       = aws_dynamodb_table.memberships.name
  description = "Trusted user-to-company role assignments."
}

output "s3_archive_bucket" {
  value       = aws_s3_bucket.archive.bucket
  description = "Private 10-year summary archive bucket."
}

output "iot_summary_rule_name" {
  value       = aws_iot_topic_rule.summaries.name
  description = "AWS IoT Rule storing summaries in DynamoDB and the buffered S3 archive."
}

output "iot_dynamo_only_rule_name" {
  value       = aws_iot_topic_rule.summaries_dynamo_only.name
  description = "AWS IoT Rule storing summaries only in DynamoDB."
}

output "iot_basic_ingest_topic" {
  value       = local.basic_ingest_topic
  description = "Publish summaries here to store them in DynamoDB and the buffered S3 archive."
}

output "iot_basic_ingest_dynamo_topic" {
  value       = local.basic_ingest_dynamo_topic
  description = "Publish summaries here to store them only in DynamoDB."
}

output "iot_basic_ingest_alarm_topic" {
  value       = local.basic_ingest_alarm_topic
  description = "Publish immediate alarm events to this reserved Basic Ingest topic."
}

output "iot_meter_policy_name" {
  value       = aws_iot_policy.meter.name
  description = "Attach this policy to each Thing-bound device certificate."
}
