locals {
  summary_rule_name           = replace("${var.project_name}_summary_${var.environment}", "-", "_")
  dynamo_rule_name            = replace("${var.project_name}_summary_dynamo_${var.environment}", "-", "_")
  alarm_rule_name             = replace("${var.project_name}_alarm_${var.environment}", "-", "_")
  device_parameters_rule_name = replace("${var.project_name}_device_parameters_${var.environment}", "-", "_")
  iot_rule_name_prefix        = replace(var.project_name, "-", "_")
  basic_ingest_topic          = "$aws/rules/${local.summary_rule_name}/${var.mqtt_summary_topic}"
  basic_ingest_dynamo_topic   = "$aws/rules/${local.dynamo_rule_name}/${var.mqtt_summary_topic}"
  basic_ingest_alarm_topic    = "$aws/rules/${local.alarm_rule_name}/esp32/flowmeter/alarm"
  legacy_telemetry_topic      = "esp32/flowmeter/data"
}

resource "aws_iam_role" "firehose" {
  name = "${var.project_name}-firehose-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "firehose.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = {
        StringEquals = { "aws:SourceAccount" = var.aws_account_id }
        ArnLike      = { "aws:SourceArn" = "arn:aws:firehose:${var.aws_region}:${var.aws_account_id}:deliverystream/${var.project_name}-summaries-${var.environment}" }
      }
    }]
  })
}

resource "aws_iam_role_policy" "firehose" {
  name = "${var.project_name}-firehose-s3-${var.environment}"
  role = aws_iam_role.firehose.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = ["s3:AbortMultipartUpload", "s3:GetBucketLocation", "s3:GetObject", "s3:ListBucket", "s3:ListBucketMultipartUploads", "s3:PutObject"]
        Resource = [
          aws_s3_bucket.archive.arn,
          "${aws_s3_bucket.archive.arn}/*"
        ]
      },
      {
        Effect = "Allow"
        Action = ["logs:CreateLogStream", "logs:DescribeLogStreams", "logs:PutLogEvents"]
        Resource = [
          "${aws_cloudwatch_log_group.firehose.arn}:log-stream:Delivery"
        ]
      }
    ]
  })
}

resource "aws_kinesis_firehose_delivery_stream" "summaries" {
  name        = "${var.project_name}-summaries-${var.environment}"
  destination = "extended_s3"

  extended_s3_configuration {
    role_arn            = aws_iam_role.firehose.arn
    bucket_arn          = aws_s3_bucket.archive.arn
    prefix              = "summaries/deviceId=!{partitionKeyFromQuery:deviceId}/year=!{timestamp:yyyy}/month=!{timestamp:MM}/day=!{timestamp:dd}/"
    error_output_prefix = "failed/!{firehose:error-output-type}/year=!{timestamp:yyyy}/month=!{timestamp:MM}/day=!{timestamp:dd}/"
    buffering_size      = 64
    buffering_interval  = 900
    compression_format  = "GZIP"

    dynamic_partitioning_configuration {
      enabled = true
    }

    processing_configuration {
      enabled = true

      processors {
        type = "MetadataExtraction"
        parameters {
          parameter_name  = "MetadataExtractionQuery"
          parameter_value = "{deviceId:.deviceId}"
        }
        parameters {
          parameter_name  = "JsonParsingEngine"
          parameter_value = "JQ-1.6"
        }
      }

      processors {
        type = "AppendDelimiterToRecord"
      }
    }

    cloudwatch_logging_options {
      enabled         = true
      log_group_name  = aws_cloudwatch_log_group.firehose.name
      log_stream_name = "Delivery"
    }
  }

  depends_on = [aws_iam_role_policy.firehose]
}

resource "aws_cloudwatch_log_group" "firehose" {
  name              = "/aws/kinesisfirehose/${var.project_name}-summaries-${var.environment}"
  retention_in_days = 14
}

resource "aws_iam_role" "iot_rule" {
  name = "${var.project_name}-iot-rule-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "iot.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = {
        StringEquals = { "aws:SourceAccount" = var.aws_account_id }
        ArnLike      = { "aws:SourceArn" = "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:rule/${local.iot_rule_name_prefix}_*" }
      }
    }]
  })
}

resource "aws_iam_role_policy" "iot_rule" {
  name = "${var.project_name}-iot-rule-writes-${var.environment}"
  role = aws_iam_role.iot_rule.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = ["dynamodb:PutItem", "firehose:PutRecord", "firehose:PutRecordBatch"]
        Resource = [
          aws_dynamodb_table.summaries.arn,
          aws_dynamodb_table.alarms.arn,
          aws_dynamodb_table.device_parameter_commands.arn,
          aws_kinesis_firehose_delivery_stream.summaries.arn
        ]
      },
      {
        Effect   = "Allow"
        Action   = ["sqs:SendMessage"]
        Resource = aws_sqs_queue.ingest_errors.arn
      }
    ]
  })
}

resource "aws_iot_topic_rule" "summaries" {
  name        = local.summary_rule_name
  description = "Store enabled device summaries in DynamoDB and the buffered S3 archive."
  enabled     = true
  sql_version = "2016-03-23"
  sql         = "SELECT clientId() AS deviceId, eventTimeMs AS timestamp, timestamp() AS ingestedAtMs, (floor(timestamp() / 1000) + ${var.summary_retention_days * 86400}) AS expiresAt, currentFlowRate, avgFlowRate, minFlowRate, maxFlowRate, totalizer, totalizerDelta, avgVelocity, flowUnit, volumeUnit, epdAlarm, excitationAlarm, alarmCount, sampleCount, sequence, dataQuality, networkType, signalDbm FROM '${var.mqtt_summary_topic}'"

  dynamodbv2 {
    role_arn = aws_iam_role.iot_rule.arn
    put_item {
      table_name = aws_dynamodb_table.summaries.name
    }
  }

  firehose {
    role_arn             = aws_iam_role.iot_rule.arn
    delivery_stream_name = aws_kinesis_firehose_delivery_stream.summaries.name
    separator            = "\n"
  }

  error_action {
    sqs {
      role_arn   = aws_iam_role.iot_rule.arn
      queue_url  = aws_sqs_queue.ingest_errors.url
      use_base64 = false
    }
  }

  depends_on = [aws_iam_role_policy.iot_rule]
}

resource "aws_iot_topic_rule" "summaries_dynamo_only" {
  name        = local.dynamo_rule_name
  description = "Store enabled device summaries in DynamoDB without S3 archival."
  enabled     = true
  sql_version = "2016-03-23"
  sql         = "SELECT clientId() AS deviceId, eventTimeMs AS timestamp, timestamp() AS ingestedAtMs, (floor(timestamp() / 1000) + ${var.summary_retention_days * 86400}) AS expiresAt, currentFlowRate, avgFlowRate, minFlowRate, maxFlowRate, totalizer, totalizerDelta, avgVelocity, flowUnit, volumeUnit, epdAlarm, excitationAlarm, alarmCount, sampleCount, sequence, dataQuality, networkType, signalDbm FROM '${var.mqtt_summary_topic}'"

  dynamodbv2 {
    role_arn = aws_iam_role.iot_rule.arn
    put_item {
      table_name = aws_dynamodb_table.summaries.name
    }
  }

  error_action {
    sqs {
      role_arn   = aws_iam_role.iot_rule.arn
      queue_url  = aws_sqs_queue.ingest_errors.url
      use_base64 = false
    }
  }

  depends_on = [aws_iam_role_policy.iot_rule]
}

resource "aws_iot_topic_rule" "legacy_telemetry" {
  count       = var.environment == "dev" ? 1 : 0
  name        = "${local.iot_rule_name_prefix}_legacy_telemetry_${var.environment}"
  description = "Map legacy raw meter readings to single-sample dev summaries."
  enabled     = true
  sql_version = "2016-03-23"
  sql = join(" ", [
    "SELECT clientId() AS deviceId, timestamp() AS timestamp, timestamp() AS ingestedAtMs,",
    "(floor(timestamp() / 1000) + ${var.summary_retention_days * 86400}) AS expiresAt,",
    "timestamp() AS eventTimeMs, timestamp() AS periodStartMs,",
    "flow_rate AS currentFlowRate, flow_rate AS avgFlowRate, flow_rate AS minFlowRate, flow_rate AS maxFlowRate,",
    "totalizer AS totalizer, 0 AS totalizerDelta, velocity AS avgVelocity,",
    "flow_unit AS flowUnit, volume_unit AS volumeUnit,",
    "epd_alarm AS epdAlarm, exc_alarm AS excitationAlarm,",
    "(epd_alarm + exc_alarm) AS alarmCount, 1 AS sampleCount, 0 AS sequence,",
    "'legacy_single_sample' AS dataQuality, 'unknown' AS networkType",
    "FROM '${local.legacy_telemetry_topic}'",
    "WHERE clientId() = 'ESP32_Flowmeter'"
  ])

  dynamodbv2 {
    role_arn = aws_iam_role.iot_rule.arn
    put_item {
      table_name = aws_dynamodb_table.summaries.name
    }
  }

  firehose {
    role_arn             = aws_iam_role.iot_rule.arn
    delivery_stream_name = aws_kinesis_firehose_delivery_stream.summaries.name
    separator            = "\n"
  }

  error_action {
    sqs {
      role_arn   = aws_iam_role.iot_rule.arn
      queue_url  = aws_sqs_queue.ingest_errors.url
      use_base64 = false
    }
  }

  depends_on = [aws_iam_role_policy.iot_rule]
}

resource "aws_iot_topic_rule" "alarms" {
  name        = local.alarm_rule_name
  description = "Route immediate device alarm state changes to the alarm table."
  enabled     = true
  sql_version = "2016-03-23"
  sql         = "SELECT clientId() AS deviceId, timestamp() AS timestamp, eventTimeMs, alarmCode, alarmValue, sequence, (floor(timestamp() / 1000) + ${var.summary_retention_days * 86400}) AS expiresAt FROM 'esp32/flowmeter/alarm'"

  dynamodbv2 {
    role_arn = aws_iam_role.iot_rule.arn
    put_item {
      table_name = aws_dynamodb_table.alarms.name
    }
  }

  error_action {
    sqs {
      role_arn   = aws_iam_role.iot_rule.arn
      queue_url  = aws_sqs_queue.ingest_errors.url
      use_base64 = false
    }
  }

  depends_on = [aws_iam_role_policy.iot_rule]
}

resource "aws_iot_topic_rule" "device_parameter_status" {
  name        = local.device_parameters_rule_name
  description = "Store correlated flowmeter register read/write acknowledgements."
  enabled     = true
  sql_version = "2016-03-23"
  sql         = "SELECT topic(4) AS deviceId, requestId, success, configuration_read, error, flow_unit, volume_unit, damping, min_flow_rate, max_flow_rate, (floor(timestamp() / 1000) + 604800) AS expiresAt FROM 'esp32/flowmeter/status/+' WHERE isUndefined(requestId) = false"

  dynamodbv2 {
    role_arn = aws_iam_role.iot_rule.arn
    put_item {
      table_name = aws_dynamodb_table.device_parameter_commands.name
    }
  }

  error_action {
    sqs {
      role_arn   = aws_iam_role.iot_rule.arn
      queue_url  = aws_sqs_queue.ingest_errors.url
      use_base64 = false
    }
  }

  depends_on = [aws_iam_role_policy.iot_rule]
}

resource "aws_sqs_queue" "ingest_errors" {
  name                       = "${var.project_name}-ingest-errors-${var.environment}"
  message_retention_seconds  = 1209600
  visibility_timeout_seconds = 60
  sqs_managed_sse_enabled    = true
}

resource "aws_iot_policy" "meter" {
  name = "${var.project_name}-meter-${var.environment}"

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["iot:Connect"]
        Resource = "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:client/$${iot:Connection.Thing.ThingName}"
        Condition = {
          Bool = { "iot:Connection.Thing.IsAttached" = "true" }
        }
      },
      {
        Effect = "Allow"
        Action = ["iot:Publish"]
        Resource = concat(
          [
            "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/$aws/rules/${local.summary_rule_name}/${var.mqtt_summary_topic}",
            "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/$aws/rules/${local.dynamo_rule_name}/${var.mqtt_summary_topic}",
            "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/$aws/rules/${local.alarm_rule_name}/esp32/flowmeter/alarm",
            "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/esp32/flowmeter/status/$${iot:Connection.Thing.ThingName}"
          ],
          var.environment == "dev" ? [
            "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/${local.legacy_telemetry_topic}"
          ] : []
        )
        Condition = {
          Bool = { "iot:Connection.Thing.IsAttached" = "true" }
        }
      },
      {
        Effect   = "Allow"
        Action   = ["iot:Subscribe"]
        Resource = ["arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topicfilter/esp32/flowmeter/settings/$${iot:Connection.Thing.ThingName}"]
        Condition = {
          Bool = { "iot:Connection.Thing.IsAttached" = "true" }
        }
      },
      {
        Effect   = "Allow"
        Action   = ["iot:Receive"]
        Resource = ["arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/esp32/flowmeter/settings/$${iot:Connection.Thing.ThingName}"]
        Condition = {
          Bool = { "iot:Connection.Thing.IsAttached" = "true" }
        }
      },
      {
        Effect = "Allow"
        Action = ["iot:Publish"]
        Resource = [
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/$aws/things/$${iot:Connection.Thing.ThingName}/jobs/start-next",
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/$aws/things/$${iot:Connection.Thing.ThingName}/jobs/*/update"
        ]
        Condition = {
          Bool = { "iot:Connection.Thing.IsAttached" = "true" }
        }
      },
      {
        Effect = "Allow"
        Action = ["iot:Subscribe"]
        Resource = [
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topicfilter/$aws/things/$${iot:Connection.Thing.ThingName}/jobs/notify-next",
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topicfilter/$aws/things/$${iot:Connection.Thing.ThingName}/jobs/start-next/accepted",
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topicfilter/$aws/things/$${iot:Connection.Thing.ThingName}/jobs/start-next/rejected",
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topicfilter/$aws/things/$${iot:Connection.Thing.ThingName}/jobs/*/update/accepted",
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topicfilter/$aws/things/$${iot:Connection.Thing.ThingName}/jobs/*/update/rejected"
        ]
        Condition = {
          Bool = { "iot:Connection.Thing.IsAttached" = "true" }
        }
      },
      {
        Effect = "Allow"
        Action = ["iot:Receive"]
        Resource = [
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/$aws/things/$${iot:Connection.Thing.ThingName}/jobs/notify-next",
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/$aws/things/$${iot:Connection.Thing.ThingName}/jobs/start-next/accepted",
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/$aws/things/$${iot:Connection.Thing.ThingName}/jobs/start-next/rejected",
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/$aws/things/$${iot:Connection.Thing.ThingName}/jobs/*/update/accepted",
          "arn:aws:iot:${var.aws_region}:${var.aws_account_id}:topic/$aws/things/$${iot:Connection.Thing.ThingName}/jobs/*/update/rejected"
        ]
        Condition = {
          Bool = { "iot:Connection.Thing.IsAttached" = "true" }
        }
      }
    ]
  })
}
