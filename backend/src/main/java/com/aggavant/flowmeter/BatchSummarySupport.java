package com.aggavant.flowmeter;

import software.amazon.awssdk.services.dynamodb.DynamoDbClient;
import software.amazon.awssdk.services.dynamodb.model.AttributeValue;
import software.amazon.awssdk.services.dynamodb.model.GetItemRequest;
import software.amazon.awssdk.services.dynamodb.model.GetItemResponse;
import software.amazon.awssdk.services.dynamodb.model.PutItemRequest;
import software.amazon.awssdk.services.dynamodb.model.QueryRequest;
import software.amazon.awssdk.services.dynamodb.model.QueryResponse;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

final class BatchSummarySupport {
    private final DynamoDbClient dynamo;
    private final String devicesTable;
    private final String preferencesTable;
    private final String telemetryTable;
    private final String batchSummariesTable;

    BatchSummarySupport(DynamoDbClient dynamo, String devicesTable, String preferencesTable,
                        String telemetryTable, String batchSummariesTable) {
        this.dynamo = dynamo;
        this.devicesTable = devicesTable;
        this.preferencesTable = preferencesTable;
        this.telemetryTable = telemetryTable;
        this.batchSummariesTable = batchSummariesTable;
    }

    void processTelemetry(Map<String, Object> payload) {
        String deviceId = text(payload.get("deviceId"));
        Long timestamp = number(payload.get("timestamp"));
        Double totalizer = decimal(payload.get("totalizer"));
        if (deviceId == null || timestamp == null || totalizer == null) return;

        Map<String, AttributeValue> device = get(devicesTable, Map.of("deviceId", s(deviceId)));
        if (device == null || "inactive".equals(s(device.get("state")))) return;
        String companyId = s(device.get("companyId"));
        if (companyId == null) return;
        Schedule schedule = schedule(companyId, device, Instant.ofEpochMilli(timestamp));
        if (schedule == null) return;

        String batchKey = schedule.batchKey();
        Map<String, AttributeValue> existing = get(batchSummariesTable,
                Map.of("companyId", s(companyId), "batchKey", s(batchKey)));
        long firstTimestamp = existing == null || n(existing.get("firstTimestamp")) == null
                ? timestamp : n(existing.get("firstTimestamp"));
        long lastTimestamp = existing == null || n(existing.get("lastTimestamp")) == null
                ? timestamp : n(existing.get("lastTimestamp"));
        double firstTotalizer = existing == null || d(existing.get("firstTotalizer")) == null
                ? totalizer : d(existing.get("firstTotalizer"));
        double lastTotalizer = existing == null || d(existing.get("lastTotalizer")) == null
                ? totalizer : d(existing.get("lastTotalizer"));

        if (timestamp < firstTimestamp) {
            firstTimestamp = timestamp;
            firstTotalizer = totalizer;
        }
        if (timestamp >= lastTimestamp) {
            lastTimestamp = timestamp;
            lastTotalizer = totalizer;
        }
        double volume = lastTotalizer - firstTotalizer;
        if (!Double.isFinite(volume) || volume < 0) volume = 0;

        Map<String, AttributeValue> item = new HashMap<>();
        item.put("companyId", s(companyId));
        item.put("batchKey", s(batchKey));
        item.put("deviceId", s(deviceId));
        item.put("scheduleSignature", s(schedule.signature));
        item.put("operatingDate", s(schedule.operatingDate));
        item.put("batchIndex", n(schedule.batchIndex));
        item.put("batchStart", n(schedule.startMillis));
        item.put("batchEnd", n(schedule.endMillis));
        item.put("firstTimestamp", n(firstTimestamp));
        item.put("lastTimestamp", n(lastTimestamp));
        item.put("firstTotalizer", n(firstTotalizer));
        item.put("lastTotalizer", n(lastTotalizer));
        item.put("volume", n(volume));
        item.put("volumeUnit", existing == null ? payloadValue(payload.get("volumeUnit"))
                : existing.get("volumeUnit"));
        item.put("updatedAt", n(System.currentTimeMillis()));
        dynamo.putItem(PutItemRequest.builder().tableName(batchSummariesTable).item(item).build());
    }

    void recalculateCompany(String companyId) {
        if (companyId == null) return;
        Map<String, AttributeValue> companyPrefs = get(preferencesTable,
                Map.of("companyId", s(companyId)));
        ZoneId zone = zone(companyPrefs);
        ScheduleDefaults defaults = scheduleDefaults(null, companyPrefs);
        LocalDate operatingDate = ZonedDateTime.now(zone).toLocalDate();
        LocalTime start = LocalTime.parse(defaults.start);
        LocalTime nowLocal = ZonedDateTime.now(zone).toLocalTime();
        if (nowLocal.isBefore(start)) operatingDate = operatingDate.minusDays(1);

        List<Map<String, AttributeValue>> devices = queryDevices(companyId);
        for (Map<String, AttributeValue> device : devices) {
            if ("inactive".equals(s(device.get("state")))) continue;
            String deviceId = s(device.get("deviceId"));
            if (deviceId == null) continue;
            ScheduleDefaults deviceDefaults = scheduleDefaults(device, companyPrefs);
            for (int dayOffset = 0; dayOffset < 4; dayOffset++) {
                LocalDate date = operatingDate.minusDays(dayOffset);
                for (int batchIndex = 0; batchIndex < deviceDefaults.count; batchIndex++) {
                    long[] window = batchWindow(zone, date, deviceDefaults, batchIndex);
                    recalculateDeviceBatch(companyId, deviceId, zone, date, deviceDefaults,
                            batchIndex, window[0], window[1]);
                }
            }
        }
    }

    private void recalculateDeviceBatch(String companyId, String deviceId, ZoneId zone,
                                        LocalDate date, ScheduleDefaults defaults, int batchIndex,
                                        long startMillis, long endMillis) {
        Map<String, String> names = new HashMap<>();
        names.put("#deviceId", "deviceId");
        names.put("#timestamp", "timestamp");
        Map<String, AttributeValue> exclusiveStartKey = null;
        List<Map<String, AttributeValue>> items = new ArrayList<>();
        do {
            QueryRequest.Builder request = QueryRequest.builder()
                    .tableName(telemetryTable)
                    .keyConditionExpression("#deviceId = :deviceId AND #timestamp BETWEEN :start AND :end")
                    .expressionAttributeNames(names)
                    .expressionAttributeValues(Map.of(
                            ":deviceId", s(deviceId),
                            ":start", n(startMillis),
                            ":end", n(endMillis - 1)))
                    .scanIndexForward(true);
            if (exclusiveStartKey != null) request.exclusiveStartKey(exclusiveStartKey);
            QueryResponse response = dynamo.query(request.build());
            items.addAll(response.items());
            exclusiveStartKey = response.lastEvaluatedKey();
        } while (exclusiveStartKey != null && !exclusiveStartKey.isEmpty());
        if (items.isEmpty()) return;
        Map<String, AttributeValue> first = items.get(0);
        Map<String, AttributeValue> last = items.get(items.size() - 1);
        Double firstTotalizer = d(first.get("totalizer"));
        Double lastTotalizer = d(last.get("totalizer"));
        if (firstTotalizer == null || lastTotalizer == null) return;
        double volume = lastTotalizer - firstTotalizer;
        if (!Double.isFinite(volume) || volume < 0) volume = 0;
        String signature = zone.getId() + "|" + defaults.start + "|" + defaults.count;
        String batchKey = deviceId + "#" + signature + "#" + date + "#" + batchIndex;
        Map<String, AttributeValue> item = new HashMap<>();
        item.put("companyId", s(companyId));
        item.put("batchKey", s(batchKey));
        item.put("deviceId", s(deviceId));
        item.put("scheduleSignature", s(signature));
        item.put("operatingDate", s(date.toString()));
        item.put("batchIndex", n(batchIndex));
        item.put("batchStart", n(startMillis));
        item.put("batchEnd", n(endMillis));
        item.put("firstTimestamp", first.get("timestamp"));
        item.put("lastTimestamp", last.get("timestamp"));
        item.put("firstTotalizer", n(firstTotalizer));
        item.put("lastTotalizer", n(lastTotalizer));
        item.put("volume", n(volume));
        if (last.get("volumeUnit") != null) item.put("volumeUnit", last.get("volumeUnit"));
        item.put("updatedAt", n(System.currentTimeMillis()));
        dynamo.putItem(PutItemRequest.builder().tableName(batchSummariesTable).item(item).build());
    }

    private Schedule schedule(String companyId, Map<String, AttributeValue> device, Instant instant) {
        Map<String, AttributeValue> prefs = get(preferencesTable, Map.of("companyId", s(companyId)));
        ZoneId zone = zone(prefs);
        ScheduleDefaults defaults = scheduleDefaults(device, prefs);
        ZonedDateTime local = instant.atZone(zone);
        LocalDate date = local.toLocalDate();
        LocalTime start = LocalTime.parse(defaults.start);
        if (local.toLocalTime().isBefore(start)) date = date.minusDays(1);
        long[] window = null;
        int batchIndex = -1;
        for (int i = 0; i < defaults.count; i++) {
            long[] candidate = batchWindow(zone, date, defaults, i);
            if (instant.toEpochMilli() >= candidate[0] && instant.toEpochMilli() < candidate[1]) {
                window = candidate;
                batchIndex = i;
                break;
            }
        }
        if (window == null) return null;
        String signature = zone.getId() + "|" + defaults.start + "|" + defaults.count;
        String deviceId = s(device.get("deviceId"));
        return new Schedule(companyId, deviceId, signature, date.toString(), batchIndex,
                window[0], window[1]);
    }

    private ScheduleDefaults scheduleDefaults(Map<String, AttributeValue> device,
                                               Map<String, AttributeValue> preferences) {
        String start = device == null ? null : s(device.get("batchStartTime"));
        if (start == null && preferences != null) start = s(preferences.get("batchStartTime"));
        if (start == null) start = "00:00";
        Integer count = device == null ? null : i(device.get("batchCount"));
        if (count == null && preferences != null) count = i(preferences.get("batchCount"));
        if (count == null || count < 1 || count > 4) count = 1;
        return new ScheduleDefaults(start, count);
    }

    private ZoneId zone(Map<String, AttributeValue> prefs) {
        String zone = prefs == null ? null : s(prefs.get("timezone"));
        try { return ZoneId.of(zone == null ? "Asia/Kolkata" : zone); }
        catch (Exception e) { return ZoneId.of("Asia/Kolkata"); }
    }

    private long[] batchWindow(ZoneId zone, LocalDate date, ScheduleDefaults defaults, int index) {
        LocalTime start = LocalTime.parse(defaults.start);
        ZonedDateTime startInstant = ZonedDateTime.of(LocalDateTime.of(date, start), zone);
        ZonedDateTime nextStart = ZonedDateTime.of(LocalDateTime.of(date.plusDays(1), start), zone);
        long duration = (nextStart.toInstant().toEpochMilli() - startInstant.toInstant().toEpochMilli())
                / defaults.count;
        long from = startInstant.toInstant().toEpochMilli() + duration * index;
        return new long[]{from, from + duration};
    }

    private List<Map<String, AttributeValue>> queryDevices(String companyId) {
        QueryResponse response = dynamo.query(QueryRequest.builder()
                .tableName(devicesTable)
                .indexName("CompanyIndex")
                .keyConditionExpression("companyId = :companyId")
                .expressionAttributeValues(Map.of(":companyId", s(companyId)))
                .build());
        return response.items();
    }

    private Map<String, AttributeValue> get(String table, Map<String, AttributeValue> key) {
        GetItemResponse response = dynamo.getItem(GetItemRequest.builder()
                .tableName(table).key(key).consistentRead(true).build());
        return response.item().isEmpty() ? null : response.item();
    }

    private static AttributeValue payloadValue(Object value) {
        if (value instanceof Number number) return n(number.doubleValue());
        if (value != null) return s(value.toString());
        return AttributeValue.builder().nul(true).build();
    }

    private static String text(Object value) { return value == null ? null : value.toString(); }
    private static Long number(Object value) {
        if (value instanceof Number number) return number.longValue();
        try { return value == null ? null : Long.parseLong(value.toString()); } catch (Exception e) { return null; }
    }
    private static Double decimal(Object value) {
        if (value instanceof Number number) return number.doubleValue();
        try { return value == null ? null : Double.parseDouble(value.toString()); } catch (Exception e) { return null; }
    }
    private static AttributeValue s(String value) { return AttributeValue.builder().s(value).build(); }
    private static AttributeValue s(Object value) { return s(value == null ? null : value.toString()); }
    private static AttributeValue n(Number value) { return AttributeValue.builder().n(value.toString()).build(); }
    private static AttributeValue n(long value) { return AttributeValue.builder().n(Long.toString(value)).build(); }
    private static String s(AttributeValue value) { return value == null ? null : value.s(); }
    private static Long n(AttributeValue value) {
        try { return value == null || value.n() == null ? null : Long.parseLong(value.n()); }
        catch (Exception e) { return null; }
    }
    private static Double d(AttributeValue value) {
        try { return value == null || value.n() == null ? null : Double.parseDouble(value.n()); }
        catch (Exception e) { return null; }
    }
    private static Integer i(AttributeValue value) {
        try { return value == null || value.n() == null ? null : Integer.parseInt(value.n()); }
        catch (Exception e) { return null; }
    }

    private record ScheduleDefaults(String start, int count) { }
    private record Schedule(String companyId, String deviceId, String signature, String operatingDate,
                            int batchIndex, long startMillis, long endMillis) {
        String batchKey() { return deviceId + "#" + signature + "#" + operatingDate + "#" + batchIndex; }
    }
}
