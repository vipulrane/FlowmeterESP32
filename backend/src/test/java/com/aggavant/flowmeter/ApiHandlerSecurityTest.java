package com.aggavant.flowmeter;

import com.amazonaws.services.lambda.runtime.events.APIGatewayV2HTTPEvent;
import com.amazonaws.services.lambda.runtime.events.APIGatewayV2HTTPEvent.RequestContext;
import com.amazonaws.services.lambda.runtime.events.APIGatewayV2HTTPEvent.RequestContext.Authorizer;
import com.amazonaws.services.lambda.runtime.events.APIGatewayV2HTTPEvent.RequestContext.Authorizer.JWT;
import com.amazonaws.services.lambda.runtime.events.APIGatewayV2HTTPEvent.RequestContext.Http;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.services.cognitoidentityprovider.CognitoIdentityProviderClient;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminAddUserToGroupRequest;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminAddUserToGroupResponse;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminCreateUserRequest;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminCreateUserResponse;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminListGroupsForUserResponse;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminUpdateUserAttributesRequest;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AdminUpdateUserAttributesResponse;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AttributeType;
import software.amazon.awssdk.services.cognitoidentityprovider.model.GroupType;
import software.amazon.awssdk.services.cognitoidentityprovider.model.ListUsersRequest;
import software.amazon.awssdk.services.cognitoidentityprovider.model.ListUsersResponse;
import software.amazon.awssdk.services.cognitoidentityprovider.model.UserType;
import software.amazon.awssdk.services.dynamodb.DynamoDbClient;
import software.amazon.awssdk.services.dynamodb.model.AttributeValue;
import software.amazon.awssdk.services.dynamodb.model.GetItemRequest;
import software.amazon.awssdk.services.dynamodb.model.GetItemResponse;
import software.amazon.awssdk.services.dynamodb.model.PutItemRequest;
import software.amazon.awssdk.services.dynamodb.model.PutItemResponse;
import software.amazon.awssdk.services.dynamodb.model.QueryRequest;
import software.amazon.awssdk.services.dynamodb.model.QueryResponse;
import software.amazon.awssdk.services.dynamodb.model.UpdateItemRequest;
import software.amazon.awssdk.services.dynamodb.model.UpdateItemResponse;
import software.amazon.awssdk.services.iotdataplane.IotDataPlaneClient;
import software.amazon.awssdk.services.iotdataplane.model.PublishRequest;
import software.amazon.awssdk.services.iotdataplane.model.PublishResponse;
import software.amazon.awssdk.services.iot.IotClient;
import software.amazon.awssdk.services.iot.model.CreateJobRequest;
import software.amazon.awssdk.services.iot.model.CreateJobResponse;
import software.amazon.awssdk.services.iot.model.DescribeJobExecutionResponse;
import software.amazon.awssdk.services.iot.model.DescribeJobResponse;
import software.amazon.awssdk.services.iot.model.DescribeThingResponse;
import software.amazon.awssdk.services.iot.model.Job;
import software.amazon.awssdk.services.iot.model.JobExecution;
import software.amazon.awssdk.services.iot.model.JobExecutionStatus;
import software.amazon.awssdk.services.iot.model.JobExecutionStatusDetails;
import software.amazon.awssdk.services.iot.model.JobExecutionSummary;
import software.amazon.awssdk.services.iot.model.JobExecutionSummaryForJob;
import software.amazon.awssdk.services.iot.model.JobStatus;
import software.amazon.awssdk.services.iot.model.ListJobExecutionsForJobResponse;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.HeadObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectResponse;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Response;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.PutObjectResponse;
import software.amazon.awssdk.services.s3.model.S3Object;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

import java.lang.reflect.Proxy;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ApiHandlerSecurityTest {
    @Test
    void requestWithoutAuthorizerContextIsRejectedBeforeDatabaseAccess() {
        AtomicBoolean databaseCalled = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    databaseCalled.set(true);
                    throw new AssertionError("Database must not be queried before authentication");
                });
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");

        APIGatewayV2HTTPEvent event = APIGatewayV2HTTPEvent.builder()
                .withRawPath("/v1/devices")
                .build();

        assertEquals(401, handler.handleRequest(event, null).getStatusCode());
        assertFalse(databaseCalled.get());
    }

    @Test
    void nonSuperAdminCannotStartFirmwareJobsBeforeDatabaseAccess() {
        AtomicBoolean databaseCalled = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    databaseCalled.set(true);
                    throw new AssertionError("Firmware job authorization must precede database access");
                });
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");

        var response = handler.handleRequest(authorizedRequest(
                "user-1", "/v1/admin/firmware/jobs", "POST",
                Map.of("cognito:groups", "[\"EndUser\"]"), "{}"), null);

        assertEquals(403, response.getStatusCode());
        assertFalse(databaseCalled.get());
    }

    @Test
    void firmwareUploadRejectsUnsafeVersionBeforeRequestingAwsServices() {
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    throw new AssertionError("Invalid firmware metadata must be rejected before AWS access");
                });
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/firmware/uploads", "POST",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"companyId\":\"company-a\",\"version\":\"1.2.3-beta\",\"sizeBytes\":1024,\"sha256\":\""
                        + "a".repeat(64) + "\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(400, response.getStatusCode());
        assertTrue(response.getBody().contains("three numeric components"));
    }

    @Test
    void firmwareUploadsUseCompanyScopedVersionKeys() throws Exception {
        String checksum = "a".repeat(64);
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        String companyId = request.key().get("companyId").s();
                        return GetItemResponse.builder().item(Map.of(
                                "companyId", AttributeValue.builder().s(companyId).build())).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        S3Presigner presigner = S3Presigner.builder()
                .region(Region.AP_SOUTH_1)
                .credentialsProvider(StaticCredentialsProvider.create(
                        AwsBasicCredentials.create("test-access-key", "test-secret-key")))
                .build();
        try {
            ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                    "summaries", "alarms", "companies", "preferences", "pool",
                    null, null, "dashboard-bucket", "device-parameter-commands",
                    null, presigner, "firmware-bucket");
            APIGatewayV2HTTPEvent firstUpload = authorizedRequest(
                    "admin-1", "/v1/admin/firmware/uploads", "POST",
                    Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                    "{\"companyId\":\"company-a\",\"version\":\"1.1.1\",\"sizeBytes\":1024,\"sha256\":\""
                            + checksum + "\"}");
            APIGatewayV2HTTPEvent replacementUpload = authorizedRequest(
                    "admin-1", "/v1/admin/firmware/uploads", "POST",
                    Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                    "{\"companyId\":\"company-a\",\"version\":\"1.1.1\",\"sizeBytes\":2048,\"sha256\":\""
                            + "b".repeat(64) + "\"}");
            APIGatewayV2HTTPEvent otherCompanyUpload = authorizedRequest(
                    "admin-1", "/v1/admin/firmware/uploads", "POST",
                    Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                    "{\"companyId\":\"company-b\",\"version\":\"1.1.1\",\"sizeBytes\":1024,\"sha256\":\""
                            + checksum + "\"}");

            JsonNode firstResponse = new ObjectMapper().readTree(
                    handler.handleRequest(firstUpload, null).getBody());
            JsonNode replacementResponse = new ObjectMapper().readTree(
                    handler.handleRequest(replacementUpload, null).getBody());
            JsonNode otherCompanyResponse = new ObjectMapper().readTree(
                    handler.handleRequest(otherCompanyUpload, null).getBody());

            assertEquals("firmware/company-a/1.1.1.bin", firstResponse.path("firmwareKey").asText());
            assertEquals(firstResponse.path("firmwareKey").asText(),
                    replacementResponse.path("firmwareKey").asText());
            assertEquals("firmware/company-b/1.1.1.bin", otherCompanyResponse.path("firmwareKey").asText());
            assertEquals("company-a", firstResponse.path("requiredHeaders")
                    .path("x-amz-meta-company-id").asText());
        } finally {
            presigner.close();
        }
    }

    @Test
    void nonSuperAdminCannotListSavedFirmwareBeforeS3Access() {
        AtomicBoolean s3Called = new AtomicBoolean();
        S3Client s3 = (S3Client) Proxy.newProxyInstance(
                S3Client.class.getClassLoader(),
                new Class<?>[] { S3Client.class },
                (proxy, method, arguments) -> {
                    s3Called.set(true);
                    throw new AssertionError("Firmware listing must be SuperAdmin-only");
                });
        ApiHandler handler = new ApiHandler(null, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool",
                null, s3, "dashboard-bucket", "device-parameter-commands",
                null, null, "firmware-bucket");

        var response = handler.handleRequest(
                authorizedGet("user-1", "/v1/admin/firmware"), null);

        assertEquals(403, response.getStatusCode());
        assertFalse(s3Called.get());
    }

    @Test
    void superAdminCanListOnlyValidSavedFirmwareObjects() throws Exception {
        String checksum = "a".repeat(64);
        AtomicReference<ListObjectsV2Request> listRequest = new AtomicReference<>();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "companyId", AttributeValue.builder().s("company-a").build())).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        S3Client s3 = (S3Client) Proxy.newProxyInstance(
                S3Client.class.getClassLoader(),
                new Class<?>[] { S3Client.class },
                (proxy, method, arguments) -> {
                    if ("listObjectsV2".equals(method.getName())) {
                        listRequest.set((ListObjectsV2Request) arguments[0]);
                        return ListObjectsV2Response.builder()
                                .contents(
                                        S3Object.builder()
                                        .key("firmware/company-a/1.2.3.bin")
                                                .size(1024L)
                                                .lastModified(Instant.parse("2026-12-20T10:00:00Z"))
                                                .build(),
                                        S3Object.builder()
                                        .key("firmware/company-a/../not-a-firmware.bin")
                                                .size(512L)
                                                .build(),
                                        S3Object.builder()
                                        .key("firmware/company-b/2.0.0.bin")
                                        .size(2_000_000L)
                                        .build(),
                                        S3Object.builder()
                                        .key("firmware/2.0.0.bin")
                                                .size(2_000_000L)
                                                .build())
                                .isTruncated(false)
                                .build();
                    }
                    if ("headObject".equals(method.getName())) {
                        HeadObjectRequest request = (HeadObjectRequest) arguments[0];
                        return HeadObjectResponse.builder()
                                .contentLength(request.key().contains("2.0.0")
                                        ? 2_000_000L : 1024L)
                                .metadata(Map.of(
                                        "company-id", "company-a",
                                        "firmware-version", request.key().contains("2.0.0") ? "2.0.0" : "1.2.3",
                                        "sha256", request.key().contains("2.0.0")
                                                ? "b".repeat(64) : checksum))
                                .build();
                    }
                    throw new UnsupportedOperationException("Unexpected S3 operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool",
                null, s3, "dashboard-bucket", "device-parameter-commands",
                null, null, "firmware-bucket");

        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/firmware", "GET",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"), null);
        event.setQueryStringParameters(Map.of("companyId", "company-a"));
        var response = handler.handleRequest(event, null);
        JsonNode firmwareResponse = new ObjectMapper().readTree(response.getBody());

        assertEquals(200, response.getStatusCode());
        assertEquals("firmware-bucket", listRequest.get().bucket());
        assertEquals("firmware/company-a/", listRequest.get().prefix());
        assertEquals(1, firmwareResponse.path("firmware").size());
        assertEquals("company-a", firmwareResponse.path("firmware").get(0).path("companyId").asText());
        assertEquals("1.2.3", firmwareResponse.path("firmware").get(0).path("version").asText());
        assertEquals(checksum, firmwareResponse.path("firmware").get(0).path("sha256").asText());
        assertEquals(1024, firmwareResponse.path("firmware").get(0).path("sizeBytes").asInt());
    }

    @Test
    void superAdminCanScheduleVerifiedFirmwareForRegisteredThing() throws Exception {
        String checksum = "a".repeat(64);
        String firmwareKey = "firmware/company-a/1.2.3.bin";
        Map<String, AttributeValue> device = Map.of(
                "deviceId", AttributeValue.builder().s("meter-1").build(),
                "companyId", AttributeValue.builder().s("company-a").build(),
                "state", AttributeValue.builder().s("active").build());
        Map<String, AttributeValue> company = Map.of(
                "companyId", AttributeValue.builder().s("company-a").build());
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        return GetItemResponse.builder().item(
                                request.key().containsKey("companyId") ? company : device).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        S3Client s3 = (S3Client) Proxy.newProxyInstance(
                S3Client.class.getClassLoader(),
                new Class<?>[] { S3Client.class },
                (proxy, method, arguments) -> {
                    if ("headObject".equals(method.getName())) {
                        return HeadObjectResponse.builder()
                                .contentLength(1024L)
                                .versionId("v1")
                                .metadata(Map.of(
                                        "company-id", "company-a",
                                        "firmware-version", "1.2.3",
                                        "sha256", checksum))
                                .build();
                    }
                    throw new UnsupportedOperationException("Unexpected S3 operation: " + method.getName());
                });
        AtomicReference<CreateJobRequest> createdJob = new AtomicReference<>();
        IotClient iot = (IotClient) Proxy.newProxyInstance(
                IotClient.class.getClassLoader(),
                new Class<?>[] { IotClient.class },
                (proxy, method, arguments) -> {
                    if ("describeThing".equals(method.getName())) {
                        return DescribeThingResponse.builder()
                                .thingArn("arn:aws:iot:ap-south-1:123456789012:thing/meter-1")
                                .build();
                    }
                    if ("createJob".equals(method.getName())) {
                        createdJob.set((CreateJobRequest) arguments[0]);
                        return CreateJobResponse.builder().jobId(createdJob.get().jobId()).build();
                    }
                    throw new UnsupportedOperationException("Unexpected IoT operation: " + method.getName());
                });
        S3Presigner presigner = S3Presigner.builder()
                .region(Region.AP_SOUTH_1)
                .credentialsProvider(StaticCredentialsProvider.create(
                        AwsBasicCredentials.create("test-access-key", "test-secret-key")))
                .build();
        try {
            ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                    "summaries", "alarms", "companies", "preferences", "pool",
                    null, s3, "dashboard-bucket", "device-parameter-commands",
                    iot, presigner, "firmware-bucket");
            APIGatewayV2HTTPEvent event = authorizedRequest(
                    "admin-1", "/v1/admin/firmware/jobs", "POST",
                    Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                    "{\"companyId\":\"company-a\",\"version\":\"1.2.3\",\"firmwareKey\":\"" + firmwareKey
                            + "\",\"sha256\":\"" + checksum + "\",\"deviceIds\":[\"meter-1\"]}");

            var response = handler.handleRequest(event, null);
            JsonNode jobDocument = new ObjectMapper().readTree(createdJob.get().document());

            assertEquals(202, response.getStatusCode());
            assertEquals(List.of("arn:aws:iot:ap-south-1:123456789012:thing/meter-1"),
                    createdJob.get().targets());
            assertEquals("1.2.3", jobDocument.path("firmwareVersion").asText());
            assertEquals(checksum, jobDocument.path("sha256").asText());
            assertTrue(jobDocument.path("firmwareUrl").asText().startsWith("https://"));
            assertTrue(jobDocument.path("firmwareUrl").asText().contains("versionId=v1"));
            assertEquals(1024, jobDocument.path("sizeBytes").asInt());
        } finally {
            presigner.close();
        }
    }

    @Test
    void firmwareJobRejectsDevicesFromAnotherCompanyBeforeAccessingFirmware() throws Exception {
        AtomicBoolean s3Called = new AtomicBoolean();
        AtomicBoolean iotCalled = new AtomicBoolean();
        Map<String, AttributeValue> company = Map.of(
                "companyId", AttributeValue.builder().s("company-a").build());
        Map<String, AttributeValue> device = Map.of(
                "deviceId", AttributeValue.builder().s("meter-1").build(),
                "companyId", AttributeValue.builder().s("company-b").build(),
                "state", AttributeValue.builder().s("active").build());
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        return GetItemResponse.builder().item(
                                request.key().containsKey("companyId") ? company : device).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        S3Client s3 = (S3Client) Proxy.newProxyInstance(
                S3Client.class.getClassLoader(),
                new Class<?>[] { S3Client.class },
                (proxy, method, arguments) -> {
                    s3Called.set(true);
                    throw new AssertionError("Cross-company devices must be rejected before S3 access");
                });
        IotClient iot = (IotClient) Proxy.newProxyInstance(
                IotClient.class.getClassLoader(),
                new Class<?>[] { IotClient.class },
                (proxy, method, arguments) -> {
                    iotCalled.set(true);
                    throw new AssertionError("Cross-company devices must be rejected before IoT access");
                });
        S3Presigner presigner = S3Presigner.builder()
                .region(Region.AP_SOUTH_1)
                .credentialsProvider(StaticCredentialsProvider.create(
                        AwsBasicCredentials.create("test-access-key", "test-secret-key")))
                .build();
        try {
            ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                    "summaries", "alarms", "companies", "preferences", "pool",
                    null, s3, "dashboard-bucket", "device-parameter-commands",
                    iot, presigner, "firmware-bucket");
            APIGatewayV2HTTPEvent event = authorizedRequest(
                    "admin-1", "/v1/admin/firmware/jobs", "POST",
                    Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                    "{\"companyId\":\"company-a\",\"version\":\"1.2.3\","
                            + "\"firmwareKey\":\"firmware/company-a/1.2.3.bin\","
                            + "\"sha256\":\"" + "a".repeat(64)
                            + "\",\"deviceIds\":[\"meter-1\"]}");

            var response = handler.handleRequest(event, null);

            assertEquals(400, response.getStatusCode());
            assertTrue(response.getBody().contains("does not belong to the selected company"));
            assertFalse(s3Called.get());
            assertFalse(iotCalled.get());
        } finally {
            presigner.close();
        }
    }

    @Test
    void firmwareJobStatusIncludesPerDeviceProgressDetails() throws Exception {
        Map<String, String> progress = Map.of(
                "phase", "downloading",
                "downloadPercent", "42",
                "installPercent", "41",
                "firmwareVersion", "1.2.3");
        IotClient iot = (IotClient) Proxy.newProxyInstance(
                IotClient.class.getClassLoader(),
                new Class<?>[] { IotClient.class },
                (proxy, method, arguments) -> {
                    if ("describeJob".equals(method.getName())) {
                        return DescribeJobResponse.builder()
                                .job(Job.builder().jobId("fw-test").status(JobStatus.IN_PROGRESS).build())
                                .build();
                    }
                    if ("listJobExecutionsForJob".equals(method.getName())) {
                        return ListJobExecutionsForJobResponse.builder()
                                .executionSummaries(List.of(JobExecutionSummaryForJob.builder()
                                        .thingArn("arn:aws:iot:ap-south-1:123456789012:thing/meter-1")
                                        .jobExecutionSummary(JobExecutionSummary.builder()
                                                .status(JobExecutionStatus.IN_PROGRESS)
                                                .build())
                                        .build()))
                                .build();
                    }
                    if ("describeJobExecution".equals(method.getName())) {
                        return DescribeJobExecutionResponse.builder()
                                .execution(JobExecution.builder()
                                        .jobId("fw-test")
                                        .thingArn("arn:aws:iot:ap-south-1:123456789012:thing/meter-1")
                                        .status(JobExecutionStatus.IN_PROGRESS)
                                        .statusDetails(JobExecutionStatusDetails.builder()
                                                .detailsMap(progress)
                                                .build())
                                        .build())
                                .build();
                    }
                    throw new UnsupportedOperationException("Unexpected IoT operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(
                null, null, "devices", "memberships", "summaries", "alarms",
                "companies", "preferences", "pool", null, null, null,
                "device-parameter-commands", iot, null, "firmware-bucket");

        var response = handler.handleRequest(authorizedRequest(
                "admin-1", "/v1/admin/firmware/jobs/fw-test", "GET",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"), null), null);
        JsonNode body = new ObjectMapper().readTree(response.getBody());

        assertEquals(200, response.getStatusCode());
        assertEquals("meter-1", body.path("executions").get(0).path("deviceId").asText());
        assertEquals("42", body.path("executions").get(0)
                .path("statusDetails").path("downloadPercent").asText());
        assertEquals("41", body.path("executions").get(0)
                .path("statusDetails").path("installPercent").asText());
    }

    @Test
    void deviceInAnotherCompanyIsForbiddenBeforeTelemetryQuery() {
        AtomicBoolean telemetryQueried = new AtomicBoolean();
        DynamoDbClient dynamo = accessTestDynamo(null, telemetryQueried);
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");

        var response = handler.handleRequest(authorizedGet("user-1", "/v1/devices/meter-1/latest"), null);

        assertEquals(403, response.getStatusCode());
        assertFalse(telemetryQueried.get());
    }

    @Test
    void deviceOutsideAssignedListIsForbiddenBeforeTelemetryQuery() {
        Map<String, AttributeValue> membership = Map.of(
                "companyId", AttributeValue.builder().s("company-1").build(),
                "assignedDeviceIds", AttributeValue.builder().ss("meter-2").build());
        AtomicBoolean telemetryQueried = new AtomicBoolean();
        DynamoDbClient dynamo = accessTestDynamo(membership, telemetryQueried);
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");

        var response = handler.handleRequest(authorizedGet("user-1", "/v1/devices/meter-1/latest"), null);

        assertEquals(403, response.getStatusCode());
        assertFalse(telemetryQueried.get());
    }

    @Test
    void inactiveDeviceIsForbiddenBeforeTelemetryQuery() {
        AtomicBoolean telemetryQueried = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "deviceId", AttributeValue.builder().s("meter-1").build(),
                                "companyId", AttributeValue.builder().s("company-1").build(),
                                "state", AttributeValue.builder().s("inactive").build())).build();
                    }
                    if ("query".equals(method.getName())) {
                        telemetryQueried.set(true);
                        return QueryResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");

        var response = handler.handleRequest(
                authorizedGet("user-1", "/v1/devices/meter-1/latest"), null);

        assertEquals(403, response.getStatusCode());
        assertFalse(telemetryQueried.get());
    }

    @Test
    void inactiveMembershipIsForbiddenBeforeTelemetryQuery() {
        Map<String, AttributeValue> membership = Map.of(
                "companyId", AttributeValue.builder().s("company-1").build(),
                "state", AttributeValue.builder().s("inactive").build());
        AtomicBoolean telemetryQueried = new AtomicBoolean();
        DynamoDbClient dynamo = accessTestDynamo(membership, telemetryQueried);
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");

        var response = handler.handleRequest(
                authorizedGet("user-1", "/v1/devices/meter-1/latest"), null);

        assertEquals(403, response.getStatusCode());
        assertFalse(telemetryQueried.get());
    }

    @Test
    void telemetryHistoryReturnsReportFieldsAndAggregatedMetricsOnly() throws Exception {
        long now = System.currentTimeMillis();
        long timestamp = now - 1_000;
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "deviceId", AttributeValue.builder().s("meter-1").build(),
                                "companyId", AttributeValue.builder().s("company-1").build())).build();
                    }
                    if ("query".equals(method.getName())) {
                        return QueryResponse.builder().items(List.of(
                                Map.of(
                                        "timestamp", AttributeValue.builder().n(Long.toString(timestamp - 1)).build(),
                                        "currentFlowRate", AttributeValue.builder().n("1.25").build(),
                                        "totalizer", AttributeValue.builder().n("420.25").build(),
                                        "flowUnit", AttributeValue.builder().n("2").build(),
                                        "volumeUnit", AttributeValue.builder().n("7").build()),
                                Map.of(
                                        "timestamp", AttributeValue.builder().n(Long.toString(timestamp)).build(),
                                        "currentFlowRate", AttributeValue.builder().n("1.25").build(),
                                        "totalizer", AttributeValue.builder().n("420.5").build(),
                                        "flowUnit", AttributeValue.builder().n("2").build(),
                                        "volumeUnit", AttributeValue.builder().n("7").build()))).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/devices/meter-1/telemetry", "GET",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"), null);
        event.setQueryStringParameters(Map.of(
                "from", Long.toString(timestamp - 1),
                "to", Long.toString(now)));

        var response = handler.handleRequest(event, null);
        JsonNode body = new ObjectMapper().readTree(response.getBody());
        JsonNode item = body.path("items").get(1);

        assertEquals(200, response.getStatusCode());
        assertEquals(5, item.size());
        assertEquals(timestamp, item.path("timestamp").asLong());
        assertEquals(1.25, item.path("currentFlowRate").asDouble());
        assertEquals(420.5, item.path("totalizer").asDouble());
        assertFalse(item.has("avgFlowRate"));
        assertFalse(item.has("totalizerDelta"));
        assertFalse(item.has("dataQuality"));
        assertFalse(item.has("networkType"));
        assertEquals(2.5, body.path("summary").path("flowTotal").asDouble());
        assertEquals(2, body.path("summary").path("flowCount").asInt());
        assertEquals(1.25, body.path("summary").path("peakFlowRate").asDouble());
        assertEquals(0.25, body.path("summary").path("recordedVolume").asDouble());
    }

    @Test
    void publicDeviceResponseExcludesInternalAndSecretFields() {
        Map<String, AttributeValue> item = Map.of(
                "deviceId", AttributeValue.builder().s("meter-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "name", AttributeValue.builder().s("Line 1").build(),
                "simPhoneNumber", AttributeValue.builder().s("+91 9876543210").build(),
                "simExpiryDate", AttributeValue.builder().s("2026-12-28").build(),
                "batchStartTime", AttributeValue.builder().s("06:30").build(),
                "batchCount", AttributeValue.builder().n("3").build(),
                "certificatePem", AttributeValue.builder().s("private-certificate").build(),
                "wifiPassword", AttributeValue.builder().s("private-password").build(),
                "internalRecord", AttributeValue.builder().s("internal").build());

        Map<String, Object> response = ApiHandler.toPublicDeviceMap(item);

        assertEquals(Map.of(
                "deviceId", "meter-1",
                "companyId", "company-1",
                "name", "Line 1",
                "simExpiryDate", "2026-12-28",
                "batchStartTime", "06:30",
                "batchCount", 3L,
                "storeInDynamo", true,
                "storeInS3", true), response);
    }

    @Test
    void adminDeviceResponseIncludesSimPhoneNumber() {
        Map<String, AttributeValue> item = Map.of(
                "deviceId", AttributeValue.builder().s("meter-1").build(),
                "simPhoneNumber", AttributeValue.builder().s("+91 9876543210").build(),
                "simExpiryDate", AttributeValue.builder().s("2026-12-28").build());

        Map<String, Object> response = ApiHandler.toAdminDeviceMap(item);

        assertEquals("+91 9876543210", response.get("simPhoneNumber"));
        assertEquals("2026-12-28", response.get("simExpiryDate"));
    }

    @Test
    void assignedDeviceRestrictionAcceptsStringSetsAndLists() {
        AttributeValue setRestriction = AttributeValue.builder().ss("meter-1", "meter-2").build();
        AttributeValue listRestriction = AttributeValue.builder().l(
                AttributeValue.builder().s("meter-1").build(),
                AttributeValue.builder().s(" ").build(),
                AttributeValue.builder().s("meter-2").build()).build();

        assertEquals(Set.of("meter-1", "meter-2"), ApiHandler.assignedDeviceIds(setRestriction));
        assertEquals(Set.of("meter-1", "meter-2"), ApiHandler.assignedDeviceIds(listRestriction));
    }

    @Test
    void malformedAssignedDeviceRestrictionFailsClosed() {
        AttributeValue malformedRestriction = AttributeValue.builder().s("meter-1").build();

        Set<String> assignedIds = ApiHandler.assignedDeviceIds(malformedRestriction);

        assertTrue(assignedIds.isEmpty());
        assertFalse(TenantScope.allowsDevice(assignedIds, "meter-1"));
    }

    @Test
    void nonSuperAdminCannotAccessAdministrativeRoutesBeforeDatabaseAccess() {
        AtomicBoolean databaseCalled = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    databaseCalled.set(true);
                    throw new AssertionError("Administrative access must be checked before database access");
                });
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");

        var response = handler.handleRequest(
                authorizedGet("user-1", "/v1/admin/companies"), null);

        assertEquals(403, response.getStatusCode());
        assertFalse(databaseCalled.get());
    }

    @Test
    void dealersAndEndUsersCannotChangeDeviceStorageSettings() {
        for (String group : List.of("Dealer", "EndUser")) {
            AtomicBoolean databaseCalled = new AtomicBoolean();
            DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                    DynamoDbClient.class.getClassLoader(),
                    new Class<?>[] { DynamoDbClient.class },
                    (proxy, method, arguments) -> {
                        databaseCalled.set(true);
                        throw new AssertionError("Storage settings must be authorized before database access");
                    });
            ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");
            APIGatewayV2HTTPEvent event = authorizedRequest(
                    group.toLowerCase(), "/v1/admin/devices/meter-1", "PATCH",
                    Map.of("cognito:groups", "[\"" + group + "\"]"),
                    "{\"storeInS3\":false}");

            var response = handler.handleRequest(event, null);

            assertEquals(403, response.getStatusCode(), group + " must not change storage settings");
            assertFalse(databaseCalled.get(), group + " must be denied before database access");
        }
    }

    @Test
    void superAdminCanCreateCompanyWithOnlyValidatedPublicFields() {
        AtomicReference<PutItemRequest> written = new AtomicReference<>();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("putItem".equals(method.getName())) {
                        written.set((PutItemRequest) arguments[0]);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/companies", "POST",
                Map.of("cognito:groups", "[SuperAdmin]"),
                "{\"companyId\":\"company-1\",\"companyName\":\"Company One\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(201, response.getStatusCode());
        assertEquals("company-1", written.get().item().get("companyId").s());
        assertEquals("active", written.get().item().get("state").s());
        assertEquals("attribute_not_exists(companyId)", written.get().conditionExpression());
    }

    @Test
    void superAdminCanUploadCompanyLogoAndSaveItsKey() {
        AtomicReference<PutObjectRequest> uploaded = new AtomicReference<>();
        AtomicReference<UpdateItemRequest> updated = new AtomicReference<>();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "companyId", AttributeValue.builder().s("company-1").build())).build();
                    }
                    if ("updateItem".equals(method.getName())) {
                        updated.set((UpdateItemRequest) arguments[0]);
                        return UpdateItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        S3Client s3 = (S3Client) Proxy.newProxyInstance(
                S3Client.class.getClassLoader(),
                new Class<?>[] { S3Client.class },
                (proxy, method, arguments) -> {
                    if ("putObject".equals(method.getName())) {
                        uploaded.set((PutObjectRequest) arguments[0]);
                        return PutObjectResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected S3 operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool", null, s3, "dashboard-bucket");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/companies/company-1/logo", "PUT",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"contentType\":\"image/png\",\"imageBase64\":\"iVBORw0KGgo=\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(200, response.getStatusCode());
        assertEquals("company-logos/company-1/logo", uploaded.get().key());
        assertEquals("image/png", uploaded.get().contentType());
        assertEquals("company-logos/company-1/logo",
                updated.get().expressionAttributeValues().get(":logoKey").s());
        assertTrue(response.getBody().contains("\"logoKey\":\"company-logos/company-1/logo\""));
    }

    @Test
    void superAdminCanUploadLogoForCompanyInferredFromLegacyDevices() {
        AtomicReference<PutItemRequest> created = new AtomicReference<>();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of()).build();
                    }
                    if ("query".equals(method.getName())) {
                        return QueryResponse.builder().items(List.of(Map.of(
                                "companyId", AttributeValue.builder().s("legacy-company").build(),
                                "companyName", AttributeValue.builder().s("Legacy Company").build(),
                                "deviceId", AttributeValue.builder().s("meter-1").build()))).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        created.set((PutItemRequest) arguments[0]);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        S3Client s3 = (S3Client) Proxy.newProxyInstance(
                S3Client.class.getClassLoader(),
                new Class<?>[] { S3Client.class },
                (proxy, method, arguments) -> {
                    if ("putObject".equals(method.getName())) return PutObjectResponse.builder().build();
                    throw new UnsupportedOperationException("Unexpected S3 operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool", null, s3, "dashboard-bucket");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/companies/legacy-company/logo", "PUT",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"contentType\":\"image/png\",\"imageBase64\":\"iVBORw0KGgo=\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(200, response.getStatusCode());
        assertEquals("Legacy Company", created.get().item().get("companyName").s());
        assertEquals("company-logos/legacy-company/logo", created.get().item().get("logoKey").s());
        assertEquals("attribute_not_exists(companyId)", created.get().conditionExpression());
    }

    @Test
    void companyLogoUploadRejectsNonImageContentBeforeStorage() {
        AtomicBoolean objectUploaded = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "companyId", AttributeValue.builder().s("company-1").build())).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        S3Client s3 = (S3Client) Proxy.newProxyInstance(
                S3Client.class.getClassLoader(),
                new Class<?>[] { S3Client.class },
                (proxy, method, arguments) -> {
                    if ("putObject".equals(method.getName())) objectUploaded.set(true);
                    throw new AssertionError("Invalid image data must not be uploaded");
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool", null, s3, "dashboard-bucket");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/companies/company-1/logo", "PUT",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"contentType\":\"image/png\",\"imageBase64\":\"dGVzdA==\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(400, response.getStatusCode());
        assertFalse(objectUploaded.get());
    }

    @Test
    void companyLogoUploadRequiresSuperAdminBeforeDatabaseAccess() {
        AtomicBoolean databaseCalled = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    databaseCalled.set(true);
                    throw new AssertionError("Non-admin logo uploads must be denied before database access");
                });
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "user-1", "/v1/admin/companies/company-1/logo", "PUT",
                Map.of("cognito:groups", "[\"EndUser\"]"),
                "{\"contentType\":\"image/png\",\"imageBase64\":\"iVBORw0KGgo=\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(403, response.getStatusCode());
        assertFalse(databaseCalled.get());
    }

    @Test
    void superAdminCanCreateDeviceOnlyForAnExistingCompany() {
        AtomicReference<PutItemRequest> written = new AtomicReference<>();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "companyId", AttributeValue.builder().s("company-1").build(),
                                "companyName", AttributeValue.builder().s("Company One").build())).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        written.set((PutItemRequest) arguments[0]);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/devices", "POST",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"deviceId\":\"meter-1\",\"companyId\":\"company-1\",\"name\":\"Line 1\","
                        + "\"batchStartTime\":\"06:30\",\"batchCount\":3}");

        var response = handler.handleRequest(event, null);

        assertEquals(201, response.getStatusCode());
        assertEquals("devices", written.get().tableName());
        assertEquals("company-1", written.get().item().get("companyId").s());
        assertEquals("active", written.get().item().get("state").s());
        assertEquals("06:30", written.get().item().get("batchStartTime").s());
        assertEquals("3", written.get().item().get("batchCount").n());
        assertTrue(written.get().item().get("storeInDynamo").bool());
        assertTrue(written.get().item().get("storeInS3").bool());
        assertEquals("attribute_not_exists(deviceId)", written.get().conditionExpression());
    }

    @Test
    void superAdminCanUpdatePerDeviceBatchPreferences() {
        AtomicReference<PutItemRequest> written = new AtomicReference<>();
        Map<String, AttributeValue> existing = Map.of(
                "deviceId", AttributeValue.builder().s("meter-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "batchStartTime", AttributeValue.builder().s("00:00").build(),
                "batchCount", AttributeValue.builder().n("1").build());
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(existing).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        written.set((PutItemRequest) arguments[0]);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");

        var response = handler.handleRequest(authorizedRequest(
                "admin-1", "/v1/admin/devices/meter-1", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"batchStartTime\":\"05:45\",\"batchCount\":4}"), null);

        assertEquals(200, response.getStatusCode());
        assertEquals("05:45", written.get().item().get("batchStartTime").s());
        assertEquals("4", written.get().item().get("batchCount").n());
        assertTrue(response.getBody().contains("\"batchStartTime\":\"05:45\""));
        assertTrue(response.getBody().contains("\"batchCount\":4"));
    }

    @Test
    void invalidPerDeviceBatchPreferencesAreRejected() {
        AtomicBoolean itemWritten = new AtomicBoolean();
        Map<String, AttributeValue> existing = Map.of(
                "deviceId", AttributeValue.builder().s("meter-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build());
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(existing).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        itemWritten.set(true);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");

        var invalidCount = handler.handleRequest(authorizedRequest(
                "admin-1", "/v1/admin/devices/meter-1", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"batchCount\":5}"), null);
        var invalidTime = handler.handleRequest(authorizedRequest(
                "admin-1", "/v1/admin/devices/meter-1", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"batchStartTime\":\"24:00\"}"), null);

        assertEquals(400, invalidCount.getStatusCode());
        assertEquals(400, invalidTime.getStatusCode());
        assertFalse(itemWritten.get());
    }

    @Test
    void superAdminCanDisableS3ArchivalForADevice() {
        AtomicReference<PutItemRequest> written = new AtomicReference<>();
        AtomicReference<PublishRequest> published = new AtomicReference<>();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "deviceId", AttributeValue.builder().s("meter-1").build(),
                                "companyId", AttributeValue.builder().s("company-1").build(),
                                "storeInDynamo", AttributeValue.builder().bool(true).build(),
                                "storeInS3", AttributeValue.builder().bool(true).build())).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        written.set((PutItemRequest) arguments[0]);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        IotDataPlaneClient iotData = (IotDataPlaneClient) Proxy.newProxyInstance(
                IotDataPlaneClient.class.getClassLoader(),
                new Class<?>[] { IotDataPlaneClient.class },
                (proxy, method, arguments) -> {
                    if ("publish".equals(method.getName())) {
                        published.set((PublishRequest) arguments[0]);
                        return PublishResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected IoT operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool", iotData);
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/devices/meter-1", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"storeInS3\":false}");

        var response = handler.handleRequest(event, null);

        assertEquals(200, response.getStatusCode());
        assertTrue(written.get().item().get("storeInDynamo").bool());
        assertFalse(written.get().item().get("storeInS3").bool());
        assertEquals("esp32/flowmeter/settings/meter-1", published.get().topic());
        assertEquals(1, published.get().qos());
        assertTrue(published.get().retain());
        assertTrue(published.get().payload().asUtf8String().contains("\"storeInDynamo\":true"));
        assertTrue(published.get().payload().asUtf8String().contains("\"storeInS3\":false"));
    }

    @Test
    void failedStorageSettingsPublishReturnsRetryableErrorAfterSavingPreference() {
        AtomicBoolean itemWritten = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "deviceId", AttributeValue.builder().s("meter-1").build(),
                                "companyId", AttributeValue.builder().s("company-1").build(),
                                "storeInDynamo", AttributeValue.builder().bool(true).build(),
                                "storeInS3", AttributeValue.builder().bool(true).build())).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        itemWritten.set(true);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        IotDataPlaneClient iotData = (IotDataPlaneClient) Proxy.newProxyInstance(
                IotDataPlaneClient.class.getClassLoader(),
                new Class<?>[] { IotDataPlaneClient.class },
                (proxy, method, arguments) -> {
                    if ("publish".equals(method.getName())) {
                        throw new IllegalStateException("IoT endpoint unavailable");
                    }
                    throw new UnsupportedOperationException("Unexpected IoT operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool", iotData);
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/devices/meter-1", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"storeInS3\":false}");

        var response = handler.handleRequest(event, null);

        assertEquals(502, response.getStatusCode());
        assertTrue(itemWritten.get());
        assertTrue(response.getBody().contains("retry the toggle"));
    }

    @Test
    void deviceCannotEnableS3ArchivalWhenDynamoDbStorageIsDisabled() {
        AtomicBoolean itemWritten = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "deviceId", AttributeValue.builder().s("meter-1").build(),
                                "companyId", AttributeValue.builder().s("company-1").build(),
                                "storeInDynamo", AttributeValue.builder().bool(false).build(),
                                "storeInS3", AttributeValue.builder().bool(false).build())).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        itemWritten.set(true);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/devices/meter-1", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"storeInS3\":true}");

        var response = handler.handleRequest(event, null);

        assertEquals(400, response.getStatusCode());
        assertFalse(itemWritten.get());
    }

    @Test
    void invalidSimExpiryDateIsRejectedWithoutWritingDevice() {
        AtomicBoolean itemWritten = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "deviceId", AttributeValue.builder().s("meter-1").build(),
                                "companyId", AttributeValue.builder().s("company-1").build())).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        itemWritten.set(true);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/devices/meter-1", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"simExpiryDate\":\"2026-02-30\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(400, response.getStatusCode());
        assertFalse(itemWritten.get());
    }

    @Test
    void superAdminCanUpdateDeviceFromImmutableDynamoDbItem() {
        AtomicReference<PutItemRequest> written = new AtomicReference<>();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "deviceId", AttributeValue.builder().s("ESP32_Flowmeter").build(),
                                "companyId", AttributeValue.builder().s("company-1").build(),
                                "name", AttributeValue.builder().s("Old name").build(),
                                "state", AttributeValue.builder().s("active").build())).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        written.set((PutItemRequest) arguments[0]);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/devices/ESP32_Flowmeter", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"name\":\"Updated name\",\"plant\":\"Test Bench\","
                        + "\"model\":\"ESP32\",\"flowUnitLabel\":\"L/min\","
                        + "\"simPhoneNumber\":\"+91 9876543210\","
                        + "\"simExpiryDate\":\"2026-12-28\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(200, response.getStatusCode());
        assertEquals("Updated name", written.get().item().get("name").s());
        assertEquals("Test Bench", written.get().item().get("plant").s());
        assertEquals("+91 9876543210", written.get().item().get("simPhoneNumber").s());
        assertEquals("2026-12-28", written.get().item().get("simExpiryDate").s());
        assertEquals("ESP32_Flowmeter", written.get().item().get("deviceId").s());
        assertEquals("company-1", written.get().item().get("companyId").s());
        assertEquals("attribute_exists(deviceId)", written.get().conditionExpression());
    }

    @Test
    void superAdminCanInactivateMembershipWithoutCognitoUsername() {
        Map<String, AttributeValue> membership = Map.of(
                "userId", AttributeValue.builder().s("user-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "role", AttributeValue.builder().s("EndUser").build(),
                "state", AttributeValue.builder().s("active").build());
        AtomicReference<PutItemRequest> written = new AtomicReference<>();
        AtomicBoolean cognitoChanged = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(membership).build();
                    }
                    if ("query".equals(method.getName())) {
                        return QueryResponse.builder().items(List.of(membership)).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        written.set((PutItemRequest) arguments[0]);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        CognitoIdentityProviderClient cognito = (CognitoIdentityProviderClient) Proxy.newProxyInstance(
                CognitoIdentityProviderClient.class.getClassLoader(),
                new Class<?>[] { CognitoIdentityProviderClient.class },
                (proxy, method, arguments) -> {
                    if ("listUsers".equals(method.getName())) {
                        return ListUsersResponse.builder().build();
                    }
                    cognitoChanged.set(true);
                    return null;
                });
        ApiHandler handler = new ApiHandler(dynamo, cognito, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/users/user-1", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"companyId\":\"company-1\",\"role\":\"EndUser\",\"state\":\"inactive\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(200, response.getStatusCode());
        assertEquals("inactive", written.get().item().get("state").s());
        assertFalse(cognitoChanged.get());
    }

    @Test
    void superAdminCannotChangeRoleOrStateOfACognitoSuperAdmin() {
        Map<String, AttributeValue> company = Map.of(
                "companyId", AttributeValue.builder().s("company-1").build());
        Map<String, AttributeValue> membership = Map.of(
                "userId", AttributeValue.builder().s("user-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "username", AttributeValue.builder().s("admin@example.com").build(),
                "role", AttributeValue.builder().s("EndUser").build(),
                "state", AttributeValue.builder().s("active").build());
        AtomicBoolean membershipWritten = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        return GetItemResponse.builder().item(
                                "companies".equals(request.tableName()) ? company : membership).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        membershipWritten.set(true);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        CognitoIdentityProviderClient cognito = (CognitoIdentityProviderClient) Proxy.newProxyInstance(
                CognitoIdentityProviderClient.class.getClassLoader(),
                new Class<?>[] { CognitoIdentityProviderClient.class },
                (proxy, method, arguments) -> {
                    if ("adminListGroupsForUser".equals(method.getName())) {
                        return AdminListGroupsForUserResponse.builder().groups(
                                GroupType.builder().groupName("SuperAdmin").build()).build();
                    }
                    throw new UnsupportedOperationException("Unexpected Cognito operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, cognito, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent roleChange = authorizedRequest(
                "admin-1", "/v1/admin/users/user-1", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"companyId\":\"company-1\",\"role\":\"Dealer\"}");
        APIGatewayV2HTTPEvent stateChange = authorizedRequest(
                "admin-1", "/v1/admin/users/user-1", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"companyId\":\"company-1\",\"state\":\"inactive\"}");

        var roleResponse = handler.handleRequest(roleChange, null);
        var stateResponse = handler.handleRequest(stateChange, null);

        assertEquals(403, roleResponse.getStatusCode());
        assertEquals(403, stateResponse.getStatusCode());
        assertFalse(membershipWritten.get());
    }

    @Test
    void superAdminCanReactivateMembershipWithoutCognitoUsername() {
        Map<String, AttributeValue> membership = Map.of(
                "userId", AttributeValue.builder().s("user-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "role", AttributeValue.builder().s("EndUser").build(),
                "state", AttributeValue.builder().s("inactive").build());
        AtomicReference<PutItemRequest> written = new AtomicReference<>();
        AtomicBoolean cognitoChanged = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(membership).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        written.set((PutItemRequest) arguments[0]);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        CognitoIdentityProviderClient cognito = (CognitoIdentityProviderClient) Proxy.newProxyInstance(
                CognitoIdentityProviderClient.class.getClassLoader(),
                new Class<?>[] { CognitoIdentityProviderClient.class },
                (proxy, method, arguments) -> {
                    if ("listUsers".equals(method.getName())) {
                        return ListUsersResponse.builder().build();
                    }
                    cognitoChanged.set(true);
                    return null;
                });
        ApiHandler handler = new ApiHandler(dynamo, cognito, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/users/user-1", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"companyId\":\"company-1\",\"role\":\"EndUser\",\"state\":\"active\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(200, response.getStatusCode());
        assertEquals("active", written.get().item().get("state").s());
        assertFalse(cognitoChanged.get());
    }

    @Test
    void superAdminCanSetPreferredUsernameForLegacyMembershipByCognitoSubject() {
        Map<String, AttributeValue> membership = Map.of(
                "userId", AttributeValue.builder().s("user-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "role", AttributeValue.builder().s("EndUser").build(),
                "state", AttributeValue.builder().s("active").build());
        AtomicReference<PutItemRequest> written = new AtomicReference<>();
        AtomicReference<ListUsersRequest> cognitoLookup = new AtomicReference<>();
        AtomicReference<AdminUpdateUserAttributesRequest> cognitoUpdate = new AtomicReference<>();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(membership).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        written.set((PutItemRequest) arguments[0]);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        CognitoIdentityProviderClient cognito = (CognitoIdentityProviderClient) Proxy.newProxyInstance(
                CognitoIdentityProviderClient.class.getClassLoader(),
                new Class<?>[] { CognitoIdentityProviderClient.class },
                (proxy, method, arguments) -> {
                    if ("listUsers".equals(method.getName())) {
                        cognitoLookup.set((ListUsersRequest) arguments[0]);
                        return ListUsersResponse.builder().users(UserType.builder()
                                .username("legacy-cognito-username")
                                .attributes(AttributeType.builder().name("sub").value("user-1").build())
                                .build()).build();
                    }
                    if ("adminUpdateUserAttributes".equals(method.getName())) {
                        cognitoUpdate.set((AdminUpdateUserAttributesRequest) arguments[0]);
                        return AdminUpdateUserAttributesResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected Cognito operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, cognito, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/users/user-1", "PATCH",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"companyId\":\"company-1\",\"preferredUsername\":\"operator-vipul\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(200, response.getStatusCode());
        assertTrue(response.getBody().contains("\"preferredUsername\":\"operator-vipul\""));
        assertEquals("sub = \"user-1\"", cognitoLookup.get().filter());
        assertEquals("legacy-cognito-username", cognitoUpdate.get().username());
        assertEquals("preferred_username", cognitoUpdate.get().userAttributes().get(0).name());
        assertEquals("operator-vipul", cognitoUpdate.get().userAttributes().get(0).value());
        assertEquals("legacy-cognito-username", written.get().item().get("username").s());
        assertEquals("operator-vipul", written.get().item().get("preferredUsername").s());
    }

    @Test
    void superAdminUserProvisioningCreatesScopedMembershipAndCognitoGroup() {
        AtomicReference<PutItemRequest> written = new AtomicReference<>();
        AtomicReference<AdminCreateUserRequest> cognitoCreate = new AtomicReference<>();
        AtomicReference<AdminAddUserToGroupRequest> cognitoGroup = new AtomicReference<>();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "companyId", AttributeValue.builder().s("company-1").build())).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        written.set((PutItemRequest) arguments[0]);
                        return PutItemResponse.builder().build();
                    }
                    if ("query".equals(method.getName())) {
                        return QueryResponse.builder().items(List.of(Map.of(
                                "deviceId", AttributeValue.builder().s("meter-1").build(),
                                "companyId", AttributeValue.builder().s("company-1").build()))).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        CognitoIdentityProviderClient cognito = (CognitoIdentityProviderClient) Proxy.newProxyInstance(
                CognitoIdentityProviderClient.class.getClassLoader(),
                new Class<?>[] { CognitoIdentityProviderClient.class },
                (proxy, method, arguments) -> {
                    if ("adminCreateUser".equals(method.getName())) {
                        cognitoCreate.set((AdminCreateUserRequest) arguments[0]);
                        return AdminCreateUserResponse.builder().user(UserType.builder()
                                .attributes(AttributeType.builder().name("sub").value("user-2").build())
                                .build()).build();
                    }
                    if ("adminAddUserToGroup".equals(method.getName())) {
                        cognitoGroup.set((AdminAddUserToGroupRequest) arguments[0]);
                        return AdminAddUserToGroupResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected Cognito operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, cognito, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/users", "POST",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"companyId\":\"company-1\",\"email\":\"operator@example.com\","
                        + "\"displayName\":\"Operator\",\"role\":\"EndUser\","
                        + "\"assignedDeviceIds\":[\"meter-1\"]}");

        var response = handler.handleRequest(event, null);

        assertEquals(201, response.getStatusCode());
        assertEquals("operator@example.com", cognitoCreate.get().username());
        assertTrue(cognitoCreate.get().userAttributes().stream().anyMatch(attribute ->
                "preferred_username".equals(attribute.name()) && "Operator".equals(attribute.value())));
        assertEquals("EndUser", cognitoGroup.get().groupName());
        assertEquals("user-2", written.get().item().get("userId").s());
        assertEquals("company-1", written.get().item().get("companyId").s());
        assertEquals("Operator", written.get().item().get("preferredUsername").s());
        assertEquals(Set.of("meter-1"), Set.copyOf(written.get().item().get("assignedDeviceIds").ss()));
    }

    @Test
    void superAdminUserListUsesEmailAndPreferredUsernameFromCognito() {
        Map<String, AttributeValue> membership = Map.of(
                "userId", AttributeValue.builder().s("user-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "email", AttributeValue.builder().s("stale@example.com").build(),
                "preferredUsername", AttributeValue.builder().s("stale-name").build(),
                "role", AttributeValue.builder().s("EndUser").build(),
                "state", AttributeValue.builder().s("active").build());
        Map<String, AttributeValue> deletedMembership = Map.of(
                "userId", AttributeValue.builder().s("user-2").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "email", AttributeValue.builder().s("deleted@example.com").build(),
                "role", AttributeValue.builder().s("Dealer").build(),
                "state", AttributeValue.builder().s("active").build());
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of()).build();
                    }
                    if ("query".equals(method.getName())) {
                        QueryRequest request = (QueryRequest) arguments[0];
                        if ("devices".equals(request.tableName())) {
                            return QueryResponse.builder().items(List.of(Map.of(
                                    "deviceId", AttributeValue.builder().s("meter-1").build(),
                                    "companyId", AttributeValue.builder().s("company-1").build()))).build();
                        }
                        if ("memberships".equals(request.tableName())) {
                            return QueryResponse.builder().items(List.of(membership, deletedMembership)).build();
                        }
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        CognitoIdentityProviderClient cognito = (CognitoIdentityProviderClient) Proxy.newProxyInstance(
                CognitoIdentityProviderClient.class.getClassLoader(),
                new Class<?>[] { CognitoIdentityProviderClient.class },
                (proxy, method, arguments) -> {
                    if ("listUsers".equals(method.getName())) {
                        ListUsersRequest request = (ListUsersRequest) arguments[0];
                        if (request.filter().contains("user-2")) {
                            return ListUsersResponse.builder().build();
                        }
                        return ListUsersResponse.builder().users(UserType.builder()
                                    .username("cognito-user")
                                    .attributes(
                                            AttributeType.builder().name("sub").value("user-1").build(),
                                            AttributeType.builder().name("email").value("vipul@example.com").build(),
                                            AttributeType.builder().name("preferred_username").value("Vipul R").build())
                                    .build()).build();
                    }
                    if ("adminListGroupsForUser".equals(method.getName())) {
                        return AdminListGroupsForUserResponse.builder().groups(
                                GroupType.builder().groupName("SuperAdmin").build()).build();
                    }
                    throw new UnsupportedOperationException("Unexpected Cognito operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, cognito, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/users", "GET",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"), null);
        event.setQueryStringParameters(Map.of("companyId", "company-1"));

        var response = handler.handleRequest(event, null);

        assertEquals(200, response.getStatusCode());
        assertTrue(response.getBody().contains("\"email\":\"vipul@example.com\""));
        assertTrue(response.getBody().contains("\"preferredUsername\":\"Vipul R\""));
        assertTrue(response.getBody().contains("\"cognitoRole\":\"SuperAdmin\""));
        assertFalse(response.getBody().contains("stale@example.com"));
        assertFalse(response.getBody().contains("user-2"));
        assertFalse(response.getBody().contains("deleted@example.com"));
    }

    @Test
    void dealerCanCreateOnlyEndUsersForTheirCompany() {
        Map<String, AttributeValue> dealerMembership = Map.of(
                "userId", AttributeValue.builder().s("dealer-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "role", AttributeValue.builder().s("Dealer").build(),
                "state", AttributeValue.builder().s("active").build());
        Map<String, AttributeValue> companyDevice = Map.of(
                "deviceId", AttributeValue.builder().s("meter-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build());
        AtomicReference<PutItemRequest> written = new AtomicReference<>();
        AtomicReference<AdminAddUserToGroupRequest> groupRequest = new AtomicReference<>();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        return GetItemResponse.builder().item("companies".equals(request.tableName())
                                ? Map.of("companyId", AttributeValue.builder().s("company-1").build())
                                : Map.of()).build();
                    }
                    if ("query".equals(method.getName())) {
                        QueryRequest request = (QueryRequest) arguments[0];
                        if ("memberships".equals(request.tableName()) && request.indexName() == null) {
                            return QueryResponse.builder().items(List.of(dealerMembership)).build();
                        }
                        if ("devices".equals(request.tableName())) {
                            return QueryResponse.builder().items(List.of(companyDevice)).build();
                        }
                    }
                    if ("putItem".equals(method.getName())) {
                        written.set((PutItemRequest) arguments[0]);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        CognitoIdentityProviderClient cognito = (CognitoIdentityProviderClient) Proxy.newProxyInstance(
                CognitoIdentityProviderClient.class.getClassLoader(),
                new Class<?>[] { CognitoIdentityProviderClient.class },
                (proxy, method, arguments) -> {
                    if ("adminCreateUser".equals(method.getName())) {
                        return AdminCreateUserResponse.builder().user(UserType.builder()
                                .attributes(AttributeType.builder().name("sub").value("user-2").build())
                                .build()).build();
                    }
                    if ("adminAddUserToGroup".equals(method.getName())) {
                        groupRequest.set((AdminAddUserToGroupRequest) arguments[0]);
                        return AdminAddUserToGroupResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected Cognito operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, cognito, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "dealer-1", "/v1/admin/users", "POST",
                Map.of("cognito:groups", "[\"Dealer\"]"),
                "{\"companyId\":\"company-1\",\"email\":\"operator@example.com\","
                        + "\"displayName\":\"Operator\",\"role\":\"EndUser\","
                        + "\"assignedDeviceIds\":[\"meter-1\"]}");

        var response = handler.handleRequest(event, null);

        assertEquals(201, response.getStatusCode());
        assertEquals("EndUser", groupRequest.get().groupName());
        assertEquals("user-2", written.get().item().get("userId").s());
        assertEquals("company-1", written.get().item().get("companyId").s());
        assertEquals(Set.of("meter-1"), Set.copyOf(written.get().item().get("assignedDeviceIds").ss()));
    }

    @Test
    void dealerCannotCreateAnotherDealer() {
        Map<String, AttributeValue> dealerMembership = Map.of(
                "userId", AttributeValue.builder().s("dealer-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "role", AttributeValue.builder().s("Dealer").build(),
                "state", AttributeValue.builder().s("active").build());
        AtomicBoolean cognitoChanged = new AtomicBoolean();
        DynamoDbClient dynamo = dealerMembershipDynamo(dealerMembership, new AtomicBoolean());
        CognitoIdentityProviderClient cognito = (CognitoIdentityProviderClient) Proxy.newProxyInstance(
                CognitoIdentityProviderClient.class.getClassLoader(),
                new Class<?>[] { CognitoIdentityProviderClient.class },
                (proxy, method, arguments) -> {
                    cognitoChanged.set(true);
                    throw new AssertionError("Dealer promotion must be rejected before Cognito is changed");
                });
        ApiHandler handler = new ApiHandler(dynamo, cognito, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "dealer-1", "/v1/admin/users", "POST",
                Map.of("cognito:groups", "[\"Dealer\"]"),
                "{\"companyId\":\"company-1\",\"email\":\"other@example.com\",\"role\":\"Dealer\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(403, response.getStatusCode());
        assertFalse(cognitoChanged.get());
    }

    @Test
    void dealerCannotManageUsersOutsideTheirActiveDealerMembership() {
        AtomicBoolean targetMembershipRead = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("query".equals(method.getName())) {
                        return QueryResponse.builder().items(List.of()).build();
                    }
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        if ("memberships".equals(request.tableName())) targetMembershipRead.set(true);
                        return GetItemResponse.builder().item(Map.of()).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "dealer-1", "/v1/admin/users", "GET",
                Map.of("cognito:groups", "[\"Dealer\"]"), null);
        event.setQueryStringParameters(Map.of("companyId", "company-2"));

        var response = handler.handleRequest(event, null);

        assertEquals(403, response.getStatusCode());
        assertFalse(targetMembershipRead.get());
    }

    @Test
    void dealerCannotChangeAnEndUserMembershipForASuperAdminAccount() {
        Map<String, AttributeValue> dealerMembership = Map.of(
                "userId", AttributeValue.builder().s("dealer-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "role", AttributeValue.builder().s("Dealer").build(),
                "state", AttributeValue.builder().s("active").build());
        Map<String, AttributeValue> targetMembership = Map.of(
                "userId", AttributeValue.builder().s("admin-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "username", AttributeValue.builder().s("admin@example.com").build(),
                "role", AttributeValue.builder().s("EndUser").build(),
                "state", AttributeValue.builder().s("active").build());
        AtomicBoolean membershipWritten = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("query".equals(method.getName())) {
                        return QueryResponse.builder().items(List.of(dealerMembership)).build();
                    }
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        if ("companies".equals(request.tableName())) {
                            return GetItemResponse.builder().item(Map.of(
                                    "companyId", AttributeValue.builder().s("company-1").build())).build();
                        }
                        return GetItemResponse.builder().item(targetMembership).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        membershipWritten.set(true);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        CognitoIdentityProviderClient cognito = (CognitoIdentityProviderClient) Proxy.newProxyInstance(
                CognitoIdentityProviderClient.class.getClassLoader(),
                new Class<?>[] { CognitoIdentityProviderClient.class },
                (proxy, method, arguments) -> {
                    if ("adminListGroupsForUser".equals(method.getName())) {
                        return AdminListGroupsForUserResponse.builder().groups(
                                GroupType.builder().groupName("SuperAdmin").build()).build();
                    }
                    throw new UnsupportedOperationException("Unexpected Cognito operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, cognito, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "dealer-1", "/v1/admin/users/admin-1", "PATCH",
                Map.of("cognito:groups", "[\"Dealer\"]"),
                "{\"companyId\":\"company-1\",\"state\":\"inactive\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(403, response.getStatusCode());
        assertFalse(membershipWritten.get());
    }

    @Test
    void dealerCanRestoreEndUserCompanyWideDeviceAccess() {
        Map<String, AttributeValue> dealerMembership = Map.of(
                "userId", AttributeValue.builder().s("dealer-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "role", AttributeValue.builder().s("Dealer").build(),
                "state", AttributeValue.builder().s("active").build());
        Map<String, AttributeValue> endUserMembership = Map.of(
                "userId", AttributeValue.builder().s("user-2").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "username", AttributeValue.builder().s("user@example.com").build(),
                "role", AttributeValue.builder().s("EndUser").build(),
                "state", AttributeValue.builder().s("active").build(),
                "assignedDeviceIds", AttributeValue.builder().ss("meter-1").build());
        AtomicReference<PutItemRequest> written = new AtomicReference<>();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("query".equals(method.getName())) {
                        return QueryResponse.builder().items(List.of(dealerMembership)).build();
                    }
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        return GetItemResponse.builder().item("companies".equals(request.tableName())
                                ? Map.of("companyId", AttributeValue.builder().s("company-1").build())
                                : endUserMembership).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        written.set((PutItemRequest) arguments[0]);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        CognitoIdentityProviderClient cognito = (CognitoIdentityProviderClient) Proxy.newProxyInstance(
                CognitoIdentityProviderClient.class.getClassLoader(),
                new Class<?>[] { CognitoIdentityProviderClient.class },
                (proxy, method, arguments) -> {
                    if ("adminListGroupsForUser".equals(method.getName())) {
                        return AdminListGroupsForUserResponse.builder().groups(List.of()).build();
                    }
                    throw new UnsupportedOperationException("Unexpected Cognito operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, cognito, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "dealer-1", "/v1/admin/users/user-2", "PATCH",
                Map.of("cognito:groups", "[\"Dealer\"]"),
                "{\"companyId\":\"company-1\",\"assignedDeviceIds\":null}");

        var response = handler.handleRequest(event, null);

        assertEquals(200, response.getStatusCode());
        assertFalse(written.get().item().containsKey("assignedDeviceIds"));
    }

    @Test
    void dealerCanReadEveryActiveDeviceInTheirCompany() {
        Map<String, AttributeValue> membership = Map.of(
                "companyId", AttributeValue.builder().s("company-1").build(),
                "role", AttributeValue.builder().s("Dealer").build(),
                "state", AttributeValue.builder().s("active").build(),
                "assignedDeviceIds", AttributeValue.builder().ss("meter-2").build());
        Map<String, AttributeValue> companyDevice = Map.of(
                "deviceId", AttributeValue.builder().s("meter-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "name", AttributeValue.builder().s("Company meter").build(),
                "state", AttributeValue.builder().s("active").build());
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("query".equals(method.getName())) {
                        QueryRequest request = (QueryRequest) arguments[0];
                        return QueryResponse.builder().items("devices".equals(request.tableName())
                                ? List.of(companyDevice) : List.of(membership)).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");

        var response = handler.handleRequest(authorizedRequest(
                "dealer-1", "/v1/devices", "GET",
                Map.of("cognito:groups", "[\"Dealer\"]"), null), null);

        assertEquals(200, response.getStatusCode());
        assertTrue(response.getBody().contains("\"deviceId\":\"meter-1\""));
    }

    @Test
    void dealerCanReadTelemetryForUnassignedDevicesInTheirCompany() {
        Map<String, AttributeValue> membership = Map.of(
                "companyId", AttributeValue.builder().s("company-1").build(),
                "role", AttributeValue.builder().s("Dealer").build(),
                "state", AttributeValue.builder().s("active").build(),
                "assignedDeviceIds", AttributeValue.builder().ss("meter-2").build());
        Map<String, AttributeValue> device = Map.of(
                "deviceId", AttributeValue.builder().s("meter-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "state", AttributeValue.builder().s("active").build());
        Map<String, AttributeValue> reading = Map.of(
                "deviceId", AttributeValue.builder().s("meter-1").build(),
                "timestamp", AttributeValue.builder().n(Long.toString(System.currentTimeMillis())).build());
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(device).build();
                    }
                    if ("query".equals(method.getName())) {
                        QueryRequest request = (QueryRequest) arguments[0];
                        if ("memberships".equals(request.tableName())) {
                            return QueryResponse.builder().items(List.of(membership)).build();
                        }
                        return QueryResponse.builder().items(List.of(reading)).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");

        var response = handler.handleRequest(authorizedRequest(
                "dealer-1", "/v1/devices/meter-1/latest", "GET",
                Map.of("cognito:groups", "[\"Dealer\"]"), null), null);

        assertEquals(200, response.getStatusCode());
        assertTrue(response.getBody().contains("\"deviceId\":\"meter-1\""));
    }

    @Test
    void batchLatestReadingsReturnsOnlyAssignedCompanyDevices() throws Exception {
        Map<String, AttributeValue> membership = Map.of(
                "companyId", AttributeValue.builder().s("company-1").build(),
                "role", AttributeValue.builder().s("EndUser").build(),
                "state", AttributeValue.builder().s("active").build(),
                "assignedDeviceIds", AttributeValue.builder().ss("meter-1").build());
        Map<String, AttributeValue> assignedDevice = Map.of(
                "deviceId", AttributeValue.builder().s("meter-1").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "state", AttributeValue.builder().s("active").build());
        Map<String, AttributeValue> otherDevice = Map.of(
                "deviceId", AttributeValue.builder().s("meter-2").build(),
                "companyId", AttributeValue.builder().s("company-1").build(),
                "state", AttributeValue.builder().s("active").build());
        Map<String, AttributeValue> reading = Map.of(
                "deviceId", AttributeValue.builder().s("meter-1").build(),
                "timestamp", AttributeValue.builder()
                        .n(Long.toString(System.currentTimeMillis())).build());
        AtomicReference<List<String>> queriedTelemetryDevices =
                new AtomicReference<>(new java.util.ArrayList<>());
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("query".equals(method.getName())) {
                        QueryRequest request = (QueryRequest) arguments[0];
                        if ("memberships".equals(request.tableName())) {
                            return QueryResponse.builder().items(List.of(membership)).build();
                        }
                        if ("devices".equals(request.tableName())) {
                            return QueryResponse.builder()
                                    .items(List.of(assignedDevice, otherDevice)).build();
                        }
                        if ("summaries".equals(request.tableName())) {
                            String deviceId = request.expressionAttributeValues().get(":deviceId").s();
                            queriedTelemetryDevices.get().add(deviceId);
                            return QueryResponse.builder()
                                    .items("meter-1".equals(deviceId) ? List.of(reading) : List.of())
                                    .build();
                        }
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");
        APIGatewayV2HTTPEvent base = authorizedGet("user-1", "/v1/devices/latest");
        APIGatewayV2HTTPEvent event = APIGatewayV2HTTPEvent.builder()
                .withRawPath(base.getRawPath())
                .withRequestContext(base.getRequestContext())
                .withQueryStringParameters(Map.of("companyId", "company-1"))
                .build();

        var response = handler.handleRequest(event, null);
        JsonNode body = new ObjectMapper().readTree(response.getBody());

        assertEquals(200, response.getStatusCode());
        assertEquals(1, body.path("items").size());
        assertEquals("meter-1", body.path("items").get(0).path("deviceId").asText());
        assertEquals(List.of("meter-1"), queriedTelemetryDevices.get());
    }

    @Test
    void companyListReturnsOnlyTheSignedInUsersActiveMemberships() {
        Map<String, AttributeValue> dealerMembership = Map.of(
                "companyId", AttributeValue.builder().s("company-1").build(),
                "role", AttributeValue.builder().s("Dealer").build(),
                "state", AttributeValue.builder().s("active").build());
        Map<String, AttributeValue> inactiveMembership = Map.of(
                "companyId", AttributeValue.builder().s("company-2").build(),
                "role", AttributeValue.builder().s("EndUser").build(),
                "state", AttributeValue.builder().s("inactive").build());
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("query".equals(method.getName())) {
                        return QueryResponse.builder().items(List.of(dealerMembership, inactiveMembership)).build();
                    }
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "companyName", AttributeValue.builder().s("Company One").build(),
                                "logoKey", AttributeValue.builder()
                                        .s("company-logos/company-1/logo").build())).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, "devices", "memberships", "summaries", "alarms");

        var response = handler.handleRequest(authorizedGet("user-1", "/v1/companies"), null);

        assertEquals(200, response.getStatusCode());
        assertTrue(response.getBody().contains("\"companyId\":\"company-1\""));
        assertTrue(response.getBody().contains("\"companyName\":\"Company One\""));
        assertTrue(response.getBody().contains("\"logoKey\":\"company-logos/company-1/logo\""));
        assertTrue(response.getBody().contains("\"role\":\"Dealer\""));
        assertFalse(response.getBody().contains("company-2"));
    }

    private static DynamoDbClient dealerMembershipDynamo(
            Map<String, AttributeValue> membership, AtomicBoolean membershipWritten) {
        return (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        return GetItemResponse.builder().item("companies".equals(request.tableName())
                                ? Map.of("companyId", AttributeValue.builder().s("company-1").build())
                                : Map.of()).build();
                    }
                    if ("query".equals(method.getName())) {
                        QueryRequest request = (QueryRequest) arguments[0];
                        if ("memberships".equals(request.tableName())) {
                            return QueryResponse.builder().items(List.of(membership)).build();
                        }
                    }
                    if ("putItem".equals(method.getName())) {
                        membershipWritten.set(true);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
    }

    @Test
    void invalidOrganizationTimezoneIsRejected() {
        AtomicBoolean preferenceWritten = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        return GetItemResponse.builder().item("companies".equals(request.tableName())
                                ? Map.of("companyId", AttributeValue.builder().s("company-1").build())
                                : Map.of()).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        preferenceWritten.set(true);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");
        APIGatewayV2HTTPEvent event = authorizedRequest(
                "admin-1", "/v1/admin/companies/company-1/preferences", "PUT",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"timezone\":\"Not/AZone\",\"dateLocale\":\"en-IN\"}");

        var response = handler.handleRequest(event, null);

        assertEquals(400, response.getStatusCode());
        assertFalse(preferenceWritten.get());
    }

    @Test
    void organizationBatchPreferencesAreSavedAndPreservedForOlderClients() {
        AtomicReference<Map<String, AttributeValue>> storedPreferences =
                new AtomicReference<>(Map.of());
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        return GetItemResponse.builder().item("companies".equals(request.tableName())
                                ? Map.of("companyId", AttributeValue.builder().s("company-1").build())
                                : storedPreferences.get()).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        storedPreferences.set(((PutItemRequest) arguments[0]).item());
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");

        var saved = handler.handleRequest(authorizedRequest(
                "admin-1", "/v1/admin/companies/company-1/preferences", "PUT",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"timezone\":\"Asia/Kolkata\",\"dateLocale\":\"en-IN\","
                        + "\"batchStartTime\":\"06:30\",\"batchCount\":3}"), null);

        assertEquals(200, saved.getStatusCode());
        assertTrue(saved.getBody().contains("\"batchStartTime\":\"06:30\""));
        assertTrue(saved.getBody().contains("\"batchCount\":3"));
        assertEquals("06:30", storedPreferences.get().get("batchStartTime").s());
        assertEquals("3", storedPreferences.get().get("batchCount").n());

        var olderClientSave = handler.handleRequest(authorizedRequest(
                "admin-1", "/v1/admin/companies/company-1/preferences", "PUT",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"timezone\":\"Asia/Kolkata\",\"dateLocale\":\"en-US\"}"), null);

        assertEquals(200, olderClientSave.getStatusCode());
        assertTrue(olderClientSave.getBody().contains("\"batchStartTime\":\"06:30\""));
        assertTrue(olderClientSave.getBody().contains("\"batchCount\":3"));
    }

    @Test
    void invalidOrganizationBatchPreferencesAreRejected() {
        AtomicBoolean preferenceWritten = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        return GetItemResponse.builder().item("companies".equals(request.tableName())
                                ? Map.of("companyId", AttributeValue.builder().s("company-1").build())
                                : Map.of()).build();
                    }
                    if ("putItem".equals(method.getName())) {
                        preferenceWritten.set(true);
                        return PutItemResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");

        var invalidCount = handler.handleRequest(authorizedRequest(
                "admin-1", "/v1/admin/companies/company-1/preferences", "PUT",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"timezone\":\"Asia/Kolkata\",\"dateLocale\":\"en-IN\","
                        + "\"batchStartTime\":\"06:30\",\"batchCount\":5}"), null);
        var invalidTime = handler.handleRequest(authorizedRequest(
                "admin-1", "/v1/admin/companies/company-1/preferences", "PUT",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"timezone\":\"Asia/Kolkata\",\"dateLocale\":\"en-IN\","
                        + "\"batchStartTime\":\"24:00\",\"batchCount\":2}"), null);

        assertEquals(400, invalidCount.getStatusCode());
        assertEquals(400, invalidTime.getStatusCode());
        assertFalse(preferenceWritten.get());
    }

    @Test
    void organizationPreferencesAreNotReadableAcrossCompanyBoundaries() {
        AtomicBoolean preferencesQueried = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("query".equals(method.getName())) {
                        return QueryResponse.builder().items(List.of()).build();
                    }
                    if ("getItem".equals(method.getName())) {
                        GetItemRequest request = (GetItemRequest) arguments[0];
                        if ("preferences".equals(request.tableName())) preferencesQueried.set(true);
                        return GetItemResponse.builder().item(Map.of()).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool");

        var response = handler.handleRequest(
                authorizedGet("user-1", "/v1/companies/company-2/preferences"), null);

        assertEquals(403, response.getStatusCode());
        assertFalse(preferencesQueried.get());
    }

    @Test
    void superAdminCanPublishNonRetainedCorrelatedParameterWrite() {
        AtomicReference<PublishRequest> published = new AtomicReference<>();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "deviceId", AttributeValue.builder().s("meter-1").build(),
                                "companyId", AttributeValue.builder().s("company-1").build(),
                                "state", AttributeValue.builder().s("active").build())).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        IotDataPlaneClient iotData = (IotDataPlaneClient) Proxy.newProxyInstance(
                IotDataPlaneClient.class.getClassLoader(),
                new Class<?>[] { IotDataPlaneClient.class },
                (proxy, method, arguments) -> {
                    if ("publish".equals(method.getName())) {
                        published.set((PublishRequest) arguments[0]);
                        return PublishResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected IoT operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool", iotData);

        var response = handler.handleRequest(authorizedRequest(
                "admin-1", "/v1/devices/meter-1/configuration", "POST",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"flowUnit\":2,\"volumeUnit\":7,\"damping\":3,\"minFlow\":10,\"maxFlow\":200}"), null);

        assertEquals(202, response.getStatusCode());
        assertTrue(response.getBody().matches("(?s).*\"requestId\":\"[0-9]{13}-[0-9a-f]{32}\".*"));
        assertEquals("esp32/flowmeter/settings/meter-1", published.get().topic());
        assertEquals(1, published.get().qos());
        assertFalse(published.get().retain());
        assertTrue(published.get().payload().asUtf8String().contains("\"flow_unit\":2"));
        assertTrue(published.get().payload().asUtf8String().contains("\"min_flow_rate\":10"));
        assertTrue(published.get().payload().asUtf8String().contains("\"max_flow_rate\":200"));
    }

    @Test
    void endUserCannotWriteParametersForAnAssignedDevice() {
        AtomicBoolean publishCalled = new AtomicBoolean();
        Map<String, AttributeValue> membership = Map.of(
                "companyId", AttributeValue.builder().s("company-1").build(),
                "role", AttributeValue.builder().s("EndUser").build(),
                "state", AttributeValue.builder().s("active").build(),
                "assignedDeviceIds", AttributeValue.builder().ss("meter-1").build());
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "deviceId", AttributeValue.builder().s("meter-1").build(),
                                "companyId", AttributeValue.builder().s("company-1").build(),
                                "state", AttributeValue.builder().s("active").build())).build();
                    }
                    if ("query".equals(method.getName())) {
                        return QueryResponse.builder().items(List.of(membership)).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        IotDataPlaneClient iotData = (IotDataPlaneClient) Proxy.newProxyInstance(
                IotDataPlaneClient.class.getClassLoader(),
                new Class<?>[] { IotDataPlaneClient.class },
                (proxy, method, arguments) -> {
                    if ("publish".equals(method.getName())) {
                        publishCalled.set(true);
                        return PublishResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected IoT operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool", iotData);

        var response = handler.handleRequest(authorizedRequest(
                "end-user-1", "/v1/devices/meter-1/configuration", "POST",
                Map.of("cognito:groups", "[\"EndUser\"]"),
                "{\"flowUnit\":2,\"volumeUnit\":7,\"damping\":3,\"minFlow\":10,\"maxFlow\":200}"), null);

        assertEquals(403, response.getStatusCode());
        assertFalse(publishCalled.get());
    }

    @Test
    void parameterWriteRejectsFractionalRegisterValuesWithoutPublishing() {
        AtomicBoolean publishCalled = new AtomicBoolean();
        DynamoDbClient dynamo = (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "deviceId", AttributeValue.builder().s("meter-1").build(),
                                "companyId", AttributeValue.builder().s("company-1").build(),
                                "state", AttributeValue.builder().s("active").build())).build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
        IotDataPlaneClient iotData = (IotDataPlaneClient) Proxy.newProxyInstance(
                IotDataPlaneClient.class.getClassLoader(),
                new Class<?>[] { IotDataPlaneClient.class },
                (proxy, method, arguments) -> {
                    if ("publish".equals(method.getName())) {
                        publishCalled.set(true);
                        return PublishResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected IoT operation: " + method.getName());
                });
        ApiHandler handler = new ApiHandler(dynamo, null, "devices", "memberships",
                "summaries", "alarms", "companies", "preferences", "pool", iotData);

        var response = handler.handleRequest(authorizedRequest(
                "admin-1", "/v1/devices/meter-1/configuration", "POST",
                Map.of("cognito:groups", "[\"SuperAdmin\"]"),
                "{\"flowUnit\":2.5,\"volumeUnit\":7,\"damping\":3,\"minFlow\":10,\"maxFlow\":200}"), null);

        assertEquals(400, response.getStatusCode());
        assertFalse(publishCalled.get());
    }

    private static DynamoDbClient accessTestDynamo(
            Map<String, AttributeValue> membership, AtomicBoolean telemetryQueried) {
        return (DynamoDbClient) Proxy.newProxyInstance(
                DynamoDbClient.class.getClassLoader(),
                new Class<?>[] { DynamoDbClient.class },
                (proxy, method, arguments) -> {
                    if ("getItem".equals(method.getName())) {
                        return GetItemResponse.builder().item(Map.of(
                                "deviceId", AttributeValue.builder().s("meter-1").build(),
                                "companyId", AttributeValue.builder().s("company-1").build())).build();
                    }
                    if ("query".equals(method.getName())) {
                        QueryRequest request = (QueryRequest) arguments[0];
                        if ("memberships".equals(request.tableName())) {
                            List<Map<String, AttributeValue>> items =
                                    membership == null ? List.of() : List.of(membership);
                            return QueryResponse.builder().items(items).build();
                        }
                        telemetryQueried.set(true);
                        return QueryResponse.builder().build();
                    }
                    throw new UnsupportedOperationException("Unexpected DynamoDB operation: " + method.getName());
                });
    }

    private static APIGatewayV2HTTPEvent authorizedGet(String userId, String path) {
        return authorizedRequest(userId, path, "GET", Map.of(), null);
    }

    private static APIGatewayV2HTTPEvent authorizedRequest(
            String userId, String path, String method, Map<String, String> additionalClaims, String body) {
        Map<String, String> claims = new java.util.HashMap<>(additionalClaims);
        claims.put("sub", userId);
        JWT jwt = JWT.builder().withClaims(claims).build();
        Authorizer authorizer = Authorizer.builder().withJwt(jwt).build();
        Http http = Http.builder().withMethod(method).withPath(path).build();
        RequestContext context = RequestContext.builder().withAuthorizer(authorizer).withHttp(http).build();
        return APIGatewayV2HTTPEvent.builder()
                .withRawPath(path)
                .withRequestContext(context)
                .withBody(body)
                .build();
    }
}
