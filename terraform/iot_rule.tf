# ==============================================================================
# AWS IoT Core Topic Rule: Ingest Live ESP32 Telemetry into DynamoDB (Serverless)
# ==============================================================================

# IAM Role for AWS IoT Core to write to DynamoDB
resource "aws_iam_role" "iot_dynamodb_role" {
  name = "${var.project_name}-iot-dynamodb-role-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Principal = {
          Service = "iot.amazonaws.com"
        }
        Action = "sts:AssumeRole"
      }
    ]
  })
}

# IAM Policy granting PutItem on the Telemetry table
resource "aws_iam_policy" "iot_dynamodb_policy" {
  name = "${var.project_name}-iot-dynamodb-policy-${var.environment}"

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "dynamodb:PutItem",
          "dynamodb:UpdateItem"
        ]
        Resource = aws_dynamodb_table.telemetry.arn
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "iot_attach" {
  role       = aws_iam_role.iot_dynamodb_role.name
  policy_arn = aws_iam_policy.iot_dynamodb_policy.arn
}

# AWS IoT Topic Rule: Captures esp32/flowmeter/data and inserts into DynamoDB
resource "aws_iot_topic_rule" "telemetry_rule" {
  name        = replace("${var.project_name}_telemetry_rule_${var.environment}", "-", "_")
  description = "Ingest ESP32 flowmeter telemetry directly into DynamoDB"
  enabled     = true
  sql_version = "2016-03-23"

  # SQL extracts payload, sets deviceId, timestamp, and calculates TTL
  sql = "SELECT clientId() AS deviceId, timestamp() AS timestamp, (timestamp() / 1000 + ${var.retention_days * 86400}) AS ttl, * FROM '${var.mqtt_telemetry_topic}'"

  dynamodbv2 {
    role_arn = aws_iam_role.iot_dynamodb_role.arn
    put_item {
      table_name = aws_dynamodb_table.telemetry.name
    }
  }
}
