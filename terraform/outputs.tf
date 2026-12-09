# ==============================================================================
# Outputs: Cloud Infrastructure Endpoints for Web Dashboard Configuration
# ==============================================================================

output "aws_region" {
  value       = var.aws_region
  description = "AWS Region where resources are deployed"
}

output "cognito_user_pool_id" {
  value       = aws_cognito_user_pool.pool.id
  description = "Cognito User Pool ID"
}

output "cognito_user_pool_client_id" {
  value       = aws_cognito_user_pool_client.client.id
  description = "Cognito App Client ID (Public SPA Client)"
}

output "cognito_identity_pool_id" {
  value       = aws_cognito_identity_pool.identity_pool.id
  description = "Cognito Federated Identity Pool ID for zero-key browser access"
}

output "dynamodb_telemetry_table" {
  value       = aws_dynamodb_table.telemetry.name
  description = "DynamoDB Table Name for live and historical telemetry"
}

output "dynamodb_devices_table" {
  value       = aws_dynamodb_table.devices.name
  description = "DynamoDB Table Name for fleet device registry"
}

output "dynamodb_dealers_table" {
  value       = aws_dynamodb_table.dealers.name
  description = "DynamoDB Table Name for dealers (enforces 5-user quota)"
}

output "dynamodb_sim_recharges_table" {
  value       = aws_dynamodb_table.sim_recharges.name
  description = "DynamoDB Table Name for SIM recharges and expiration audit logs"
}

output "iot_rule_name" {
  value       = aws_iot_topic_rule.telemetry_rule.name
  description = "AWS IoT Topic Rule Name"
}

output "dashboard_config_snippet" {
  description = "Copy and paste this snippet into dashboard/app.js to link frontend to AWS"
  value = <<EOT
window.AWS_CONFIG = {
  region: "${var.aws_region}",
  userPoolId: "${aws_cognito_user_pool.pool.id}",
  clientId: "${aws_cognito_user_pool_client.client.id}",
  identityPoolId: "${aws_cognito_identity_pool.identity_pool.id}",
  telemetryTable: "${aws_dynamodb_table.telemetry.name}",
  devicesTable: "${aws_dynamodb_table.devices.name}"
};
EOT
}
