package com.aggavant.flowmeter;

import com.amazonaws.services.lambda.runtime.Context;
import com.amazonaws.services.lambda.runtime.RequestHandler;
import com.amazonaws.services.lambda.runtime.events.APIGatewayV2HTTPEvent;
import com.amazonaws.services.lambda.runtime.events.APIGatewayV2HTTPResponse;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import software.amazon.awssdk.services.dynamodb.DynamoDbClient;
import software.amazon.awssdk.services.dynamodb.model.AttributeValue;
import software.amazon.awssdk.services.dynamodb.model.GetItemRequest;
import software.amazon.awssdk.services.dynamodb.model.QueryRequest;
import software.amazon.awssdk.services.dynamodb.model.QueryResponse;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

public final class ApiHandler implements RequestHandler<APIGatewayV2HTTPEvent, APIGatewayV2HTTPResponse> {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final long MAX_HISTORY_MILLIS = 90L * 24 * 60 * 60 * 1000;
    private static final int MAX_HISTORY_ITEMS = 500;
    private static final DynamoDbClient DYNAMO = DynamoDbClient.create();

    private final String devicesTable = requiredEnv("DEVICES_TABLE");
    private final String membershipsTable = requiredEnv("MEMBERSHIPS_TABLE");
    private final String telemetryTable = requiredEnv("TELEMETRY_TABLE");
    private final String alarmsTable = requiredEnv("ALARMS_TABLE");

    @Override
    public APIGatewayV2HTTPResponse handleRequest(APIGatewayV2HTTPEvent event, Context context) {
        try {
            String userId = authenticatedUserId(event);
            String method = event.getRequestContext().getHttp().getMethod();
            String path = event.getRawPath();

            if ("GET".equals(method) && "/v1/devices".equals(path)) {
                return json(200, Map.of("devices", listDevices(userId)));
            }

            String[] segments = path.split("/");
            if (segments.length == 5 && "v1".equals(segments[1]) && "devices".equals(segments[2])) {
                String deviceId = segments[3];
                if (deviceId.isBlank()) {
                    return json(400, Map.of("error", "Device ID is required"));
                }
                requireDeviceAccess(userId, deviceId);
                if ("latest".equals(segments[4]) && "GET".equals(method)) {
                    TelemetryPage page = queryTelemetry(deviceId, null, null, 1, false);
                    if (page.items().isEmpty()) {
                        return json(404, Map.of("error", "No telemetry found"));
                    }
                    Object timestamp = page.items().get(0).get("timestamp");
                    if (!(timestamp instanceof Number eventTime)
                            || eventTime.longValue() < System.currentTimeMillis() - MAX_HISTORY_MILLIS
                            || eventTime.longValue() > System.currentTimeMillis() + 5 * 60 * 1000L) {
                        return json(404, Map.of("error", "No recent telemetry found"));
                    }
                    return json(200, Map.of("item", page.items().get(0)));
                }
                if ("telemetry".equals(segments[4]) && "GET".equals(method)) {
                    return history(event, deviceId);
                }
                if ("alarms".equals(segments[4]) && "GET".equals(method)) {
                    return alarms(event, deviceId);
                }
            }

            return json(404, Map.of("error", "Route not found"));
        } catch (UnauthorizedException e) {
            return json(401, Map.of("error", "Authentication is required"));
        } catch (ForbiddenException e) {
            return json(403, Map.of("error", "Access denied"));
        } catch (BadRequestException e) {
            return json(400, Map.of("error", e.getMessage()));
        } catch (RuntimeException e) {
            if (context != null) {
                context.getLogger().log("Request failed: " + e.getClass().getSimpleName());
            }
            return json(500, Map.of("error", "Request could not be completed"));
        }
    }

    private APIGatewayV2HTTPResponse history(APIGatewayV2HTTPEvent event, String deviceId) {
        Map<String, String> query = event.getQueryStringParameters() == null
                ? Map.of()
                : event.getQueryStringParameters();
        long from = parseEpoch(query.get("from"), "from");
        long to = parseEpoch(query.get("to"), "to");
        validateRecentRange(from, to);
        TelemetryPage page = queryTelemetry(deviceId, from, to, MAX_HISTORY_ITEMS, true);
        Map<String, Object> response = new HashMap<>();
        response.put("items", page.items());
        if (page.nextFrom() != null) {
            response.put("nextFrom", page.nextFrom());
        }
        return json(200, response);
    }

    private APIGatewayV2HTTPResponse alarms(APIGatewayV2HTTPEvent event, String deviceId) {
        Map<String, String> query = event.getQueryStringParameters() == null
                ? Map.of()
                : event.getQueryStringParameters();
        long from = parseEpoch(query.get("from"), "from");
        long to = parseEpoch(query.get("to"), "to");
        validateRecentRange(from, to);
        TelemetryPage page = queryRecords(alarmsTable, deviceId, from, to, MAX_HISTORY_ITEMS, true);
        Map<String, Object> response = new HashMap<>();
        response.put("items", page.items());
        if (page.nextFrom() != null) {
            response.put("nextFrom", page.nextFrom());
        }
        return json(200, response);
    }

    private void validateRecentRange(long from, long to) {
        if (from > to) {
            throw new BadRequestException("'from' must be before or equal to 'to'");
        }
        if (from < 0 || to > System.currentTimeMillis() + 5 * 60 * 1000L) {
            throw new BadRequestException("Timestamps must be valid epoch milliseconds");
        }
        if (to - from > MAX_HISTORY_MILLIS) {
            throw new BadRequestException("History range cannot exceed 90 days");
        }
        if (from < System.currentTimeMillis() - MAX_HISTORY_MILLIS) {
            throw new BadRequestException("Archived history is not available through this API yet");
        }
    }

    private List<Map<String, Object>> listDevices(String userId) {
        List<Map<String, AttributeValue>> memberships = query(
                membershipsTable, "userId", userId, null, null, null, true);
        List<Map<String, Object>> result = new ArrayList<>();

        for (Map<String, AttributeValue> membership : memberships) {
            String companyId = stringValue(membership.get("companyId"));
            if (companyId == null) {
                continue;
            }
            Set<String> assignedIds = assignedDeviceIds(membership.get("assignedDeviceIds"));
            Map<String, AttributeValue> values = Map.of(":companyId", AttributeValue.builder().s(companyId).build());
            Map<String, AttributeValue> lastKey = null;
            do {
                QueryRequest.Builder request = QueryRequest.builder()
                        .tableName(devicesTable)
                        .indexName("CompanyIndex")
                        .keyConditionExpression("companyId = :companyId")
                        .expressionAttributeValues(values)
                        .limit(500 - result.size());
                if (lastKey != null) {
                    request.exclusiveStartKey(lastKey);
                }
                QueryResponse response = DYNAMO.query(request.build());
                for (Map<String, AttributeValue> item : response.items()) {
                    String deviceId = stringValue(item.get("deviceId"));
                    if (deviceId != null && TenantScope.allowsDevice(assignedIds, deviceId)) {
                        result.add(toPublicDeviceMap(item));
                    }
                }
                lastKey = response.lastEvaluatedKey();
            } while (lastKey != null && !lastKey.isEmpty() && result.size() < 500);
            if (result.size() >= 500) {
                break;
            }
        }
        return result;
    }

    private void requireDeviceAccess(String userId, String deviceId) {
        Map<String, AttributeValue> device = DYNAMO.getItem(GetItemRequest.builder()
                .tableName(devicesTable)
                .key(Map.of("deviceId", AttributeValue.builder().s(deviceId).build()))
                .consistentRead(true)
                .build()).item();
        if (device == null || device.isEmpty()) {
            throw new ForbiddenException();
        }
        String companyId = stringValue(device.get("companyId"));
        if (companyId == null) {
            throw new ForbiddenException();
        }

        List<Map<String, AttributeValue>> memberships = query(
                membershipsTable, "userId", userId, "companyId", companyId, null, true);
        if (memberships.isEmpty()) {
            throw new ForbiddenException();
        }
        Set<String> assignedIds = assignedDeviceIds(memberships.get(0).get("assignedDeviceIds"));
        if (!TenantScope.allowsDevice(assignedIds, deviceId)) {
            throw new ForbiddenException();
        }
    }

    private TelemetryPage queryTelemetry(
            String deviceId, Long from, Long to, int limit, boolean ascending) {
        return queryRecords(telemetryTable, deviceId, from, to, limit, ascending);
    }

    private TelemetryPage queryRecords(
            String table, String deviceId, Long from, Long to, int limit, boolean ascending) {
        Map<String, AttributeValue> values = new HashMap<>();
        values.put(":deviceId", AttributeValue.builder().s(deviceId).build());
        String condition = "#deviceId = :deviceId";
        Map<String, String> names = new HashMap<>();
        names.put("#deviceId", "deviceId");
        if (from != null && to != null) {
            values.put(":from", AttributeValue.builder().n(Long.toString(from)).build());
            values.put(":to", AttributeValue.builder().n(Long.toString(to)).build());
            condition += " AND #eventTime BETWEEN :from AND :to";
            names.put("#eventTime", "timestamp");
        }

        QueryRequest.Builder request = QueryRequest.builder()
                .tableName(table)
                .keyConditionExpression(condition)
                .expressionAttributeNames(names)
                .expressionAttributeValues(values)
                .scanIndexForward(ascending)
                .limit(limit);

        List<Map<String, Object>> result = new ArrayList<>();
        QueryResponse response = DYNAMO.query(request.build());
        for (Map<String, AttributeValue> item : response.items()) {
            result.add(toJsonMap(item));
        }
        Long nextFrom = null;
        if (response.lastEvaluatedKey() != null && !response.lastEvaluatedKey().isEmpty() && !result.isEmpty()) {
            AttributeValue timestamp = response.lastEvaluatedKey().get("timestamp");
            if (timestamp != null && timestamp.n() != null) {
                nextFrom = Long.parseLong(timestamp.n()) + (ascending ? 1 : -1);
            }
        }
        return new TelemetryPage(result, nextFrom);
    }

    private List<Map<String, AttributeValue>> query(
            String table, String partitionKey, String partitionValue,
            String sortKey, String sortValue, String indexName, boolean consistentRead) {
        Map<String, String> names = new HashMap<>();
        names.put("#pk", partitionKey);
        Map<String, AttributeValue> values = new HashMap<>();
        values.put(":pk", AttributeValue.builder().s(partitionValue).build());
        String condition = "#pk = :pk";
        if (sortKey != null && sortValue != null) {
            names.put("#sk", sortKey);
            values.put(":sk", AttributeValue.builder().s(sortValue).build());
            condition += " AND #sk = :sk";
        }
        QueryRequest.Builder request = QueryRequest.builder()
                .tableName(table)
                .keyConditionExpression(condition)
                .expressionAttributeNames(names)
                .expressionAttributeValues(values)
                .consistentRead(consistentRead)
                .limit(500);
        if (indexName != null) {
            request.indexName(indexName).consistentRead(false);
        }
        return DYNAMO.query(request.build()).items();
    }

    private static String authenticatedUserId(APIGatewayV2HTTPEvent event) {
        if (event == null || event.getRequestContext() == null
                || event.getRequestContext().getAuthorizer() == null
                || event.getRequestContext().getAuthorizer().getJwt() == null
                || event.getRequestContext().getAuthorizer().getJwt().getClaims() == null) {
            throw new UnauthorizedException();
        }
        String subject = event.getRequestContext().getAuthorizer().getJwt().getClaims().get("sub");
        if (subject == null || subject.isBlank()) {
            throw new UnauthorizedException();
        }
        return subject;
    }

    private static long parseEpoch(String value, String name) {
        try {
            if (value == null || value.isBlank()) {
                throw new NumberFormatException();
            }
            return Long.parseLong(value);
        } catch (NumberFormatException e) {
            throw new BadRequestException("'" + name + "' must be an epoch-millisecond timestamp");
        }
    }

    private static Set<String> assignedDeviceIds(AttributeValue value) {
        if (value == null) {
            return null;
        }
        if (value.hasSs()) {
            return Set.copyOf(value.ss());
        }
        if (value.hasL()) {
            return value.l().stream()
                    .map(AttributeValue::s)
                    .filter(item -> item != null && !item.isBlank())
                    .collect(java.util.stream.Collectors.toUnmodifiableSet());
        }
        return Set.of();
    }

    private static String stringValue(AttributeValue value) {
        return value == null ? null : value.s();
    }

    private static Map<String, Object> toJsonMap(Map<String, AttributeValue> item) {
        Map<String, Object> result = new HashMap<>();
        item.forEach((key, value) -> result.put(key, toJavaValue(value)));
        return result;
    }

    private static Map<String, Object> toPublicDeviceMap(Map<String, AttributeValue> item) {
        Set<String> allowedFields = Set.of(
                "deviceId", "companyId", "companyName", "name", "plant", "model", "flowUnitLabel", "state");
        Map<String, Object> result = new HashMap<>();
        item.forEach((key, value) -> {
            if (allowedFields.contains(key)) {
                result.put(key, toJavaValue(value));
            }
        });
        return result;
    }

    private static Object toJavaValue(AttributeValue value) {
        if (value.s() != null) return value.s();
        if (value.n() != null) return numberValue(value.n());
        if (value.bool() != null) return value.bool();
        if (value.hasSs()) return value.ss();
        if (value.hasNs()) return value.ns().stream().map(ApiHandler::numberValue).toList();
        if (value.hasL()) return value.l().stream().map(ApiHandler::toJavaValue).toList();
        if (value.hasM()) return toJsonMap(value.m());
        if (value.nul() != null && value.nul()) return null;
        return null;
    }

    private static Number numberValue(String value) {
        try {
            return Long.parseLong(value);
        } catch (NumberFormatException ignored) {
            return Double.parseDouble(value);
        }
    }

    private static APIGatewayV2HTTPResponse json(int status, Object body) {
        try {
            return APIGatewayV2HTTPResponse.builder()
                    .withStatusCode(status)
                    .withHeaders(Map.of(
                            "content-type", "application/json",
                            "cache-control", "no-store"))
                    .withBody(JSON.writeValueAsString(body))
                    .build();
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Could not serialize API response", e);
        }
    }

    private static String requiredEnv(String name) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) {
            throw new IllegalStateException("Missing required environment variable: " + name);
        }
        return value;
    }

    private static final class UnauthorizedException extends RuntimeException { }
    private static final class ForbiddenException extends RuntimeException { }
    private static final class BadRequestException extends RuntimeException {
        private BadRequestException(String message) { super(message); }
    }
    private record TelemetryPage(List<Map<String, Object>> items, Long nextFrom) { }
}
