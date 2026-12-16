variable "aws_account_id" {
  type        = string
  description = "12-digit AWS account ID guard. Set this explicitly before planning."
  validation {
    condition     = can(regex("^[0-9]{12}$", var.aws_account_id))
    error_message = "aws_account_id must be a 12-digit AWS account ID."
  }
}

variable "aws_region" {
  type        = string
  description = "AWS Region for the production stack."
  default     = "ap-south-1"
}

variable "project_name" {
  type        = string
  description = "Lowercase resource-name prefix."
  default     = "aggavant-flowmeter"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{2,24}$", var.project_name))
    error_message = "project_name must be 3-25 lowercase letters, digits, or hyphens and start with a letter."
  }
}

variable "environment" {
  type        = string
  description = "Environment name. Production must be selected explicitly."
  default     = "dev"
  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be dev, staging, or prod."
  }
}

variable "cognito_domain_prefix" {
  type        = string
  description = "Globally unique Cognito hosted UI domain prefix."
}

variable "dashboard_origins" {
  type        = list(string)
  description = "Exact HTTPS dashboard origins permitted by API CORS; use localhost only for local development."
  default     = ["http://localhost:8081"]
}

variable "cognito_callback_urls" {
  type        = list(string)
  description = "Exact callback URLs for the SPA; replace localhost with the deployed HTTPS dashboard URL."
  default     = ["http://localhost:8081/"]
}

variable "cognito_logout_urls" {
  type        = list(string)
  description = "Exact post-logout URLs for the SPA."
  default     = ["http://localhost:8081/"]
}

variable "mqtt_summary_topic" {
  type        = string
  description = "Device topic path used by the Basic Ingest rule (without the reserved AWS prefix)."
  default     = "esp32/flowmeter/summary"
}

variable "lambda_artifact_path" {
  type        = string
  description = "Path to backend/target/flowmeter-api.jar, built before Terraform plan/apply."
  default     = "../../backend/target/flowmeter-api.jar"
}

variable "summary_retention_days" {
  type        = number
  description = "Recent DynamoDB summary retention; older data is archived in S3."
  default     = 90
  validation {
    condition     = var.summary_retention_days == 90
    error_message = "The initial production profile retains recent summaries for 90 days."
  }
}
