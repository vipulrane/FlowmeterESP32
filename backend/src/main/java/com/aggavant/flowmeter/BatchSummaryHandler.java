package com.aggavant.flowmeter;

import com.amazonaws.services.lambda.runtime.Context;
import com.amazonaws.services.lambda.runtime.RequestStreamHandler;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import software.amazon.awssdk.services.dynamodb.DynamoDbClient;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;

public final class BatchSummaryHandler implements RequestStreamHandler {
    private static final ObjectMapper JSON = new ObjectMapper();

    @Override
    public void handleRequest(InputStream input, OutputStream output, Context context) throws IOException {
        Map<String, Object> event = JSON.readValue(input, new TypeReference<>() { });
        BatchSummarySupport support = new BatchSummarySupport(
                DynamoDbClient.create(),
                requiredEnv("DEVICES_TABLE"),
                requiredEnv("PREFERENCES_TABLE"),
                requiredEnv("TELEMETRY_TABLE"),
                requiredEnv("BATCH_SUMMARIES_TABLE"));
        if (Boolean.TRUE.equals(event.get("recalculate"))) {
            support.recalculateCompany((String) event.get("companyId"));
        } else {
            support.processTelemetry(event);
        }
        output.write("{\"status\":\"ok\"}".getBytes(StandardCharsets.UTF_8));
    }

    private static String requiredEnv(String name) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) throw new IllegalStateException("Missing environment variable " + name);
        return value;
    }
}
