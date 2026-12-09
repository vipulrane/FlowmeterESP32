# ==============================================================================
# DynamoDB Tables for Multi-Tenant Flowmeter Telemetry, Fleets, and SIM Expiry
# (Using PAY_PER_REQUEST on-demand billing: $0 fixed cost, scales automatically)
# ==============================================================================

# 1. Telemetry History Table
resource "aws_dynamodb_table" "telemetry" {
  name         = "${var.project_name}-telemetry-${var.environment}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "deviceId"
  range_key    = "timestamp"

  attribute {
    name = "deviceId"
    type = "S"
  }

  attribute {
    name = "timestamp"
    type = "N"
  }

  ttl {
    attribute_name = "ttl"
    enabled        = true
  }

  point_in_time_recovery {
    enabled = true
  }
}

# 2. Devices / Flowmeter Registry Table
resource "aws_dynamodb_table" "devices" {
  name         = "${var.project_name}-devices-${var.environment}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "deviceId"

  attribute {
    name = "deviceId"
    type = "S"
  }

  attribute {
    name = "dealerId"
    type = "S"
  }

  global_secondary_index {
    name            = "DealerIndex"
    hash_key        = "dealerId"
    projection_type = "ALL"
  }
}

# 3. Dealers Table (Enforces 5-user quota & branding)
resource "aws_dynamodb_table" "dealers" {
  name         = "${var.project_name}-dealers-${var.environment}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "dealerId"

  attribute {
    name = "dealerId"
    type = "S"
  }
}

# 4. Access Delegations Table (Time-bounded parameter modification)
resource "aws_dynamodb_table" "delegations" {
  name         = "${var.project_name}-delegations-${var.environment}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "delegationId"

  attribute {
    name = "delegationId"
    type = "S"
  }

  attribute {
    name = "deviceId"
    type = "S"
  }

  global_secondary_index {
    name            = "DeviceDelegationIndex"
    hash_key        = "deviceId"
    projection_type = "ALL"
  }

  ttl {
    attribute_name = "expiresAtEpoch"
    enabled        = true
  }
}

# 5. SIM Recharges & Expiry Audit Log Table
resource "aws_dynamodb_table" "sim_recharges" {
  name         = "${var.project_name}-sim-recharges-${var.environment}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "rechargeId"

  attribute {
    name = "rechargeId"
    type = "S"
  }

  attribute {
    name = "deviceId"
    type = "S"
  }

  global_secondary_index {
    name            = "DeviceRechargeIndex"
    hash_key        = "deviceId"
    projection_type = "ALL"
  }
}
