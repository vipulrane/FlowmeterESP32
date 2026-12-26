package com.aggavant.flowmeter;

import com.amazonaws.services.lambda.runtime.Context;
import com.amazonaws.services.lambda.runtime.RequestHandler;
import com.amazonaws.services.lambda.runtime.events.APIGatewayV2HTTPEvent;
import com.amazonaws.services.lambda.runtime.events.APIGatewayV2HTTPResponse;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import software.amazon.awssdk.core.SdkBytes;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.cognitoidentityprovider.CognitoIdentityProviderClient;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminAddUserToGroupRequest;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminCreateUserRequest;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminDisableUserRequest;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminEnableUserRequest;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminListGroupsForUserRequest;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminRemoveUserFromGroupRequest;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminUpdateUserAttributesRequest;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AttributeType;
import software.amazon.awssdk.services.cognitoidentityprovider.model.DeliveryMediumType;
import software.amazon.awssdk.services.cognitoidentityprovider.model.ListUsersRequest;
import software.amazon.awssdk.services.cognitoidentityprovider.model.UserType;
import software.amazon.awssdk.services.cognitoidentityprovider.model.UsernameExistsException;
import software.amazon.awssdk.services.dynamodb.DynamoDbClient;
import software.amazon.awssdk.services.dynamodb.model.AttributeValue;
import software.amazon.awssdk.services.dynamodb.model.ConditionalCheckFailedException;
import software.amazon.awssdk.services.dynamodb.model.GetItemRequest;
import software.amazon.awssdk.services.dynamodb.model.PutItemRequest;
import software.amazon.awssdk.services.dynamodb.model.QueryRequest;
import software.amazon.awssdk.services.dynamodb.model.QueryResponse;
import software.amazon.awssdk.services.dynamodb.model.ScanRequest;
import software.amazon.awssdk.services.dynamodb.model.ScanResponse;
import software.amazon.awssdk.services.dynamodb.model.UpdateItemRequest;
import software.amazon.awssdk.services.iotdataplane.IotDataPlaneClient;
import software.amazon.awssdk.services.iotdataplane.model.PublishRequest;
import software.amazon.awssdk.services.iot.IotClient;
import software.amazon.awssdk.services.iot.model.CreateJobRequest;
import software.amazon.awssdk.services.iot.model.DescribeJobExecutionRequest;
import software.amazon.awssdk.services.iot.model.DescribeJobRequest;
import software.amazon.awssdk.services.iot.model.DescribeThingRequest;
import software.amazon.awssdk.services.iot.model.JobExecutionsRolloutConfig;
import software.amazon.awssdk.services.iot.model.ListJobExecutionsForJobRequest;
import software.amazon.awssdk.services.iot.model.ResourceNotFoundException;
import software.amazon.awssdk.services.iot.model.TargetSelection;
import software.amazon.awssdk.services.iot.model.TimeoutConfig;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectRequest;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.s3.model.S3Object;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.PutObjectPresignRequest;

import java.net.URI;
import java.time.Duration;
import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;

public final class ApiHandler implements RequestHandler<APIGatewayV2HTTPEvent, APIGatewayV2HTTPResponse> {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final long MAX_HISTORY_MILLIS = 90L * 24 * 60 * 60 * 1000;
    private static final int MAX_HISTORY_ITEMS = 500;
    private static final int MAX_COMPANIES = 5000;
    private static final int MAX_LATEST_READINGS = 500;
    private static final int MAX_COMPANY_LOGO_BYTES = 2 * 1024 * 1024;
    private static final int MAX_COMPANY_LOGO_BASE64_LENGTH = ((MAX_COMPANY_LOGO_BYTES + 2) / 3) * 4;
    private static final int MAX_FIRMWARE_BYTES = 1_900_000;
    private static final int MAX_FIRMWARE_TARGETS = 50;
    private static final Set<String> COMPANY_LOGO_CONTENT_TYPES =
            Set.of("image/png", "image/jpeg", "image/webp");
    private static final Pattern ID_PATTERN = Pattern.compile("[A-Za-z0-9][A-Za-z0-9_-]{0,79}");
    private static final Pattern EMAIL_PATTERN = Pattern.compile("[^\\s@]+@[^\\s@]+\\.[^\\s@]+");
    private static final Pattern SIM_PHONE_PATTERN = Pattern.compile("\\+?[0-9][0-9 ()-]{4,30}");
    private static final Pattern FIRMWARE_VERSION_PATTERN = Pattern.compile(
            "(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)");
    private static final Pattern SHA256_PATTERN = Pattern.compile("[a-fA-F0-9]{64}");

    private final DynamoDbClient dynamo;
    private final CognitoIdentityProviderClient cognito;
    private final String devicesTable;
    private final String membershipsTable;
    private final String telemetryTable;
    private final String alarmsTable;
    private final String companiesTable;
    private final String preferencesTable;
    private final String deviceParameterCommandsTable;
    private final String userPoolId;
    private final IotDataPlaneClient iotData;
    private final IotClient iot;
    private final S3Client s3;
    private final S3Presigner s3Presigner;
    private final String dashboardBucket;
    private final String firmwareBucket;
    private String batchSummariesTable;

    public ApiHandler() {
        this(
                DynamoDbClient.create(),
                CognitoIdentityProviderClient.create(),
                requiredEnv("DEVICES_TABLE"),
                requiredEnv("MEMBERSHIPS_TABLE"),
                requiredEnv("TELEMETRY_TABLE"),
                requiredEnv("ALARMS_TABLE"),
                requiredEnv("COMPANIES_TABLE"),
                requiredEnv("PREFERENCES_TABLE"),
                requiredEnv("USER_POOL_ID"),
                IotDataPlaneClient.builder()
                        .endpointOverride(URI.create("https://" + requiredEnv("IOT_ENDPOINT")))
                        .region(Region.of(requiredEnv("AWS_REGION")))
                        .build(),
                S3Client.create(),
                requiredEnv("DASHBOARD_BUCKET"),
                requiredEnv("DEVICE_PARAMETER_COMMANDS_TABLE"),
                IotClient.builder().region(Region.of(requiredEnv("AWS_REGION"))).build(),
                S3Presigner.builder().region(Region.of(requiredEnv("AWS_REGION"))).build(),
                requiredEnv("FIRMWARE_BUCKET"));
        this.batchSummariesTable = envOrNull("BATCH_SUMMARIES_TABLE");
    }

    ApiHandler(
            DynamoDbClient dynamo,
            String devicesTable,
            String membershipsTable,
            String telemetryTable,
            String alarmsTable) {
        this(dynamo, null, devicesTable, membershipsTable, telemetryTable, alarmsTable,
                "companies", "preferences", "user-pool", null);
    }

    ApiHandler(
            DynamoDbClient dynamo,
            CognitoIdentityProviderClient cognito,
            String devicesTable,
            String membershipsTable,
            String telemetryTable,
            String alarmsTable,
            String companiesTable,
            String preferencesTable,
            String userPoolId) {
        this(dynamo, cognito, devicesTable, membershipsTable, telemetryTable, alarmsTable,
                companiesTable, preferencesTable, userPoolId, null);
    }

    ApiHandler(
            DynamoDbClient dynamo,
            CognitoIdentityProviderClient cognito,
            String devicesTable,
            String membershipsTable,
            String telemetryTable,
            String alarmsTable,
            String companiesTable,
            String preferencesTable,
            String userPoolId,
            IotDataPlaneClient iotData) {
        this(dynamo, cognito, devicesTable, membershipsTable, telemetryTable, alarmsTable,
                companiesTable, preferencesTable, userPoolId, iotData, null, null);
    }

    ApiHandler(
            DynamoDbClient dynamo,
            CognitoIdentityProviderClient cognito,
            String devicesTable,
            String membershipsTable,
            String telemetryTable,
            String alarmsTable,
            String companiesTable,
            String preferencesTable,
            String userPoolId,
            IotDataPlaneClient iotData,
            S3Client s3,
            String dashboardBucket) {
        this(dynamo, cognito, devicesTable, membershipsTable, telemetryTable, alarmsTable,
                companiesTable, preferencesTable, userPoolId, iotData, s3, dashboardBucket,
                "device-parameter-commands");
    }

    ApiHandler(
            DynamoDbClient dynamo,
            CognitoIdentityProviderClient cognito,
            String devicesTable,
            String membershipsTable,
            String telemetryTable,
            String alarmsTable,
            String companiesTable,
            String preferencesTable,
            String userPoolId,
            IotDataPlaneClient iotData,
            S3Client s3,
            String dashboardBucket,
            String deviceParameterCommandsTable) {
        this(dynamo, cognito, devicesTable, membershipsTable, telemetryTable, alarmsTable,
                companiesTable, preferencesTable, userPoolId, iotData, s3, dashboardBucket,
                deviceParameterCommandsTable, null, null, null);
    }

    ApiHandler(
            DynamoDbClient dynamo,
            CognitoIdentityProviderClient cognito,
            String devicesTable,
            String membershipsTable,
            String telemetryTable,
            String alarmsTable,
            String companiesTable,
            String preferencesTable,
            String userPoolId,
            IotDataPlaneClient iotData,
            S3Client s3,
            String dashboardBucket,
            String deviceParameterCommandsTable,
            IotClient iot,
            S3Presigner s3Presigner,
            String firmwareBucket) {
        this.dynamo = dynamo;
        this.cognito = cognito;
        this.devicesTable = devicesTable;
        this.membershipsTable = membershipsTable;
        this.telemetryTable = telemetryTable;
        this.alarmsTable = alarmsTable;
        this.companiesTable = companiesTable;
        this.preferencesTable = preferencesTable;
        this.deviceParameterCommandsTable = deviceParameterCommandsTable;
        this.userPoolId = userPoolId;
        this.iotData = iotData;
        this.iot = iot;
        this.s3 = s3;
        this.s3Presigner = s3Presigner;
        this.dashboardBucket = dashboardBucket;
        this.firmwareBucket = firmwareBucket;
    }

    @Override
    public APIGatewayV2HTTPResponse handleRequest(APIGatewayV2HTTPEvent event, Context context) {
        try {
            String userId = authenticatedUserId(event);
            String method = event.getRequestContext().getHttp().getMethod();
            String path = event.getRawPath();
            Map<String, String> claims = event.getRequestContext().getAuthorizer().getJwt().getClaims();

            if ("GET".equals(method) && "/v1/devices".equals(path)) {
                return json(200, Map.of("devices", listDevices(userId, claims)));
            }
            if ("GET".equals(method) && "/v1/devices/latest".equals(path)) {
                return latestReadings(event, userId, claims);
            }
            if ("GET".equals(method) && "/v1/batch-summaries".equals(path)) {
                return batchSummaries(event, userId, claims);
            }
            if ("POST".equals(method) && "/v1/admin/batch-summaries/recalculate".equals(path)) {
                requireSuperAdmin(claims);
                String companyId = requirePathId(queryParameter(event, "companyId"), "Company ID");
                BatchSummarySupport support = new BatchSummarySupport(
                        dynamo, devicesTable, preferencesTable, telemetryTable, batchSummariesTable);
                support.recalculateCompany(companyId);
                return json(200, Map.of("status", "recalculated", "companyId", companyId));
            }
            if ("GET".equals(method) && "/v1/companies".equals(path)) {
                return json(200, Map.of("companies", listUserCompanies(userId)));
            }

            String[] segments = path.split("/");
            if (segments.length == 5 && "v1".equals(segments[1])
                    && "companies".equals(segments[2]) && "preferences".equals(segments[4])
                    && "GET".equals(method)) {
                return getCompanyPreferences(
                        userId, requirePathId(segments[3], "Company ID"), claims);
            }
            if (segments.length == 4 && "v1".equals(segments[1])
                    && "admin".equals(segments[2]) && "companies".equals(segments[3])) {
                requireSuperAdmin(claims);
                if ("GET".equals(method)) {
                    return json(200, Map.of("companies", listCompanies()));
                }
                if ("POST".equals(method)) {
                    return createCompany(event);
                }
            }
            if (segments.length == 6 && "v1".equals(segments[1])
                    && "admin".equals(segments[2]) && "companies".equals(segments[3])
                    && "logo".equals(segments[5]) && "PUT".equals(method)) {
                requireSuperAdmin(claims);
                return uploadCompanyLogo(event, requirePathId(segments[4], "Company ID"));
            }
            if (segments.length == 6 && "v1".equals(segments[1])
                    && "admin".equals(segments[2]) && "companies".equals(segments[3])
                    && "preferences".equals(segments[5])) {
                requireSuperAdmin(claims);
                String companyId = requirePathId(segments[4], "Company ID");
                if ("GET".equals(method)) {
                    return getPreferences(companyId);
                }
                if ("PUT".equals(method)) {
                    return savePreferences(event, companyId);
                }
            }
            if (segments.length == 4 && "v1".equals(segments[1])
                    && "admin".equals(segments[2]) && "devices".equals(segments[3])) {
                requireSuperAdmin(claims);
                if ("GET".equals(method)) {
                    return listAdminDevices(event);
                }
                if ("POST".equals(method)) {
                    return createDevice(event);
                }
            }
            if (segments.length == 5 && "v1".equals(segments[1])
                    && "admin".equals(segments[2]) && "devices".equals(segments[3])) {
                requireSuperAdmin(claims);
                if ("PATCH".equals(method)) {
                    return updateDevice(event, requirePathId(segments[4], "Device ID"));
                }
            }
            if (segments.length == 4 && "v1".equals(segments[1])
                    && "admin".equals(segments[2]) && "firmware".equals(segments[3])
                    && "GET".equals(method)) {
                requireSuperAdmin(claims);
                return listFirmware(event);
            }
            if (segments.length == 5 && "v1".equals(segments[1])
                    && "admin".equals(segments[2]) && "firmware".equals(segments[3])) {
                requireSuperAdmin(claims);
                if ("uploads".equals(segments[4]) && "POST".equals(method)) {
                    return createFirmwareUploadUrl(event);
                }
                if ("jobs".equals(segments[4]) && "POST".equals(method)) {
                    return createFirmwareJob(event);
                }
            }
            if (segments.length == 6 && "v1".equals(segments[1])
                    && "admin".equals(segments[2]) && "firmware".equals(segments[3])
                    && "jobs".equals(segments[4]) && "GET".equals(method)) {
                requireSuperAdmin(claims);
                return firmwareJobStatus(requirePathId(segments[5], "Job ID"));
            }
            if (segments.length == 4 && "v1".equals(segments[1])
                    && "admin".equals(segments[2]) && "users".equals(segments[3])) {
                if ("GET".equals(method)) {
                    return listAdminUsers(event, userId, claims);
                }
                if ("POST".equals(method)) {
                    return createUser(event, userId, claims);
                }
            }
            if (segments.length == 5 && "v1".equals(segments[1])
                    && "admin".equals(segments[2]) && "users".equals(segments[3])) {
                if ("PATCH".equals(method)) {
                    return updateUser(event, requirePathId(segments[4], "User ID"), userId, claims);
                }
            }
            if (segments.length == 5 && "v1".equals(segments[1]) && "devices".equals(segments[2])) {
                String deviceId = segments[3];
                if (deviceId.isBlank()) {
                    return json(400, Map.of("error", "Device ID is required"));
                }
                requireDeviceAccess(userId, deviceId, claims);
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
                if ("configuration".equals(segments[4]) && "POST".equals(method)) {
                    requireParameterWriteAccess(userId, deviceId, claims);
                    return writeDeviceParameters(event, deviceId);
                }
                if ("alarms".equals(segments[4]) && "GET".equals(method)) {
                    return alarms(event, deviceId);
                }
            }
            if (segments.length == 6 && "v1".equals(segments[1]) && "devices".equals(segments[2])
                    && "configuration".equals(segments[4]) && "read".equals(segments[5])
                    && "POST".equals(method)) {
                String deviceId = requirePathId(segments[3], "Device ID");
                requireDeviceAccess(userId, deviceId, claims);
                return requestDeviceParameters(deviceId);
            }
            if (segments.length == 7 && "v1".equals(segments[1]) && "devices".equals(segments[2])
                    && "configuration".equals(segments[4]) && "commands".equals(segments[5])
                    && "GET".equals(method)) {
                String deviceId = requirePathId(segments[3], "Device ID");
                String requestId = requirePathId(segments[6], "Request ID");
                requireDeviceAccess(userId, deviceId, claims);
                return deviceParameterCommandStatus(deviceId, requestId);
            }

            return json(404, Map.of("error", "Route not found"));
        } catch (UnauthorizedException e) {
            return json(401, Map.of("error", "Authentication is required"));
        } catch (ForbiddenException e) {
            return json(403, Map.of("error", "Access denied"));
        } catch (BadRequestException e) {
            return json(400, Map.of("error", e.getMessage()));
        } catch (NotFoundException e) {
            return json(404, Map.of("error", e.getMessage()));
        } catch (UsernameExistsException e) {
            return json(409, Map.of("error", "A Cognito user with that email already exists"));
        } catch (ConditionalCheckFailedException e) {
            return json(409, Map.of("error", "The requested record already exists or changed"));
        } catch (DeviceSettingsDeliveryException e) {
            if (context != null) {
                context.getLogger().log("Device storage settings delivery failed");
            }
            return json(502, Map.of(
                    "error", "Storage settings were saved but could not be sent to the device; retry the toggle"));
        } catch (DeviceParameterCommandException e) {
            if (context != null) {
                context.getLogger().log("Device parameter command delivery failed");
            }
            return json(502, Map.of(
                    "error", "The flowmeter command could not be sent; check the device connection and retry"));
        } catch (RuntimeException e) {
            if (context != null) {
                context.getLogger().log("Request failed: " + e.getClass().getSimpleName());
            }
            return json(500, Map.of("error", "Request could not be completed"));
        }
    }

    private List<Map<String, Object>> listCompanies() {
        Map<String, Map<String, Object>> byId = new HashMap<>();
        scanAll(companiesTable).forEach(item -> {
            Map<String, Object> company = toPublicCompanyMap(item);
            Object companyId = company.get("companyId");
            if (companyId instanceof String id) byId.put(id, company);
        });
        scanAll(devicesTable).forEach(item -> {
            String companyId = stringValue(item.get("companyId"));
            if (companyId != null && !companyId.isBlank()) {
                String companyName = stringValue(item.get("companyName"));
                if (companyName == null || companyName.isBlank()) companyName = companyId;
                byId.putIfAbsent(companyId, Map.of(
                        "companyId", companyId,
                        "companyName", companyName,
                        "state", "active"));
            }
        });
        return byId.values().stream()
                .sorted(java.util.Comparator.comparing(value -> String.valueOf(value.get("companyName"))))
                .toList();
    }

    private APIGatewayV2HTTPResponse createCompany(APIGatewayV2HTTPEvent event) {
        Map<String, Object> body = requestBody(event);
        rejectUnknownFields(body, Set.of("companyId", "companyName"));
        String companyId = requirePathId(requiredString(body, "companyId", 80), "Company ID");
        String companyName = requiredString(body, "companyName", 120);
        Map<String, AttributeValue> item = new HashMap<>();
        item.put("companyId", stringAttribute(companyId));
        item.put("companyName", stringAttribute(companyName));
        item.put("state", stringAttribute("active"));
        item.put("createdAt", numberAttribute(System.currentTimeMillis()));
        dynamo.putItem(PutItemRequest.builder()
                .tableName(companiesTable)
                .item(item)
                .conditionExpression("attribute_not_exists(companyId)")
                .build());
        return json(201, Map.of("company", toPublicCompanyMap(item)));
    }

    private APIGatewayV2HTTPResponse uploadCompanyLogo(
            APIGatewayV2HTTPEvent event, String companyId) {
        if (s3 == null || dashboardBucket == null || dashboardBucket.isBlank()) {
            throw new IllegalStateException("Company logo storage is not configured");
        }
        Map<String, AttributeValue> company = requireCompany(companyId);
        Map<String, Object> body = requestBody(event);
        rejectUnknownFields(body, Set.of("contentType", "imageBase64"));
        String contentType = requiredString(body, "contentType", 40);
        if (!COMPANY_LOGO_CONTENT_TYPES.contains(contentType)) {
            throw new BadRequestException("'contentType' must be PNG, JPEG, or WebP");
        }
        String imageBase64 = requiredString(
                body, "imageBase64", MAX_COMPANY_LOGO_BASE64_LENGTH);
        byte[] imageBytes;
        try {
            imageBytes = Base64.getDecoder().decode(imageBase64);
        } catch (IllegalArgumentException e) {
            throw new BadRequestException("'imageBase64' must contain valid base64 data");
        }
        if (imageBytes.length == 0 || imageBytes.length > MAX_COMPANY_LOGO_BYTES
                || !hasImageSignature(imageBytes, contentType)) {
            throw new BadRequestException("Logo must be a valid PNG, JPEG, or WebP image up to 2 MB");
        }

        String logoKey = "company-logos/" + companyId + "/logo";
        s3.putObject(PutObjectRequest.builder()
                        .bucket(dashboardBucket)
                        .key(logoKey)
                        .contentType(contentType)
                        .cacheControl("no-cache, no-store, must-revalidate")
                        .build(),
                RequestBody.fromBytes(imageBytes));
        Map<String, AttributeValue> companyRecord = dynamo.getItem(GetItemRequest.builder()
                .tableName(companiesTable)
                .key(Map.of("companyId", stringAttribute(companyId)))
                .consistentRead(true)
                .build()).item();
        if (companyRecord == null || companyRecord.isEmpty()) {
            Map<String, AttributeValue> newCompany = new HashMap<>();
            newCompany.put("companyId", stringAttribute(companyId));
            String companyName = stringValue(company.get("companyName"));
            newCompany.put("companyName", stringAttribute(
                    companyName == null || companyName.isBlank() ? companyId : companyName));
            newCompany.put("state", stringAttribute("active"));
            newCompany.put("logoKey", stringAttribute(logoKey));
            newCompany.put("createdAt", numberAttribute(System.currentTimeMillis()));
            try {
                dynamo.putItem(PutItemRequest.builder()
                        .tableName(companiesTable)
                        .item(newCompany)
                        .conditionExpression("attribute_not_exists(companyId)")
                        .build());
            } catch (ConditionalCheckFailedException e) {
                updateCompanyLogoKey(companyId, logoKey);
            }
        } else {
            updateCompanyLogoKey(companyId, logoKey);
        }
        return json(200, Map.of("logoKey", logoKey));
    }

    private APIGatewayV2HTTPResponse listFirmware(APIGatewayV2HTTPEvent event) {
        if (s3 == null || firmwareBucket == null || firmwareBucket.isBlank()) {
            throw new IllegalStateException("Firmware storage is not configured");
        }
        String companyId = requirePathId(queryParameter(event, "companyId"), "Company ID");
        requireCompany(companyId);
        String prefix = firmwarePrefix(companyId);
        List<Map<String, Object>> firmware = new ArrayList<>();
        String continuationToken = null;
        do {
            var page = s3.listObjectsV2(ListObjectsV2Request.builder()
                    .bucket(firmwareBucket)
                    .prefix(prefix)
                    .maxKeys(1000)
                    .continuationToken(continuationToken)
                    .build());
            for (S3Object object : page.contents()) {
                String key = object.key();
                if (!key.startsWith(prefix) || !key.endsWith(".bin")) {
                    continue;
                }
                String version = key.substring(prefix.length(), key.length() - ".bin".length());
                if (!FIRMWARE_VERSION_PATTERN.matcher(version).matches()
                        || !firmwareKey(companyId, version).equals(key)) {
                    continue;
                }
                try {
                    var firmwareObject = s3.headObject(HeadObjectRequest.builder()
                            .bucket(firmwareBucket)
                            .key(key)
                            .build());
                    Map<String, String> firmwareMetadata = firmwareObject.metadata() == null
                            ? Map.of() : firmwareObject.metadata();
                    String sha256 = firmwareMetadata.get("sha256");
                    if (firmwareObject.contentLength() == null
                            || firmwareObject.contentLength() < 1
                            || firmwareObject.contentLength() > MAX_FIRMWARE_BYTES
                            || !companyId.equals(firmwareMetadata.get("company-id"))
                            || !version.equals(firmwareMetadata.get("firmware-version"))
                            || sha256 == null || !SHA256_PATTERN.matcher(sha256).matches()) {
                        continue;
                    }
                    firmware.add(Map.of(
                            "companyId", companyId,
                            "version", version,
                            "firmwareKey", key,
                            "sha256", sha256.toLowerCase(java.util.Locale.ROOT),
                            "sizeBytes", firmwareObject.contentLength(),
                            "lastModified", object.lastModified() == null
                                    ? Instant.EPOCH.toString() : object.lastModified().toString()));
                } catch (S3Exception e) {
                    if (e.statusCode() != 404) {
                        throw e;
                    }
                }
            }
            continuationToken = Boolean.TRUE.equals(page.isTruncated())
                    ? page.nextContinuationToken() : null;
        } while (continuationToken != null);

        firmware.sort(Comparator.comparing(
                item -> Instant.parse((String) item.get("lastModified")), Comparator.reverseOrder()));
        return json(200, Map.of("firmware", firmware));
    }

    private APIGatewayV2HTTPResponse createFirmwareUploadUrl(APIGatewayV2HTTPEvent event) {
        Map<String, Object> body = requestBody(event);
        rejectUnknownFields(body, Set.of("companyId", "version", "sizeBytes", "sha256"));
        String companyId = requirePathId(requiredString(body, "companyId", 80), "Company ID");
        String version = requiredFirmwareVersion(body);
        int sizeBytes = requiredInteger(body, "sizeBytes", 1, MAX_FIRMWARE_BYTES);
        String sha256 = requiredSha256(body);
        requireCompany(companyId);
        if (s3Presigner == null || firmwareBucket == null || firmwareBucket.isBlank()) {
            throw new IllegalStateException("Firmware storage is not configured");
        }
        String key = firmwareKey(companyId, version);

        PutObjectRequest putObject = PutObjectRequest.builder()
                .bucket(firmwareBucket)
                .key(key)
                .contentType("application/octet-stream")
                .metadata(Map.of(
                        "company-id", companyId,
                        "firmware-version", version,
                        "sha256", sha256))
                .build();
        var presigned = s3Presigner.presignPutObject(PutObjectPresignRequest.builder()
                .signatureDuration(Duration.ofMinutes(15))
                .putObjectRequest(putObject)
                .build());
        return json(200, Map.of(
                "uploadUrl", presigned.url().toString(),
                "firmwareKey", key,
                "requiredHeaders", Map.of(
                        "Content-Type", "application/octet-stream",
                        "x-amz-meta-company-id", companyId,
                        "x-amz-meta-firmware-version", version,
                        "x-amz-meta-sha256", sha256)));
    }

    private APIGatewayV2HTTPResponse createFirmwareJob(APIGatewayV2HTTPEvent event) {
        if (iot == null || s3 == null || s3Presigner == null
                || firmwareBucket == null || firmwareBucket.isBlank()) {
            throw new IllegalStateException("Firmware update services are not configured");
        }
        Map<String, Object> body = requestBody(event);
        rejectUnknownFields(body, Set.of("companyId", "version", "firmwareKey", "sha256", "deviceIds"));
        String companyId = requirePathId(requiredString(body, "companyId", 80), "Company ID");
        String version = requiredFirmwareVersion(body);
        String sha256 = requiredSha256(body);
        String firmwareKey = requiredString(body, "firmwareKey", 200);
        if (!firmwareKey.equals(firmwareKey(companyId, version))) {
            throw new BadRequestException("'firmwareKey' does not match the requested version");
        }
        requireCompany(companyId);
        Object rawDeviceIds = body.get("deviceIds");
        if (!(rawDeviceIds instanceof List<?> values) || values.isEmpty()
                || values.size() > MAX_FIRMWARE_TARGETS) {
            throw new BadRequestException("'deviceIds' must contain 1 to "
                    + MAX_FIRMWARE_TARGETS + " flowmeters");
        }
        Set<String> deviceIds = values.stream().map(value -> {
            if (!(value instanceof String text) || text.isBlank()) {
                throw new BadRequestException("'deviceIds' must contain non-empty strings");
            }
            return requirePathId(text, "Device ID");
        }).collect(java.util.stream.Collectors.toUnmodifiableSet());
        if (deviceIds.size() != values.size()) {
            throw new BadRequestException("'deviceIds' must not contain duplicates");
        }

        List<String> thingArns = new ArrayList<>();
        for (String deviceId : deviceIds) {
            Map<String, AttributeValue> device = dynamo.getItem(GetItemRequest.builder()
                    .tableName(devicesTable)
                    .key(Map.of("deviceId", stringAttribute(deviceId)))
                    .consistentRead(true)
                    .build()).item();
            if (device == null || device.isEmpty()) {
                throw new BadRequestException("Flowmeter '" + deviceId + "' is not registered");
            }
            if ("inactive".equals(stringValue(device.get("state")))) {
                throw new BadRequestException("Flowmeter '" + deviceId + "' is inactive");
            }
            if (!companyId.equals(stringValue(device.get("companyId")))) {
                throw new BadRequestException(
                        "Flowmeter '" + deviceId + "' does not belong to the selected company");
            }
            try {
                String thingArn = iot.describeThing(DescribeThingRequest.builder()
                        .thingName(deviceId)
                        .build()).thingArn();
                thingArns.add(thingArn);
            } catch (ResourceNotFoundException e) {
                throw new BadRequestException(
                        "AWS IoT Thing '" + deviceId + "' must be provisioned before OTA updates");
            }
        }

        var firmwareObject = getFirmwareObject(firmwareKey);
        Map<String, String> firmwareMetadata = firmwareObject.metadata() == null
                ? Map.of() : firmwareObject.metadata();
        if (firmwareObject.contentLength() == null
                || firmwareObject.contentLength() < 1
                || firmwareObject.contentLength() > MAX_FIRMWARE_BYTES
                || !companyId.equals(firmwareMetadata.get("company-id"))
                || !version.equals(firmwareMetadata.get("firmware-version"))
                || !sha256.equals(firmwareMetadata.get("sha256"))) {
            throw new BadRequestException("Uploaded firmware is missing or its metadata does not match");
        }

        GetObjectRequest.Builder firmwareDownload = GetObjectRequest.builder()
                .bucket(firmwareBucket)
                .key(firmwareKey);
        if (firmwareObject.versionId() != null && !firmwareObject.versionId().isBlank()) {
            firmwareDownload.versionId(firmwareObject.versionId());
        }
        var firmwareUrl = s3Presigner.presignGetObject(GetObjectPresignRequest.builder()
                .signatureDuration(Duration.ofDays(7))
                .getObjectRequest(firmwareDownload.build())
                .build()).url().toString();
        String jobDocument;
        try {
            jobDocument = JSON.writeValueAsString(Map.of(
                    "firmwareVersion", version,
                    "firmwareUrl", firmwareUrl,
                    "sha256", sha256,
                    "sizeBytes", firmwareObject.contentLength()));
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Could not serialize firmware job document", e);
        }

        String jobId = "fw-" + UUID.randomUUID().toString().replace("-", "");
        iot.createJob(CreateJobRequest.builder()
                .jobId(jobId)
                .targets(thingArns)
                .targetSelection(TargetSelection.SNAPSHOT)
                .document(jobDocument)
                .description("Flowmeter firmware " + version)
                .jobExecutionsRolloutConfig(JobExecutionsRolloutConfig.builder()
                        .maximumPerMinute(5)
                        .build())
                .timeoutConfig(TimeoutConfig.builder()
                        .inProgressTimeoutInMinutes(120L)
                        .build())
                .build());

        return json(202, Map.of(
                "jobId", jobId,
                "version", version,
                "deviceIds", deviceIds,
                "status", "QUEUED"));
    }

    private APIGatewayV2HTTPResponse firmwareJobStatus(String jobId) {
        if (iot == null) {
            throw new IllegalStateException("Firmware job service is not configured");
        }
        var job = iot.describeJob(DescribeJobRequest.builder().jobId(jobId).build()).job();
        var executions = iot.listJobExecutionsForJob(ListJobExecutionsForJobRequest.builder()
                .jobId(jobId)
                .maxResults(MAX_FIRMWARE_TARGETS)
                .build()).executionSummaries().stream().map(execution -> {
                    String thingArn = execution.thingArn();
                    String deviceId = thingArn.substring(thingArn.lastIndexOf('/') + 1);
                    var summary = execution.jobExecutionSummary();
                    Map<String, String> statusDetails = Map.of();
                    if ("IN_PROGRESS".equals(summary.statusAsString())) {
                        var executionDetails = iot.describeJobExecution(DescribeJobExecutionRequest.builder()
                                .jobId(jobId)
                                .thingName(deviceId)
                                .build()).execution();
                        if (executionDetails != null && executionDetails.statusDetails() != null
                                && executionDetails.statusDetails().hasDetailsMap()) {
                            statusDetails = executionDetails.statusDetails().detailsMap();
                        }
                    }
                    return Map.of(
                            "deviceId", deviceId,
                            "status", summary.statusAsString(),
                            "statusDetails", statusDetails);
                }).toList();
        return json(200, Map.of(
                "jobId", jobId,
                "status", job.statusAsString(),
                "executions", executions));
    }

    private software.amazon.awssdk.services.s3.model.HeadObjectResponse getFirmwareObject(String key) {
        try {
            return s3.headObject(HeadObjectRequest.builder()
                    .bucket(firmwareBucket)
                    .key(key)
                    .build());
        } catch (S3Exception e) {
            if (e.statusCode() == 404) {
                throw new BadRequestException("Upload the firmware image before creating its update job");
            }
            throw e;
        }
    }

    private static String requiredFirmwareVersion(Map<String, Object> body) {
        String version = requiredString(body, "version", 64);
        if (!FIRMWARE_VERSION_PATTERN.matcher(version).matches()) {
            throw new BadRequestException("'version' must use three numeric components, such as 1.1.1");
        }
        return version;
    }

    private static String requiredSha256(Map<String, Object> body) {
        String sha256 = requiredString(body, "sha256", 64).toLowerCase(java.util.Locale.ROOT);
        if (!SHA256_PATTERN.matcher(sha256).matches()) {
            throw new BadRequestException("'sha256' must be a 64-character hexadecimal checksum");
        }
        return sha256;
    }

    private static String firmwarePrefix(String companyId) {
        return "firmware/" + companyId + "/";
    }

    private static String firmwareKey(String companyId, String version) {
        return firmwarePrefix(companyId) + version + ".bin";
    }

    private void updateCompanyLogoKey(String companyId, String logoKey) {
        dynamo.updateItem(UpdateItemRequest.builder()
                .tableName(companiesTable)
                .key(Map.of("companyId", stringAttribute(companyId)))
                .updateExpression("SET #logoKey = :logoKey")
                .expressionAttributeNames(Map.of("#logoKey", "logoKey"))
                .expressionAttributeValues(Map.of(":logoKey", stringAttribute(logoKey)))
                .conditionExpression("attribute_exists(companyId)")
                .build());
    }

    private static boolean hasImageSignature(byte[] bytes, String contentType) {
        return switch (contentType) {
            case "image/png" -> bytes.length >= 8
                    && bytes[0] == (byte) 0x89 && bytes[1] == 'P' && bytes[2] == 'N'
                    && bytes[3] == 'G' && bytes[4] == 0x0d && bytes[5] == 0x0a
                    && bytes[6] == 0x1a && bytes[7] == 0x0a;
            case "image/jpeg" -> bytes.length >= 3
                    && bytes[0] == (byte) 0xff && bytes[1] == (byte) 0xd8
                    && bytes[2] == (byte) 0xff;
            case "image/webp" -> bytes.length >= 12
                    && "RIFF".equals(new String(bytes, 0, 4, java.nio.charset.StandardCharsets.US_ASCII))
                    && "WEBP".equals(new String(bytes, 8, 4, java.nio.charset.StandardCharsets.US_ASCII));
            default -> false;
        };
    }

    private APIGatewayV2HTTPResponse listAdminDevices(APIGatewayV2HTTPEvent event) {
        String companyId = queryParameter(event, "companyId");
        requireCompany(companyId);
        List<Map<String, AttributeValue>> items =
                queryCompanyItems(devicesTable, "CompanyIndex", companyId);
        return json(200, Map.of("devices", items.stream().map(ApiHandler::toAdminDeviceMap).toList()));
    }

    private APIGatewayV2HTTPResponse createDevice(APIGatewayV2HTTPEvent event) {
        Map<String, Object> body = requestBody(event);
        rejectUnknownFields(body, Set.of(
                "deviceId", "companyId", "name", "plant", "model", "flowUnitLabel",
                "simPhoneNumber", "simExpiryDate", "batchStartTime", "batchCount"));
        String deviceId = requirePathId(requiredString(body, "deviceId", 80), "Device ID");
        String companyId = requirePathId(requiredString(body, "companyId", 80), "Company ID");
        Map<String, AttributeValue> company = requireCompany(companyId);
        Map<String, AttributeValue> item = new HashMap<>();
        item.put("deviceId", stringAttribute(deviceId));
        item.put("companyId", stringAttribute(companyId));
        putIfPresent(item, "companyName", stringValue(company.get("companyName")));
        putIfPresent(item, "name", optionalString(body, "name", 120));
        putIfPresent(item, "plant", optionalString(body, "plant", 120));
        putIfPresent(item, "model", optionalString(body, "model", 80));
        putIfPresent(item, "flowUnitLabel", optionalString(body, "flowUnitLabel", 40));
        putIfPresent(item, "simPhoneNumber", optionalSimPhoneNumber(body));
        putIfPresent(item, "simExpiryDate", optionalLocalDate(body, "simExpiryDate"));
        item.put("batchStartTime", stringAttribute(validatedBatchStartTime(body, "00:00")));
        item.put("batchCount", numberAttribute(validatedBatchCount(body, 1)));
        item.put("storeInDynamo", booleanAttribute(
                optionalBoolean(body, "storeInDynamo", true)));
        item.put("storeInS3", booleanAttribute(
                optionalBoolean(body, "storeInS3", true)));
        item.put("state", stringAttribute("active"));
        item.put("createdAt", numberAttribute(System.currentTimeMillis()));
        dynamo.putItem(PutItemRequest.builder()
                .tableName(devicesTable)
                .item(item)
                .conditionExpression("attribute_not_exists(deviceId)")
                .build());
        return json(201, Map.of("device", toAdminDeviceMap(item)));
    }

    private APIGatewayV2HTTPResponse updateDevice(APIGatewayV2HTTPEvent event, String deviceId) {
        Map<String, Object> body = requestBody(event);
        rejectUnknownFields(body, Set.of(
                "name", "plant", "model", "flowUnitLabel", "simPhoneNumber", "simExpiryDate",
                "state", "storeInDynamo", "storeInS3", "batchStartTime", "batchCount"));
        Map<String, AttributeValue> existingItem = dynamo.getItem(GetItemRequest.builder()
                .tableName(devicesTable)
                .key(Map.of("deviceId", stringAttribute(deviceId)))
                .consistentRead(true)
                .build()).item();
        if (existingItem == null || existingItem.isEmpty()) {
            throw new NotFoundException("Device was not found");
        }
        Map<String, AttributeValue> item = new HashMap<>(existingItem);
        if (body.isEmpty()) {
            throw new BadRequestException("At least one device field must be provided");
        }
        for (String field : Set.of("name", "plant", "model", "flowUnitLabel", "simPhoneNumber")) {
            if (body.containsKey(field)) {
                String value = "simPhoneNumber".equals(field)
                        ? optionalSimPhoneNumber(body)
                        : optionalString(body, field, switch (field) {
                    case "name", "plant" -> 120;
                    case "model" -> 80;
                    default -> 40;
                });
                if (value == null) {
                    item.remove(field);
                } else {
                    item.put(field, stringAttribute(value));
                }
            }
        }
        if (body.containsKey("simExpiryDate")) {
            String value = optionalLocalDate(body, "simExpiryDate");
            if (value == null) {
                item.remove("simExpiryDate");
            } else {
                item.put("simExpiryDate", stringAttribute(value));
            }
        }
        if (body.containsKey("batchStartTime")) {
            item.put("batchStartTime", stringAttribute(validatedBatchStartTime(body, "00:00")));
        }
        if (body.containsKey("batchCount")) {
            item.put("batchCount", numberAttribute(validatedBatchCount(body, 1)));
        }
        if (body.containsKey("state")) {
            String state = requiredString(body, "state", 16);
            if (!Set.of("active", "inactive").contains(state)) {
                throw new BadRequestException("'state' must be active or inactive");
            }
            item.put("state", stringAttribute(state));
        }
        boolean storeInDynamo = body.containsKey("storeInDynamo")
                ? optionalBoolean(body, "storeInDynamo", true)
                : booleanValue(existingItem.get("storeInDynamo"), true);
        boolean storeInS3 = body.containsKey("storeInS3")
                ? optionalBoolean(body, "storeInS3", true)
                : booleanValue(existingItem.get("storeInS3"), true);
        if (storeInS3 && !storeInDynamo) {
            throw new BadRequestException("DynamoDB storage must be enabled while S3 archival is enabled");
        }
        if (body.containsKey("storeInDynamo")) {
            item.put("storeInDynamo", booleanAttribute(storeInDynamo));
        }
        if (body.containsKey("storeInS3")) {
            item.put("storeInS3", booleanAttribute(storeInS3));
        }
        dynamo.putItem(PutItemRequest.builder()
                .tableName(devicesTable)
                .item(item)
                .conditionExpression("attribute_exists(deviceId)")
                .build());
        if (body.containsKey("storeInDynamo") || body.containsKey("storeInS3")) {
            publishStorageSettings(deviceId, storeInDynamo, storeInS3);
        }
        return json(200, Map.of("device", toAdminDeviceMap(item)));
    }

    private void publishStorageSettings(String deviceId, boolean storeInDynamo, boolean storeInS3) {
        if (iotData == null) {
            throw new DeviceSettingsDeliveryException();
        }
        try {
            byte[] payload = JSON.writeValueAsBytes(Map.of(
                    "storeInDynamo", storeInDynamo,
                    "storeInS3", storeInS3));
            iotData.publish(PublishRequest.builder()
                    .topic("esp32/flowmeter/settings/" + deviceId)
                    .qos(1)
                    .retain(true)
                    .payload(SdkBytes.fromByteArray(payload))
                    .build());
        } catch (JsonProcessingException e) {
            throw new DeviceSettingsDeliveryException(e);
        } catch (RuntimeException e) {
            throw new DeviceSettingsDeliveryException(e);
        }
    }

    private APIGatewayV2HTTPResponse requestDeviceParameters(String deviceId) {
        String requestId = newParameterRequestId();
        publishParameterCommand(deviceId, Map.of(
                "requestId", requestId,
                "read_parameters", true));
        return json(202, Map.of("requestId", requestId, "status", "pending"));
    }

    private APIGatewayV2HTTPResponse writeDeviceParameters(
            APIGatewayV2HTTPEvent event, String deviceId) {
        Map<String, Object> body = requestBody(event);
        rejectUnknownFields(body, Set.of("flowUnit", "volumeUnit", "damping", "minFlow", "maxFlow"));
        int flowUnit = requiredInteger(body, "flowUnit", 0, 11);
        int volumeUnit = requiredInteger(body, "volumeUnit", 0, 9);
        int damping = requiredInteger(body, "damping", 0, 100);
        int minFlow = requiredInteger(body, "minFlow", 0, 65535);
        int maxFlow = requiredInteger(body, "maxFlow", 0, 65535);
        if (minFlow > maxFlow) {
            throw new BadRequestException("'minFlow' must be less than or equal to 'maxFlow'");
        }

        String requestId = newParameterRequestId();
        publishParameterCommand(deviceId, Map.of(
                "requestId", requestId,
                "flow_unit", flowUnit,
                "volume_unit", volumeUnit,
                "damping", damping,
                "min_flow_rate", minFlow,
                "max_flow_rate", maxFlow));
        return json(202, Map.of("requestId", requestId, "status", "pending"));
    }

    private APIGatewayV2HTTPResponse deviceParameterCommandStatus(String deviceId, String requestId) {
        Map<String, AttributeValue> item = dynamo.getItem(GetItemRequest.builder()
                .tableName(deviceParameterCommandsTable)
                .key(Map.of(
                        "deviceId", stringAttribute(deviceId),
                        "requestId", stringAttribute(requestId)))
                .consistentRead(true)
                .build()).item();
        if (item == null || item.isEmpty() || item.get("success") == null
                || item.get("success").bool() == null) {
            return json(202, Map.of("requestId", requestId, "status", "pending"));
        }

        Map<String, Object> result = new HashMap<>();
        result.put("requestId", requestId);
        boolean success = item.get("success").bool();
        result.put("status", success ? "succeeded" : "failed");
        for (String field : Set.of(
                "error", "configuration_read", "flow_unit", "volume_unit",
                "damping", "min_flow_rate", "max_flow_rate")) {
            if (item.containsKey(field)) result.put(field, toJavaValue(item.get(field)));
        }
        return json(200, result);
    }

    private void publishParameterCommand(String deviceId, Map<String, Object> command) {
        if (iotData == null) throw new DeviceParameterCommandException();
        try {
            byte[] payload = JSON.writeValueAsBytes(command);
            iotData.publish(PublishRequest.builder()
                    .topic("esp32/flowmeter/settings/" + deviceId)
                    .qos(1)
                    .retain(false)
                    .payload(SdkBytes.fromByteArray(payload))
                    .build());
        } catch (JsonProcessingException | RuntimeException e) {
            throw new DeviceParameterCommandException(e);
        }
    }

    private static String newParameterRequestId() {
        String timestamp = Long.toString(System.currentTimeMillis());
        return "0".repeat(13 - timestamp.length()) + timestamp + "-"
                + UUID.randomUUID().toString().replace("-", "");
    }

    private static final class DeviceParameterCommandException extends RuntimeException {
        private DeviceParameterCommandException() {
            super();
        }

        private DeviceParameterCommandException(Throwable cause) {
            super(cause);
        }
    }

    private static final class DeviceSettingsDeliveryException extends RuntimeException {
        private DeviceSettingsDeliveryException() {
            super();
        }

        private DeviceSettingsDeliveryException(Throwable cause) {
            super(cause);
        }
    }

    private APIGatewayV2HTTPResponse listAdminUsers(
            APIGatewayV2HTTPEvent event, String actorUserId, Map<String, String> claims) {
        String companyId = queryParameter(event, "companyId");
        requireCompanyUserManagement(actorUserId, companyId, claims);
        boolean dealer = !isSuperAdmin(claims);
        List<Map<String, AttributeValue>> items =
                queryCompanyItems(membershipsTable, "CompanyMembersIndex", companyId);
        List<Map<String, Object>> users = new ArrayList<>();
        for (Map<String, AttributeValue> item : items) {
            if (dealer && !"EndUser".equals(stringValue(item.get("role")))) {
                continue;
            }
            Map<String, Object> user = toPublicMembershipMap(item);
            String userId = stringValue(item.get("userId"));
            if (cognito != null && userId != null) {
                UserType cognitoUser = findCognitoUserBySub(userId);
                if (cognitoUser == null) {
                    continue;
                }
                if (cognitoUser.username() == null || cognitoUser.username().isBlank()) {
                    if (dealer) continue;
                    throw new IllegalStateException("Cognito returned a user without a username");
                }
                boolean cognitoSuperAdmin = isCognitoUserInGroup(cognitoUser.username(), "SuperAdmin");
                if (dealer && cognitoSuperAdmin) {
                    continue;
                }
                if (cognitoSuperAdmin) user.put("cognitoRole", "SuperAdmin");
                if (cognitoUser.attributes() != null) {
                    for (AttributeType attribute : cognitoUser.attributes()) {
                        if ("email".equals(attribute.name()) && attribute.value() != null
                                && !attribute.value().isBlank()) {
                            user.put("email", attribute.value());
                        } else if ("preferred_username".equals(attribute.name())
                                && attribute.value() != null && !attribute.value().isBlank()) {
                            user.put("preferredUsername", attribute.value());
                        }
                    }
                }
            }
            users.add(user);
        }
        return json(200, Map.of("users", users));
    }

    private APIGatewayV2HTTPResponse createUser(
            APIGatewayV2HTTPEvent event, String actorUserId, Map<String, String> claims) {
        if (cognito == null) {
            throw new IllegalStateException("Cognito administration is not configured");
        }
        boolean superAdmin = isSuperAdmin(claims);
        Map<String, Object> body = requestBody(event);
        rejectUnknownFields(body, Set.of(
                "companyId", "email", "displayName", "role", "assignedDeviceIds"));
        String companyId = requirePathId(requiredString(body, "companyId", 80), "Company ID");
        requireCompanyUserManagement(actorUserId, companyId, claims);
        String email = requiredString(body, "email", 254).toLowerCase(java.util.Locale.ROOT);
        if (!EMAIL_PATTERN.matcher(email).matches()) {
            throw new BadRequestException("'email' must be a valid email address");
        }
        String displayName = optionalString(body, "displayName", 120);
        String role = superAdmin
                ? validUserRole(requiredString(body, "role", 32))
                : body.containsKey("role")
                        ? validUserRole(requiredString(body, "role", 32))
                        : "EndUser";
        if (!superAdmin && !"EndUser".equals(role)) {
            throw new ForbiddenException();
        }
        if ("Dealer".equals(role) && body.containsKey("assignedDeviceIds")) {
            throw new BadRequestException("Device assignments are only supported for EndUsers");
        }
        Set<String> assignedDeviceIds = assignedIdsFromBody(body, companyId);

        List<AttributeType> attributes = new ArrayList<>();
        attributes.add(AttributeType.builder().name("email").value(email).build());
        if (displayName != null) {
            attributes.add(AttributeType.builder().name("name").value(displayName).build());
            attributes.add(AttributeType.builder()
                    .name("preferred_username")
                    .value(displayName)
                    .build());
        }
        var created = cognito.adminCreateUser(AdminCreateUserRequest.builder()
                .userPoolId(userPoolId)
                .username(email)
                .userAttributes(attributes)
                .desiredDeliveryMediums(DeliveryMediumType.EMAIL)
                .build()).user();
        String userId = created == null ? null : created.attributes().stream()
                .filter(attribute -> "sub".equals(attribute.name()))
                .map(AttributeType::value)
                .findFirst()
                .orElse(null);
        if (userId == null || userId.isBlank()) {
            throw new IllegalStateException("Cognito did not return a user subject");
        }

        try {
            cognito.adminAddUserToGroup(AdminAddUserToGroupRequest.builder()
                    .userPoolId(userPoolId).username(email).groupName(role).build());
            Map<String, AttributeValue> membership = new HashMap<>();
            membership.put("userId", stringAttribute(userId));
            membership.put("companyId", stringAttribute(companyId));
            membership.put("username", stringAttribute(email));
            membership.put("email", stringAttribute(email));
            putIfPresent(membership, "displayName", displayName);
            putIfPresent(membership, "preferredUsername", displayName);
            membership.put("role", stringAttribute(role));
            membership.put("state", stringAttribute("active"));
            if (assignedDeviceIds != null) {
                membership.put("assignedDeviceIds", assignedDeviceAttribute(assignedDeviceIds));
            }
            membership.put("createdAt", numberAttribute(System.currentTimeMillis()));
            dynamo.putItem(PutItemRequest.builder()
                    .tableName(membershipsTable)
                    .item(membership)
                    .conditionExpression("attribute_not_exists(userId) AND attribute_not_exists(companyId)")
                    .build());
            return json(201, Map.of("user", toPublicMembershipMap(membership)));
        } catch (RuntimeException failure) {
            try {
                cognito.adminDisableUser(AdminDisableUserRequest.builder()
                        .userPoolId(userPoolId).username(email).build());
            } catch (RuntimeException compensationFailure) {
                failure.addSuppressed(compensationFailure);
            }
            throw failure;
        }
    }

    private APIGatewayV2HTTPResponse updateUser(
            APIGatewayV2HTTPEvent event, String userId, String actorUserId, Map<String, String> claims) {
        if (cognito == null) {
            throw new IllegalStateException("Cognito administration is not configured");
        }
        boolean superAdmin = isSuperAdmin(claims);
        Map<String, Object> body = requestBody(event);
        rejectUnknownFields(body, superAdmin
                ? Set.of("companyId", "displayName", "role", "state", "assignedDeviceIds", "preferredUsername")
                : Set.of("companyId", "state", "assignedDeviceIds"));
        String companyId = requirePathId(requiredString(body, "companyId", 80), "Company ID");
        requireCompanyUserManagement(actorUserId, companyId, claims);
        Map<String, AttributeValue> existingMembership = dynamo.getItem(GetItemRequest.builder()
                .tableName(membershipsTable)
                .key(Map.of(
                        "userId", stringAttribute(userId),
                        "companyId", stringAttribute(companyId)))
                .consistentRead(true)
                .build()).item();
        if (existingMembership == null || existingMembership.isEmpty()) {
            throw new NotFoundException("User membership was not found");
        }
        Map<String, AttributeValue> membership = new HashMap<>(existingMembership);
        if (body.size() == 1) {
            throw new BadRequestException("At least one user field must be provided");
        }
        String username = stringValue(membership.get("username"));
        if (username == null) {
            username = stringValue(membership.get("email"));
        }
        String oldRole = stringValue(membership.get("role"));
        if (!superAdmin && !"EndUser".equals(oldRole)) {
            throw new ForbiddenException();
        }
        if (oldRole != null && !Set.of("Dealer", "EndUser").contains(oldRole)) {
            throw new BadRequestException("This membership role cannot be changed from the dashboard");
        }
        String currentRole = oldRole == null ? "EndUser" : oldRole;
        String newRole = body.containsKey("role")
                ? validUserRole(requiredString(body, "role", 32))
                : (oldRole == null ? "EndUser" : oldRole);
        boolean dealerToEndUser = "Dealer".equals(currentRole) && "EndUser".equals(newRole);
        String oldState = stringValue(membership.get("state"));
        if (oldState == null) oldState = "active";
        String newState = body.containsKey("state") ? requiredString(body, "state", 16) : oldState;
        if (!Set.of("active", "inactive").contains(newState)) {
            throw new BadRequestException("'state' must be active or inactive");
        }
        String newName = body.containsKey("displayName")
                ? optionalString(body, "displayName", 120)
                : stringValue(membership.get("displayName"));
        if ("Dealer".equals(newRole) && body.containsKey("assignedDeviceIds")) {
            throw new BadRequestException("Device assignments are only supported for EndUsers");
        }
        Set<String> newAssignedIds;
        if ("Dealer".equals(newRole)
                || (dealerToEndUser && !body.containsKey("assignedDeviceIds"))) {
            newAssignedIds = null;
        } else if (body.containsKey("assignedDeviceIds")) {
            newAssignedIds = assignedIdsFromBody(body, companyId);
        } else {
            newAssignedIds = assignedDeviceIds(membership.get("assignedDeviceIds"));
        }
        String preferredUsername = body.containsKey("preferredUsername")
                ? requiredString(body, "preferredUsername", 128)
                : null;

        boolean protectedAccessChangeRequested =
                (body.containsKey("role") && !newRole.equals(currentRole))
                        || (body.containsKey("state") && !newState.equals(oldState));
        if (!superAdmin) {
            String cognitoUsername = username == null
                    ? findCognitoUsernameBySub(userId)
                    : username;
            if (isCognitoUserInGroup(cognitoUsername, "SuperAdmin")) {
                throw new ForbiddenException();
            }
            username = cognitoUsername;
        } else if (protectedAccessChangeRequested) {
            String cognitoUsername = username;
            if (cognitoUsername == null) {
                UserType cognitoUser = findCognitoUserBySub(userId);
                if (cognitoUser != null) {
                    cognitoUsername = cognitoUser.username();
                    if (cognitoUsername == null || cognitoUsername.isBlank()) {
                        throw new IllegalStateException("Cognito returned a user without a username");
                    }
                }
            }
            if (cognitoUsername != null && isCognitoUserInGroup(cognitoUsername, "SuperAdmin")) {
                throw new ForbiddenException();
            }
        }

        if (body.containsKey("role") && !newRole.equals(currentRole)) {
            if (username == null) {
                throw new BadRequestException(
                        "This membership's role cannot be changed until it has a Cognito username");
            }
            cognito.adminAddUserToGroup(AdminAddUserToGroupRequest.builder()
                    .userPoolId(userPoolId).username(username).groupName(newRole).build());
            String roleToRemove = oldRole == null ? "EndUser" : oldRole;
            boolean anotherMembershipHasOldRole = queryAllUserMemberships(userId).stream()
                    .anyMatch(item -> !companyId.equals(stringValue(item.get("companyId")))
                            && roleToRemove.equals(stringValue(item.get("role")))
                            && !"inactive".equals(stringValue(item.get("state"))));
            if (!anotherMembershipHasOldRole) {
                cognito.adminRemoveUserFromGroup(AdminRemoveUserFromGroupRequest.builder()
                        .userPoolId(userPoolId).username(username).groupName(roleToRemove).build());
            }
        }
        if (!oldState.equals(newState)) {
            if ("inactive".equals(newState)) {
                boolean anotherActiveMembership = queryAllUserMemberships(userId).stream()
                        .anyMatch(item -> !companyId.equals(stringValue(item.get("companyId")))
                                && !"inactive".equals(stringValue(item.get("state"))));
                if (!anotherActiveMembership && username != null) {
                    cognito.adminDisableUser(AdminDisableUserRequest.builder()
                            .userPoolId(userPoolId).username(username).build());
                }
            } else if (username != null) {
                cognito.adminEnableUser(AdminEnableUserRequest.builder()
                        .userPoolId(userPoolId).username(username).build());
            }
        }

        if (preferredUsername != null) {
            String cognitoUsername = username == null
                    ? findCognitoUsernameBySub(userId)
                    : username;
            cognito.adminUpdateUserAttributes(AdminUpdateUserAttributesRequest.builder()
                    .userPoolId(userPoolId)
                    .username(cognitoUsername)
                    .userAttributes(AttributeType.builder()
                            .name("preferred_username")
                            .value(preferredUsername)
                            .build())
                    .build());
            membership.put("username", stringAttribute(cognitoUsername));
            membership.put("preferredUsername", stringAttribute(preferredUsername));
        }

        membership.put("role", stringAttribute(newRole));
        membership.put("state", stringAttribute(newState));
        if (newName == null) {
            membership.remove("displayName");
        } else {
            membership.put("displayName", stringAttribute(newName));
        }
        if ("Dealer".equals(newRole) || dealerToEndUser || body.containsKey("assignedDeviceIds")) {
            if (newAssignedIds == null) {
                membership.remove("assignedDeviceIds");
            } else {
                membership.put("assignedDeviceIds", assignedDeviceAttribute(newAssignedIds));
            }
        }
        dynamo.putItem(PutItemRequest.builder()
                .tableName(membershipsTable)
                .item(membership)
                .conditionExpression("attribute_exists(userId) AND attribute_exists(companyId)")
                .build());
        return json(200, Map.of("user", toPublicMembershipMap(membership)));
    }

    private String findCognitoUsernameBySub(String userId) {
        UserType user = findCognitoUserBySub(userId);
        if (user == null || user.username() == null || user.username().isBlank()) {
            throw new BadRequestException(
                    "Cannot update preferred username because no matching Cognito user was found");
        }
        return user.username();
    }

    private UserType findCognitoUserBySub(String userId) {
        return cognito.listUsers(ListUsersRequest.builder()
                        .userPoolId(userPoolId)
                        .filter("sub = \"" + userId + "\"")
                        .limit(1)
                        .build())
                .users()
                .stream()
                .filter(user -> user.attributes() != null && user.attributes().stream()
                        .anyMatch(attribute -> "sub".equals(attribute.name())
                                && userId.equals(attribute.value())))
                .findFirst()
                .orElse(null);
    }

    private boolean isCognitoUserInGroup(String username, String groupName) {
        if (username == null || username.isBlank()) {
            throw new BadRequestException("Cognito username is required for this user operation");
        }
        var response = cognito.adminListGroupsForUser(AdminListGroupsForUserRequest.builder()
                        .userPoolId(userPoolId)
                        .username(username)
                        .build());
        return response.groups() != null && response.groups().stream()
                .anyMatch(group -> groupName.equals(group.groupName()));
    }

    private APIGatewayV2HTTPResponse getPreferences(String companyId) {
        requireCompany(companyId);
        return readPreferences(companyId);
    }

    private APIGatewayV2HTTPResponse getCompanyPreferences(
            String userId, String companyId, Map<String, String> claims) {
        if (isSuperAdmin(claims)) {
            requireCompany(companyId);
        } else {
            List<Map<String, AttributeValue>> memberships = query(
                    membershipsTable, "userId", userId, "companyId", companyId, null, true);
            if (memberships.isEmpty()
                    || "inactive".equals(stringValue(memberships.get(0).get("state")))) {
                throw new ForbiddenException();
            }
        }
        return readPreferences(companyId);
    }

    private APIGatewayV2HTTPResponse readPreferences(String companyId) {
        Map<String, AttributeValue> item = dynamo.getItem(GetItemRequest.builder()
                .tableName(preferencesTable)
                .key(Map.of("companyId", stringAttribute(companyId)))
                .consistentRead(true)
                .build()).item();
        Map<String, Object> preferences = new HashMap<>();
        preferences.put("companyId", companyId);
        preferences.put("timezone", item == null || item.isEmpty()
                ? "Asia/Kolkata" : stringValue(item.getOrDefault("timezone", stringAttribute("Asia/Kolkata"))));
        preferences.put("dateLocale", item == null || item.isEmpty()
                ? "en-IN" : stringValue(item.getOrDefault("dateLocale", stringAttribute("en-IN"))));
        preferences.put("batchStartTime", item == null || item.isEmpty()
                ? "00:00" : stringValue(item.getOrDefault("batchStartTime", stringAttribute("00:00"))));
        preferences.put("batchCount", item == null || item.isEmpty()
                ? 1 : Integer.parseInt(item.getOrDefault("batchCount", numberAttribute(1)).n()));
        return json(200, Map.of("preferences", preferences));
    }

    private APIGatewayV2HTTPResponse savePreferences(APIGatewayV2HTTPEvent event, String companyId) {
        requireCompany(companyId);
        Map<String, Object> body = requestBody(event);
        rejectUnknownFields(body, Set.of("timezone", "dateLocale", "batchStartTime", "batchCount"));
        String timezone = requiredString(body, "timezone", 64);
        try {
            ZoneId.of(timezone);
        } catch (DateTimeException e) {
            throw new BadRequestException("'timezone' must be a valid IANA timezone");
        }
        String dateLocale = requiredString(body, "dateLocale", 16);
        if (!Set.of("en-IN", "en-US").contains(dateLocale)) {
            throw new BadRequestException("'dateLocale' must be en-IN or en-US");
        }
        Map<String, AttributeValue> current = dynamo.getItem(GetItemRequest.builder()
                .tableName(preferencesTable)
                .key(Map.of("companyId", stringAttribute(companyId)))
                .consistentRead(true)
                .build()).item();
        String batchStartTime = body.containsKey("batchStartTime")
                ? requiredString(body, "batchStartTime", 5)
                : current == null || current.isEmpty() ? "00:00"
                        : stringValue(current.getOrDefault("batchStartTime", stringAttribute("00:00")));
        if (!batchStartTime.matches("(?:[01]\\d|2[0-3]):[0-5]\\d")) {
            throw new BadRequestException("'batchStartTime' must be a 24-hour time in HH:mm format");
        }
        int batchCount = body.containsKey("batchCount")
                ? requiredInteger(body, "batchCount", 1, 4)
                : current == null || current.isEmpty() ? 1
                        : Integer.parseInt(current.getOrDefault("batchCount", numberAttribute(1)).n());
        Map<String, AttributeValue> item = Map.of(
                "companyId", stringAttribute(companyId),
                "timezone", stringAttribute(timezone),
                "dateLocale", stringAttribute(dateLocale),
                "batchStartTime", stringAttribute(batchStartTime),
                "batchCount", numberAttribute(batchCount),
                "updatedAt", numberAttribute(System.currentTimeMillis()));
        dynamo.putItem(PutItemRequest.builder().tableName(preferencesTable).item(item).build());
        return json(200, Map.of("preferences", Map.of(
                "companyId", companyId, "timezone", timezone, "dateLocale", dateLocale,
                "batchStartTime", batchStartTime, "batchCount", batchCount)));
    }

    private List<Map<String, AttributeValue>> queryCompanyItems(
            String table, String indexName, String companyId) {
        List<Map<String, AttributeValue>> items = new ArrayList<>();
        Map<String, AttributeValue> lastKey = null;
        do {
            if (items.size() >= MAX_COMPANIES) {
                throw new BadRequestException("Company data exceeds the supported limit");
            }
            QueryRequest.Builder request = QueryRequest.builder()
                    .tableName(table)
                    .indexName(indexName)
                    .keyConditionExpression("#companyId = :companyId")
                    .expressionAttributeNames(Map.of("#companyId", "companyId"))
                    .expressionAttributeValues(Map.of(":companyId", stringAttribute(companyId)))
                    .limit(Math.min(500, MAX_COMPANIES - items.size()));
            if (lastKey != null) request.exclusiveStartKey(lastKey);
            QueryResponse response = dynamo.query(request.build());
            items.addAll(response.items());
            lastKey = response.lastEvaluatedKey();
        } while (lastKey != null && !lastKey.isEmpty());
        return items;
    }

    private List<Map<String, AttributeValue>> queryAllUserMemberships(String userId) {
        List<Map<String, AttributeValue>> items = new ArrayList<>();
        Map<String, AttributeValue> lastKey = null;
        do {
            if (items.size() >= MAX_COMPANIES) {
                throw new BadRequestException("User has more memberships than the supported limit");
            }
            QueryRequest.Builder request = QueryRequest.builder()
                    .tableName(membershipsTable)
                    .keyConditionExpression("#userId = :userId")
                    .expressionAttributeNames(Map.of("#userId", "userId"))
                    .expressionAttributeValues(Map.of(":userId", stringAttribute(userId)))
                    .limit(Math.min(500, MAX_COMPANIES - items.size()));
            if (lastKey != null) request.exclusiveStartKey(lastKey);
            QueryResponse response = dynamo.query(request.build());
            items.addAll(response.items());
            lastKey = response.lastEvaluatedKey();
        } while (lastKey != null && !lastKey.isEmpty());
        return items;
    }

    private Map<String, AttributeValue> requireCompany(String companyId) {
        if (companyId == null || companyId.isBlank()) {
            throw new BadRequestException("'companyId' is required");
        }
        Map<String, AttributeValue> item = dynamo.getItem(GetItemRequest.builder()
                .tableName(companiesTable)
                .key(Map.of("companyId", stringAttribute(companyId)))
                .consistentRead(true)
                .build()).item();
        if (item != null && !item.isEmpty()) {
            return item;
        }
        List<Map<String, AttributeValue>> devices =
                queryCompanyItems(devicesTable, "CompanyIndex", companyId);
        if (devices.isEmpty()) throw new NotFoundException("Company was not found");
        Map<String, AttributeValue> inferredCompany = new HashMap<>();
        inferredCompany.put("companyId", stringAttribute(companyId));
        putIfPresent(inferredCompany, "companyName", stringValue(devices.get(0).get("companyName")));
        inferredCompany.put("state", stringAttribute("active"));
        return inferredCompany;
    }

    private List<Map<String, AttributeValue>> scanAll(String table) {
        List<Map<String, AttributeValue>> items = new ArrayList<>();
        Map<String, AttributeValue> lastKey = null;
        do {
            if (items.size() >= MAX_COMPANIES) {
                throw new BadRequestException("Registry exceeds the supported administrative limit");
            }
            ScanRequest.Builder request = ScanRequest.builder()
                    .tableName(table)
                    .limit(Math.min(500, MAX_COMPANIES - items.size()));
            if (lastKey != null) request.exclusiveStartKey(lastKey);
            ScanResponse response = dynamo.scan(request.build());
            items.addAll(response.items());
            lastKey = response.lastEvaluatedKey();
        } while (lastKey != null && !lastKey.isEmpty());
        return items;
    }

    private Set<String> assignedIdsFromBody(Map<String, Object> body, String companyId) {
        if (!body.containsKey("assignedDeviceIds")) return null;
        Object raw = body.get("assignedDeviceIds");
        if (raw == null) return null;
        if (!(raw instanceof List<?> values)) {
            throw new BadRequestException("'assignedDeviceIds' must be an array");
        }
        Set<String> ids = values.stream().map(value -> {
            if (!(value instanceof String text) || text.isBlank()) {
                throw new BadRequestException("'assignedDeviceIds' must contain non-empty strings");
            }
            return requirePathId(text, "Device ID");
        }).collect(java.util.stream.Collectors.toUnmodifiableSet());
        Set<String> companyDeviceIds = queryCompanyItems(devicesTable, "CompanyIndex", companyId)
                .stream().map(item -> stringValue(item.get("deviceId")))
                .collect(java.util.stream.Collectors.toUnmodifiableSet());
        if (!companyDeviceIds.containsAll(ids)) {
            throw new BadRequestException("Assigned devices must belong to the selected company");
        }
        return ids;
    }

    private static Map<String, Object> requestBody(APIGatewayV2HTTPEvent event) {
        if (event.getBody() == null || event.getBody().isBlank()) {
            throw new BadRequestException("A JSON request body is required");
        }
        String bodyText = event.getBody();
        if (Boolean.TRUE.equals(event.getIsBase64Encoded())) {
            try {
                bodyText = new String(Base64.getDecoder().decode(bodyText), java.nio.charset.StandardCharsets.UTF_8);
            } catch (IllegalArgumentException e) {
                throw new BadRequestException("Request body must be valid base64-encoded JSON");
            }
        }
        try {
            return JSON.readValue(bodyText, new TypeReference<>() { });
        } catch (JsonProcessingException e) {
            throw new BadRequestException("Request body must be valid JSON");
        }
    }

    private static void rejectUnknownFields(Map<String, Object> body, Set<String> allowedFields) {
        if (!allowedFields.containsAll(body.keySet())) {
            throw new BadRequestException("Request contains unsupported fields");
        }
    }

    private static String requiredString(Map<String, Object> body, String field, int maximumLength) {
        Object value = body.get(field);
        if (!(value instanceof String text) || text.isBlank() || text.length() > maximumLength) {
            throw new BadRequestException("'" + field + "' is required and must be at most "
                    + maximumLength + " characters");
        }
        return text.trim();
    }

    private static int requiredInteger(Map<String, Object> body, String field, int minimum, int maximum) {
        Object value = body.get(field);
        if (!(value instanceof Number number)) {
            throw new BadRequestException("'" + field + "' must be an integer from "
                    + minimum + " to " + maximum);
        }
        double numericValue = number.doubleValue();
        if (!Double.isFinite(numericValue) || numericValue != Math.rint(numericValue)
                || numericValue < minimum || numericValue > maximum) {
            throw new BadRequestException("'" + field + "' must be an integer from "
                    + minimum + " to " + maximum);
        }
        return (int) numericValue;
    }

    private static String validatedBatchStartTime(Map<String, Object> body, String fallback) {
        String value = body.containsKey("batchStartTime")
                ? requiredString(body, "batchStartTime", 5) : fallback;
        if (!value.matches("(?:[01]\\d|2[0-3]):[0-5]\\d")) {
            throw new BadRequestException("'batchStartTime' must be a 24-hour time in HH:mm format");
        }
        return value;
    }

    private static int validatedBatchCount(Map<String, Object> body, int fallback) {
        return body.containsKey("batchCount")
                ? requiredInteger(body, "batchCount", 1, 4) : fallback;
    }

    private static String optionalString(Map<String, Object> body, String field, int maximumLength) {
        if (!body.containsKey(field) || body.get(field) == null) return null;
        if (!(body.get(field) instanceof String text) || text.length() > maximumLength) {
            throw new BadRequestException("'" + field + "' must be a string of at most "
                    + maximumLength + " characters");
        }
        String trimmed = text.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static String optionalSimPhoneNumber(Map<String, Object> body) {
        String value = optionalString(body, "simPhoneNumber", 32);
        if (value == null) return null;
        long digits = value.chars().filter(Character::isDigit).count();
        if (!SIM_PHONE_PATTERN.matcher(value).matches() || digits < 6 || digits > 15) {
            throw new BadRequestException("'simPhoneNumber' must be a valid phone number");
        }
        return value;
    }

    private static String optionalLocalDate(Map<String, Object> body, String field) {
        String value = optionalString(body, field, 10);
        if (value == null) return null;
        try {
            LocalDate.parse(value);
        } catch (DateTimeException e) {
            throw new BadRequestException("'" + field + "' must be a valid date in YYYY-MM-DD format");
        }
        return value;
    }

    private static boolean optionalBoolean(Map<String, Object> body, String field, boolean defaultValue) {
        if (!body.containsKey(field)) return defaultValue;
        Object value = body.get(field);
        if (!(value instanceof Boolean result)) {
            throw new BadRequestException("'" + field + "' must be a boolean");
        }
        return result;
    }

    private static String requirePathId(String value, String label) {
        if (value == null || !ID_PATTERN.matcher(value).matches()) {
            throw new BadRequestException(label + " contains unsupported characters or is too long");
        }
        return value;
    }

    private static String queryParameter(APIGatewayV2HTTPEvent event, String name) {
        Map<String, String> query = event.getQueryStringParameters();
        return query == null ? null : query.get(name);
    }

    private static String validUserRole(String role) {
        if (!Set.of("Dealer", "EndUser").contains(role)) {
            throw new BadRequestException("'role' must be Dealer or EndUser");
        }
        return role;
    }

    private static void requireSuperAdmin(Map<String, String> claims) {
        if (!isSuperAdmin(claims)) {
            throw new ForbiddenException();
        }
    }

    private static boolean isSuperAdmin(Map<String, String> claims) {
        return hasCognitoGroup(claims, "SuperAdmin");
    }

    private static boolean isDealer(Map<String, String> claims) {
        return hasCognitoGroup(claims, "Dealer");
    }

    private static boolean hasCognitoGroup(Map<String, String> claims, String expectedGroup) {
        String groupClaim = claims == null ? null : claims.get("cognito:groups");
        if (groupClaim == null || groupClaim.isBlank()) return false;
        String normalized = groupClaim
                .replace('[', ' ')
                .replace(']', ' ')
                .replace('"', ' ')
                .replace('\'', ' ')
                .trim();
        for (String group : normalized.split("[,\\s]+")) {
            if (expectedGroup.equals(group)) return true;
        }
        return false;
    }

    private void requireCompanyUserManagement(
            String actorUserId, String companyId, Map<String, String> claims) {
        if (isSuperAdmin(claims)) {
            requireCompany(companyId);
            return;
        }
        if (!isDealer(claims)) {
            throw new ForbiddenException();
        }
        List<Map<String, AttributeValue>> memberships = query(
                membershipsTable, "userId", actorUserId, "companyId", companyId, null, true);
        if (memberships.isEmpty()
                || "inactive".equals(stringValue(memberships.get(0).get("state")))
                || !"Dealer".equals(stringValue(memberships.get(0).get("role")))) {
            throw new ForbiddenException();
        }
        requireCompany(companyId);
        if (cognito == null) {
            throw new IllegalStateException("Cognito administration is not configured");
        }
    }

    private static Map<String, Object> toPublicCompanyMap(Map<String, AttributeValue> item) {
        Map<String, Object> result = new HashMap<>();
        for (String field : Set.of("companyId", "companyName", "state", "logoKey")) {
            if (item.containsKey(field)) result.put(field, toJavaValue(item.get(field)));
        }
        return result;
    }

    private static Map<String, Object> toPublicMembershipMap(Map<String, AttributeValue> item) {
        Map<String, Object> result = new HashMap<>();
        for (String field : Set.of(
                "userId", "companyId", "email", "displayName", "preferredUsername",
                "role", "state", "assignedDeviceIds")) {
            if (item.containsKey(field)) result.put(field, toJavaValue(item.get(field)));
        }
        if (!result.containsKey("state")) result.put("state", "active");
        return result;
    }

    private static void putIfPresent(
            Map<String, AttributeValue> item, String key, String value) {
        if (value != null) item.put(key, stringAttribute(value));
    }

    private static AttributeValue stringAttribute(String value) {
        return AttributeValue.builder().s(value).build();
    }

    private static AttributeValue numberAttribute(long value) {
        return AttributeValue.builder().n(Long.toString(value)).build();
    }

    private static AttributeValue booleanAttribute(boolean value) {
        return AttributeValue.builder().bool(value).build();
    }

    private static boolean booleanValue(AttributeValue value, boolean defaultValue) {
        return value == null || value.bool() == null ? defaultValue : value.bool();
    }

    private static AttributeValue assignedDeviceAttribute(Set<String> ids) {
        return ids.isEmpty()
                ? AttributeValue.builder().l(List.of()).build()
                : AttributeValue.builder().ss(ids.stream().sorted().toList()).build();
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
        response.put("items", page.items().stream()
                .map(ApiHandler::toReportTelemetryItem)
                .toList());
        response.put("summary", telemetrySummary(page.items()));
        if (page.nextFrom() != null) {
            response.put("nextFrom", page.nextFrom());
        }
        return json(200, response);
    }

    private APIGatewayV2HTTPResponse latestReadings(
            APIGatewayV2HTTPEvent event, String userId, Map<String, String> claims) {
        String companyId = requirePathId(queryParameter(event, "companyId"), "Company ID");
        Set<String> assignedIds = null;
        if (!isSuperAdmin(claims)) {
            List<Map<String, AttributeValue>> memberships = query(
                    membershipsTable, "userId", userId, "companyId", companyId, null, true);
            if (memberships.isEmpty()
                    || "inactive".equals(stringValue(memberships.get(0).get("state")))) {
                throw new ForbiddenException();
            }
            Map<String, AttributeValue> membership = memberships.get(0);
            assignedIds = isDealer(claims)
                    && "Dealer".equals(stringValue(membership.get("role")))
                    ? null
                    : assignedDeviceIds(membership.get("assignedDeviceIds"));
        }

        Set<String> deviceFilter = assignedIds;
        List<Map<String, AttributeValue>> visibleDevices = queryCompanyItems(
                        devicesTable, "CompanyIndex", companyId).stream()
                .filter(device -> !"inactive".equals(stringValue(device.get("state"))))
                .filter(device -> TenantScope.allowsDevice(
                        deviceFilter, stringValue(device.get("deviceId"))))
                .toList();
        if (visibleDevices.size() > MAX_LATEST_READINGS) {
            throw new BadRequestException(
                    "The selected company has more devices than the latest-readings response supports");
        }

        long oldestAcceptedTimestamp = System.currentTimeMillis() - MAX_HISTORY_MILLIS;
        long newestAcceptedTimestamp = System.currentTimeMillis() + 5 * 60 * 1000L;
        List<Map<String, Object>> readings = new ArrayList<>();
        for (Map<String, AttributeValue> device : visibleDevices) {
            String deviceId = stringValue(device.get("deviceId"));
            if (deviceId == null || deviceId.isBlank()) continue;
            TelemetryPage page = queryTelemetry(deviceId, null, null, 1, false);
            if (page.items().isEmpty()) continue;
            Object timestamp = page.items().get(0).get("timestamp");
            if (timestamp instanceof Number eventTime
                    && eventTime.longValue() >= oldestAcceptedTimestamp
                    && eventTime.longValue() <= newestAcceptedTimestamp) {
                readings.add(page.items().get(0));
            }
        }
        return json(200, Map.of("items", readings));
    }

    private APIGatewayV2HTTPResponse batchSummaries(
            APIGatewayV2HTTPEvent event, String userId, Map<String, String> claims) {
        String companyId = requirePathId(queryParameter(event, "companyId"), "Company ID");
        Set<String> assignedIds = null;
        if (!isSuperAdmin(claims)) {
            List<Map<String, AttributeValue>> memberships = query(
                    membershipsTable, "userId", userId, "companyId", companyId, null, true);
            if (memberships.isEmpty()
                    || "inactive".equals(stringValue(memberships.get(0).get("state")))) {
                throw new ForbiddenException();
            }
            Map<String, AttributeValue> membership = memberships.get(0);
            assignedIds = isDealer(claims)
                    && "Dealer".equals(stringValue(membership.get("role")))
                    ? null : assignedDeviceIds(membership.get("assignedDeviceIds"));
        }
        if (batchSummariesTable == null) {
            throw new IllegalStateException("BATCH_SUMMARIES_TABLE is not configured");
        }
        QueryResponse response = dynamo.query(QueryRequest.builder()
                .tableName(batchSummariesTable)
                .keyConditionExpression("companyId = :companyId")
                .expressionAttributeValues(Map.of(":companyId", stringAttribute(companyId)))
                .build());
        Set<String> deviceFilter = assignedIds;
        List<Map<String, Object>> items = response.items().stream()
                .map(ApiHandler::toJsonMap)
                .filter(item -> TenantScope.allowsDevice(
                        deviceFilter, item.get("deviceId") == null ? null : item.get("deviceId").toString()))
                .toList();
        return json(200, Map.of("items", items));
    }

    private static Map<String, Object> toReportTelemetryItem(Map<String, Object> item) {
        Map<String, Object> result = new HashMap<>();
        copyIfPresent(item, result, "timestamp");
        Object currentFlowRate = item.get("currentFlowRate");
        if (currentFlowRate != null) result.put("currentFlowRate", currentFlowRate);
        copyIfPresent(item, result, "totalizer");
        copyIfPresent(item, result, "flowUnit");
        copyIfPresent(item, result, "volumeUnit");
        return result;
    }

    private static Map<String, Object> telemetrySummary(List<Map<String, Object>> items) {
        double flowTotal = 0;
        double peakFlowRate = Double.NEGATIVE_INFINITY;
        double recordedVolume = 0;
        int flowCount = 0;
        boolean volumeComplete = !items.isEmpty();
        Object volumeUnit = null;
        double firstTotalizer = Double.NaN;
        double lastTotalizer = Double.NaN;

        for (Map<String, Object> item : items) {
            Double currentFlowRate = finiteNumber(item.get("currentFlowRate"));
            if (currentFlowRate == null) currentFlowRate = finiteNumber(item.get("avgFlowRate"));
            if (currentFlowRate != null) {
                flowTotal += currentFlowRate;
                flowCount++;
                Double maxFlowRate = finiteNumber(item.get("maxFlowRate"));
                peakFlowRate = Math.max(peakFlowRate,
                        maxFlowRate == null ? currentFlowRate : maxFlowRate);
            }

            Double totalizer = finiteNumber(item.get("totalizer"));
            if (totalizer != null) {
                if (Double.isNaN(firstTotalizer)) firstTotalizer = totalizer;
                lastTotalizer = totalizer;
            }
            if (volumeUnit == null) volumeUnit = item.get("volumeUnit");
        }
        if (Double.isNaN(firstTotalizer) || Double.isNaN(lastTotalizer)
                || lastTotalizer < firstTotalizer) {
            volumeComplete = false;
        } else {
            recordedVolume = lastTotalizer - firstTotalizer;
        }

        Map<String, Object> summary = new HashMap<>();
        summary.put("flowTotal", flowTotal);
        summary.put("flowCount", flowCount);
        if (peakFlowRate != Double.NEGATIVE_INFINITY) {
            summary.put("peakFlowRate", peakFlowRate);
        }
        summary.put("volumeComplete", volumeComplete);
        if (volumeComplete) summary.put("recordedVolume", recordedVolume);
        if (volumeUnit != null) summary.put("volumeUnit", volumeUnit);
        return summary;
    }

    private static void copyIfPresent(
            Map<String, Object> source, Map<String, Object> target, String field) {
        if (source.containsKey(field) && source.get(field) != null) {
            target.put(field, source.get(field));
        }
    }

    private static Double finiteNumber(Object value) {
        if (!(value instanceof Number number)) return null;
        double result = number.doubleValue();
        return Double.isFinite(result) ? result : null;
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

    private List<Map<String, Object>> listUserCompanies(String userId) {
        List<Map<String, AttributeValue>> memberships = queryAllUserMemberships(userId);
        List<Map<String, Object>> result = new ArrayList<>();
        for (Map<String, AttributeValue> membership : memberships) {
            if ("inactive".equals(stringValue(membership.get("state")))) {
                continue;
            }
            String companyId = stringValue(membership.get("companyId"));
            if (companyId == null) {
                continue;
            }
            String companyName = stringValue(membership.get("companyName"));
            Map<String, AttributeValue> company = dynamo.getItem(GetItemRequest.builder()
                    .tableName(companiesTable)
                    .key(Map.of("companyId", stringAttribute(companyId)))
                    .consistentRead(true)
                    .build()).item();
            if (company != null && !company.isEmpty()) {
                if (companyName == null) {
                    companyName = stringValue(company.get("companyName"));
                }
            }
            Map<String, Object> publicCompany = new HashMap<>();
            publicCompany.put("companyId", companyId);
            publicCompany.put("companyName", companyName == null ? companyId : companyName);
            if (company != null) {
                String logoKey = stringValue(company.get("logoKey"));
                if (logoKey != null) publicCompany.put("logoKey", logoKey);
            }
            String role = stringValue(membership.get("role"));
            if (role != null) {
                publicCompany.put("role", role);
            }
            result.add(publicCompany);
        }
        return result;
    }

    private List<Map<String, Object>> listDevices(String userId, Map<String, String> claims) {
        List<Map<String, AttributeValue>> memberships = query(
                membershipsTable, "userId", userId, null, null, null, true);
        List<Map<String, Object>> result = new ArrayList<>();

        for (Map<String, AttributeValue> membership : memberships) {
            if ("inactive".equals(stringValue(membership.get("state")))) {
                continue;
            }
            String companyId = stringValue(membership.get("companyId"));
            if (companyId == null) {
                continue;
            }
            Set<String> assignedIds = isDealer(claims)
                    && "Dealer".equals(stringValue(membership.get("role")))
                    ? null
                    : assignedDeviceIds(membership.get("assignedDeviceIds"));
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
                QueryResponse response = dynamo.query(request.build());
                for (Map<String, AttributeValue> item : response.items()) {
                    String deviceId = stringValue(item.get("deviceId"));
                    if (deviceId != null
                            && !"inactive".equals(stringValue(item.get("state")))
                            && TenantScope.allowsDevice(assignedIds, deviceId)) {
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

    private void requireDeviceAccess(String userId, String deviceId, Map<String, String> claims) {
        Map<String, AttributeValue> device = requireActiveDeviceRecord(deviceId);
        if (isSuperAdmin(claims)) return;
        String companyId = stringValue(device.get("companyId"));
        if (companyId == null) {
            throw new ForbiddenException();
        }

        List<Map<String, AttributeValue>> memberships = query(
                membershipsTable, "userId", userId, "companyId", companyId, null, true);
        if (memberships.isEmpty()) {
            throw new ForbiddenException();
        }
        if ("inactive".equals(stringValue(memberships.get(0).get("state")))) {
            throw new ForbiddenException();
        }
        if (isDealer(claims)
                && "Dealer".equals(stringValue(memberships.get(0).get("role")))) {
            return;
        }
        Set<String> assignedIds = assignedDeviceIds(memberships.get(0).get("assignedDeviceIds"));
        if (!TenantScope.allowsDevice(assignedIds, deviceId)) {
            throw new ForbiddenException();
        }
    }

    private void requireParameterWriteAccess(
            String userId, String deviceId, Map<String, String> claims) {
        Map<String, AttributeValue> device = requireActiveDeviceRecord(deviceId);
        if (isSuperAdmin(claims)) return;
        if (!isDealer(claims)) throw new ForbiddenException();

        String companyId = stringValue(device.get("companyId"));
        if (companyId == null) throw new ForbiddenException();
        List<Map<String, AttributeValue>> memberships = query(
                membershipsTable, "userId", userId, "companyId", companyId, null, true);
        if (memberships.isEmpty()
                || !"active".equals(stringValue(memberships.get(0).get("state")))
                || !"Dealer".equals(stringValue(memberships.get(0).get("role")))) {
            throw new ForbiddenException();
        }
    }

    private Map<String, AttributeValue> requireActiveDeviceRecord(String deviceId) {
        Map<String, AttributeValue> device = dynamo.getItem(GetItemRequest.builder()
                .tableName(devicesTable)
                .key(Map.of("deviceId", stringAttribute(deviceId)))
                .consistentRead(true)
                .build()).item();
        if (device == null || device.isEmpty()
                || "inactive".equals(stringValue(device.get("state")))) {
            throw new ForbiddenException();
        }
        return device;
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
        QueryResponse response = dynamo.query(request.build());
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
        return dynamo.query(request.build()).items();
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

    static Set<String> assignedDeviceIds(AttributeValue value) {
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

    static Map<String, Object> toPublicDeviceMap(Map<String, AttributeValue> item) {
        Set<String> allowedFields = Set.of(
                "deviceId", "companyId", "companyName", "name", "plant", "model", "flowUnitLabel",
                "simExpiryDate", "state", "batchStartTime", "batchCount");
        Map<String, Object> result = new HashMap<>();
        item.forEach((key, value) -> {
            if (allowedFields.contains(key)) {
                result.put(key, toJavaValue(value));
            }
        });
        result.put("storeInDynamo", booleanValue(item.get("storeInDynamo"), true));
        result.put("storeInS3", booleanValue(item.get("storeInS3"), true));
        return result;
    }

    static Map<String, Object> toAdminDeviceMap(Map<String, AttributeValue> item) {
        Map<String, Object> result = toPublicDeviceMap(item);
        String simPhoneNumber = stringValue(item.get("simPhoneNumber"));
        if (simPhoneNumber != null) {
            result.put("simPhoneNumber", simPhoneNumber);
        }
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

    private static String envOrNull(String name) {
        String value = System.getenv(name);
        return value == null || value.isBlank() ? null : value;
    }

    private static final class UnauthorizedException extends RuntimeException { }
    private static final class ForbiddenException extends RuntimeException { }
    private static final class NotFoundException extends RuntimeException {
        private NotFoundException(String message) { super(message); }
    }
    private static final class BadRequestException extends RuntimeException {
        private BadRequestException(String message) { super(message); }
    }
    private record TelemetryPage(List<Map<String, Object>> items, Long nextFrom) { }
}
