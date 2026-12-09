variable "aws_region" {
  type        = string
  description = "AWS Region for Flowmeter IoT infrastructure"
  default     = "ap-south-1" # Mumbai region matches user's IoT endpoint
}

variable "project_name" {
  type        = string
  description = "Project prefix for resource naming"
  default     = "flowmeter-cloud"
}

variable "environment" {
  type        = string
  description = "Deployment environment (e.g. dev, staging, prod)"
  default     = "prod"
}

variable "mqtt_telemetry_topic" {
  type        = string
  description = "MQTT topic where ESP32 gateways publish telemetry"
  default     = "esp32/flowmeter/data"
}

variable "retention_days" {
  type        = number
  description = "Telemetry retention period in days before DynamoDB TTL auto-deletes records"
  default     = 90
}
