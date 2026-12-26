/**
 * @file AwsMqttManager.cpp
 * @brief Mutual-TLS AWS IoT Core MQTT client for telemetry publishing and remote configuration.
 *
 * Uses device X.509 certificates from `Secrets.h`, syncs system time via NTP for TLS validation,
 * subscribes to settings/Wi-Fi commands, and publishes 60-second telemetry summaries.
 */
#include "AwsMqttManager.h"
#include "Config.h"
#include "Secrets.h"
#include "FlowmeterData.h"
#include "DeviceConfig.h"
#include "ModbusManager.h"

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <Update.h>
#include <esp_ota_ops.h>
#include <esp_partition.h>
#include <mbedtls/sha256.h>
#include <ctype.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#ifndef AWS_IOT_SUMMARY_TOPIC
#define AWS_IOT_SUMMARY_TOPIC ""
#endif

#ifndef AWS_IOT_DEVICE_SCOPED_TOPICS
#define AWS_IOT_DEVICE_SCOPED_TOPICS 0
#endif

static WiFiClientSecure net;
static PubSubClient client(net);

static unsigned long lastReconnectAttempt = 0;
static unsigned long pendingOtaBootStartedAt = 0;
static bool otaExecutionActive = false;

#include "WifiManager.h"

static String deviceTopic(const char *baseTopic)
{
#if AWS_IOT_DEVICE_SCOPED_TOPICS
    return String(baseTopic) + "/" + deviceConfig.awsThingName;
#else
    return String(baseTopic);
#endif
}

static bool publishStatus(const char *payload)
{
    const String topic = deviceTopic(AWS_IOT_STATUS_TOPIC);
    return client.publish(topic.c_str(), payload);
}

static void publishParameterStatus(
    const char *requestId, bool success, bool configurationRead, const char *error = nullptr)
{
    JsonDocument response;
    if (requestId != nullptr && requestId[0] != '\0')
    {
        response["requestId"] = requestId;
    }
    response["success"] = success;
    response["configuration_read"] = configurationRead;
    if (error != nullptr)
    {
        response["error"] = error;
    }
    response["flow_unit"] = flowData.flowUnit;
    response["volume_unit"] = flowData.volumeUnit;
    response["damping"] = flowData.damping;
    response["min_flow_rate"] = flowData.flowRateRangeHigh;
    response["max_flow_rate"] = flowData.flowRateRangeLow;

    char payload[384];
    serializeJson(response, payload, sizeof(payload));
    publishStatus(payload);
}

static String dynamoSummaryTopic()
{
    const String source = AWS_IOT_SUMMARY_TOPIC;
    const String prefix = "$aws/rules/";
    if (!source.startsWith(prefix))
    {
        return "";
    }

    const int ruleStart = prefix.length();
    const int ruleEnd = source.indexOf('/', ruleStart);
    if (ruleEnd < 0)
    {
        return "";
    }

    const String ruleName = source.substring(ruleStart, ruleEnd);
    const String summarySuffix = "_summary_";
    const int suffixStart = ruleName.lastIndexOf(summarySuffix);
    if (suffixStart < 0 || suffixStart + summarySuffix.length() >= ruleName.length())
    {
        return "";
    }

    const String dynamoRuleName =
        ruleName.substring(0, suffixStart) + "_summary_dynamo_" +
        ruleName.substring(suffixStart + summarySuffix.length());
    return prefix + dynamoRuleName + source.substring(ruleEnd);
}

namespace
{
const char *OTA_PREFERENCES_NAMESPACE = "fwota";
const unsigned long OTA_BOOT_CONFIRM_TIMEOUT_MS = 15UL * 60UL * 1000UL;
const uint8_t OTA_MAX_BOOT_ATTEMPTS = 3;

String firmwareJobsPrefix()
{
    return String("$aws/things/") + deviceConfig.awsThingName + "/jobs/";
}

bool readPendingFirmwareJob(
    String &jobId, String &version, String &result, uint32_t &previousPartitionAddress)
{
    Preferences preferences;
    if (!preferences.begin(OTA_PREFERENCES_NAMESPACE, true))
    {
        return false;
    }
    jobId = preferences.getString("jobId", "");
    version = preferences.getString("version", "");
    result = preferences.getString("result", "");
    previousPartitionAddress = preferences.getUInt("prevAddr", 0);
    preferences.end();
    return jobId.length() > 0;
}

bool savePendingFirmwareJob(const String &jobId, const String &version, uint32_t previousPartitionAddress)
{
    Preferences preferences;
    if (!preferences.begin(OTA_PREFERENCES_NAMESPACE, false))
    {
        return false;
    }
    preferences.remove("result");
    bool saved = preferences.putString("jobId", jobId) > 0
            && preferences.putString("version", version) > 0
            && preferences.putUInt("prevAddr", previousPartitionAddress) > 0
            && preferences.putUInt("attempts", 0) > 0;
    preferences.end();
    return saved;
}

void savePendingFirmwareResult(const String &result)
{
    Preferences preferences;
    if (preferences.begin(OTA_PREFERENCES_NAMESPACE, false))
    {
        preferences.putString("result", result);
        preferences.end();
    }
}

void clearPendingFirmwareJob()
{
    Preferences preferences;
    if (preferences.begin(OTA_PREFERENCES_NAMESPACE, false))
    {
        preferences.clear();
        preferences.end();
    }
    pendingOtaBootStartedAt = 0;
}

const esp_partition_t *findAppPartition(uint32_t address)
{
    esp_partition_iterator_t iterator =
            esp_partition_find(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_ANY, nullptr);
    while (iterator != nullptr)
    {
        const esp_partition_t *partition = esp_partition_get(iterator);
        if (partition != nullptr && partition->address == address)
        {
            static esp_partition_t matchingPartition;
            matchingPartition = *partition;
            esp_partition_iterator_release(iterator);
            return &matchingPartition;
        }
        iterator = esp_partition_next(iterator);
    }
    return nullptr;
}

bool rollbackPendingFirmware(const String &jobId, uint32_t previousPartitionAddress)
{
    const esp_partition_t *previousPartition = findAppPartition(previousPartitionAddress);
    if (previousPartition == nullptr)
    {
        Serial.println("OTA rollback unavailable: previous application partition was not found.");
        return false;
    }
    savePendingFirmwareResult("FAILED");
    esp_err_t error = esp_ota_set_boot_partition(previousPartition);
    if (error != ESP_OK)
    {
        Serial.printf("OTA rollback failed: %s\n", esp_err_to_name(error));
        return false;
    }
    Serial.printf("Rolling back unconfirmed firmware job %s.\n", jobId.c_str());
    delay(500);
    ESP.restart();
    return true;
}

bool publishFirmwareJobUpdate(
    const String &jobId, const char *status, const String &phase, const String &version,
    int downloadPercent = -1, int installPercent = -1)
{
    if (!client.connected() || jobId.length() == 0)
    {
        return false;
    }
    JsonDocument document;
    document["status"] = status;
    document["statusDetails"]["phase"] = phase;
    document["statusDetails"]["firmwareVersion"] = version;
    if (downloadPercent >= 0)
    {
        document["statusDetails"]["downloadPercent"] = String(downloadPercent);
    }
    if (installPercent >= 0)
    {
        document["statusDetails"]["installPercent"] = String(installPercent);
    }
    char payload[384];
    serializeJson(document, payload, sizeof(payload));
    const String topic = firmwareJobsPrefix() + jobId + "/update";
    return client.publish(topic.c_str(), payload);
}

void requestNextFirmwareJob()
{
    String pendingJobId;
    String pendingVersion;
    String pendingResult;
    uint32_t previousPartitionAddress = 0;
    if (!client.connected() || otaExecutionActive
            || readPendingFirmwareJob(
                    pendingJobId, pendingVersion, pendingResult, previousPartitionAddress))
    {
        return;
    }

    JsonDocument request;
    request["clientToken"] = String("flowmeter-") + String(millis());
    char payload[96];
    serializeJson(request, payload, sizeof(payload));
    const String topic = firmwareJobsPrefix() + "start-next";
    if (!client.publish(topic.c_str(), payload))
    {
        Serial.println("Could not request the next AWS IoT firmware job.");
    }
}

bool validFirmwareChecksum(const String &checksum)
{
    if (checksum.length() != 64) return false;
    for (size_t i = 0; i < checksum.length(); i++)
    {
        if (!isxdigit(checksum[i])) return false;
    }
    return true;
}

bool installFirmwareFromUrl(
    const String &jobId, const String &version, const String &url,
    const String &expectedChecksum, uint32_t expectedSize)
{
    if (!url.startsWith("https://") || url.length() > 2048
            || !validFirmwareChecksum(expectedChecksum)
            || expectedSize == 0 || expectedSize > FLOWMETER_MAX_FIRMWARE_BYTES)
    {
        Serial.println("Rejected invalid OTA manifest.");
        return false;
    }

    WiFiClientSecure otaClient;
    otaClient.setCACert(AWS_CERT_CA);
    HTTPClient http;
    http.setTimeout(30000);
    http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
    Serial.printf("Starting firmware download (%lu bytes expected).\n",
            static_cast<unsigned long>(expectedSize));
    if (!http.begin(otaClient, url))
    {
        Serial.println("Could not initialize the HTTPS firmware download.");
        return false;
    }

    int responseCode = http.GET();
    int contentLength = http.getSize();
    Serial.printf("Firmware server response: HTTP %d, content length %d bytes.\n",
            responseCode, contentLength);
    if (responseCode != HTTP_CODE_OK || contentLength <= 0
            || static_cast<uint32_t>(contentLength) != expectedSize
            || static_cast<uint32_t>(contentLength) > FLOWMETER_MAX_FIRMWARE_BYTES)
    {
        Serial.printf("Firmware download rejected (HTTP %d, bytes %d).\n",
                responseCode, contentLength);
        http.end();
        return false;
    }

    if (!Update.begin(static_cast<size_t>(contentLength), U_FLASH))
    {
        Serial.println("Firmware does not fit the active OTA partition.");
        http.end();
        return false;
    }

    mbedtls_sha256_context shaContext;
    mbedtls_sha256_init(&shaContext);
    if (mbedtls_sha256_starts(&shaContext, 0) != 0)
    {
        mbedtls_sha256_free(&shaContext);
        Update.abort();
        http.end();
        return false;
    }

    auto *stream = http.getStreamPtr();
    stream->setTimeout(30000);
    uint8_t buffer[1024];
    uint32_t received = 0;
    unsigned long lastProgressAt = millis();
    unsigned long lastProgressLogAt = lastProgressAt;
    if (!publishFirmwareJobUpdate(jobId, "IN_PROGRESS", "downloading", version, 0, 0))
    {
        Serial.println("Could not report firmware download progress to AWS IoT.");
    }
    bool transferOk = true;
    while (received < expectedSize)
    {
        int available = stream->available();
        if (available > 0)
        {
            size_t chunkSize = min(
                    static_cast<size_t>(available),
                    min(sizeof(buffer), static_cast<size_t>(expectedSize - received)));
            size_t bytesRead = stream->readBytes(buffer, chunkSize);
            if (bytesRead == 0
                    || Update.write(buffer, bytesRead) != bytesRead
                    || mbedtls_sha256_update(&shaContext, buffer, bytesRead) != 0)
            {
                transferOk = false;
                break;
            }
            received += static_cast<uint32_t>(bytesRead);
            lastProgressAt = millis();
        }
        else if (!http.connected() || millis() - lastProgressAt > 180000UL)
        {
            transferOk = false;
            break;
        }
        else
        {
            delay(10);
        }

        if (millis() - lastProgressLogAt >= 10000UL)
        {
            unsigned long progressPercent =
                    static_cast<unsigned long>(received) * 100UL / expectedSize;
            unsigned long installPercent =
                    static_cast<unsigned long>(Update.progress()) * 100UL / expectedSize;
            Serial.printf("Firmware download progress: %lu/%lu bytes (%lu%%).\n",
                    static_cast<unsigned long>(received),
                    static_cast<unsigned long>(expectedSize),
                    progressPercent);
            if (!publishFirmwareJobUpdate(
                        jobId, "IN_PROGRESS", "downloading", version,
                        static_cast<int>(progressPercent), static_cast<int>(installPercent)))
            {
                Serial.println("Could not report firmware download progress to AWS IoT.");
            }
            lastProgressLogAt = millis();
        }
    }

    Serial.printf("Firmware download finished: %lu/%lu bytes; verifying checksum.\n",
            static_cast<unsigned long>(received),
            static_cast<unsigned long>(expectedSize));
    uint8_t digest[32];
    if (!transferOk || received != expectedSize
            || mbedtls_sha256_finish(&shaContext, digest) != 0)
    {
        mbedtls_sha256_free(&shaContext);
        Update.abort();
        http.end();
        Serial.println("Firmware download was interrupted or incomplete.");
        return false;
    }
    mbedtls_sha256_free(&shaContext);

    char actualChecksum[65];
    for (size_t i = 0; i < sizeof(digest); i++)
    {
        snprintf(actualChecksum + (i * 2), 3, "%02x", digest[i]);
    }
    actualChecksum[64] = '\0';
    String normalizedChecksum = expectedChecksum;
    normalizedChecksum.toLowerCase();
    if (normalizedChecksum != actualChecksum)
    {
        Update.abort();
        http.end();
        Serial.println("Firmware checksum did not match the AWS IoT job.");
        return false;
    }

    if (!publishFirmwareJobUpdate(jobId, "IN_PROGRESS", "finalizing", version, 100, 100))
    {
        Serial.println("Could not report firmware finalization progress to AWS IoT.");
    }

    const esp_partition_t *currentPartition = esp_ota_get_running_partition();
    if (currentPartition == nullptr
            || !savePendingFirmwareJob(jobId, version, currentPartition->address))
    {
        Update.abort();
        http.end();
        Serial.println("Could not persist OTA boot confirmation state.");
        return false;
    }
    if (!Update.end() || !Update.isFinished())
    {
        clearPendingFirmwareJob();
        http.end();
        Serial.println("ESP32 rejected the completed firmware image.");
        return false;
    }

    http.end();
    Serial.printf("Firmware %s installed; rebooting to confirm the new image.\n", version.c_str());
    delay(500);
    ESP.restart();
    return true;
}

void failFirmwareJob(const String &jobId, const String &message, const char *status = "FAILED")
{
    Serial.println(message);
    publishFirmwareJobUpdate(jobId, status, message, "");
    otaExecutionActive = false;
}

void confirmPendingFirmwareJob(const String &jobId, const String &result)
{
    String pendingJobId;
    String pendingVersion;
    String pendingResult;
    uint32_t previousPartitionAddress = 0;
    if (!readPendingFirmwareJob(
                pendingJobId, pendingVersion, pendingResult, previousPartitionAddress)
            || pendingJobId != jobId)
    {
        return;
    }

    if (result == pendingResult && result == "SUCCEEDED")
    {
        esp_err_t error = esp_ota_mark_app_valid_cancel_rollback();
        if (error != ESP_OK)
        {
            Serial.printf("OTA bootloader confirmation was unavailable: %s\n", esp_err_to_name(error));
        }
    }
    clearPendingFirmwareJob();
    otaExecutionActive = false;
    requestNextFirmwareJob();
}

void publishPendingFirmwareResult()
{
    String jobId;
    String version;
    String result;
    uint32_t previousPartitionAddress = 0;
    if (!readPendingFirmwareJob(jobId, version, result, previousPartitionAddress))
    {
        return;
    }
    if (result != "SUCCEEDED" && result != "FAILED")
    {
        result = version == FLOWMETER_FIRMWARE_VERSION ? "SUCCEEDED" : "FAILED";
        savePendingFirmwareResult(result);
    }

    const String responseTopic = firmwareJobsPrefix() + jobId + "/update/accepted";
    const String rejectedTopic = firmwareJobsPrefix() + jobId + "/update/rejected";
    client.subscribe(responseTopic.c_str());
    client.subscribe(rejectedTopic.c_str());
    publishFirmwareJobUpdate(
            jobId,
            result.c_str(),
            result == "SUCCEEDED" ? "boot-confirmed" : "rolled-back",
            version);
}

void handleFirmwareJobMessage(const char *topic, const char *message)
{
    const String topicValue(topic);
    const String prefix = firmwareJobsPrefix();
    if (topicValue == prefix + "notify-next")
    {
        requestNextFirmwareJob();
        return;
    }

    String pendingJobId;
    String pendingVersion;
    String pendingResult;
    uint32_t previousPartitionAddress = 0;
    if (readPendingFirmwareJob(
                pendingJobId, pendingVersion, pendingResult, previousPartitionAddress))
    {
        const String acceptedTopic = prefix + pendingJobId + "/update/accepted";
        const String rejectedTopic = prefix + pendingJobId + "/update/rejected";
        if (topicValue == acceptedTopic)
        {
            confirmPendingFirmwareJob(pendingJobId, pendingResult);
            return;
        }
        if (topicValue == rejectedTopic)
        {
            JsonDocument response;
            if (deserializeJson(response, message) == DeserializationError::Ok
                    && response["executionState"]["status"].as<String>() == pendingResult)
            {
                confirmPendingFirmwareJob(pendingJobId, pendingResult);
            }
            else
            {
                Serial.println("AWS IoT rejected the firmware result update; it will be retried.");
            }
            return;
        }
    }

    const String startAcceptedTopic = prefix + "start-next/accepted";
    const String startRejectedTopic = prefix + "start-next/rejected";
    if (topicValue == startRejectedTopic)
    {
        otaExecutionActive = false;
        Serial.println("AWS IoT rejected the request for the next firmware job.");
        return;
    }
    if (topicValue != startAcceptedTopic)
    {
        return;
    }

    JsonDocument response;
    if (deserializeJson(response, message) != DeserializationError::Ok)
    {
        otaExecutionActive = false;
        Serial.println("Could not parse AWS IoT firmware job response.");
        return;
    }
    JsonObject execution = response["execution"].as<JsonObject>();
    if (execution.isNull())
    {
        otaExecutionActive = false;
        return;
    }

    String jobId = execution["jobId"] | "";
    String targetThingName = execution["thingName"] | "";
    JsonObject jobDocument = execution["jobDocument"].as<JsonObject>();
    String version = jobDocument["firmwareVersion"] | "";
    String firmwareUrl = jobDocument["firmwareUrl"] | "";
    String checksum = jobDocument["sha256"] | "";
    uint32_t sizeBytes = jobDocument["sizeBytes"] | 0;
    bool targetThingMismatch = targetThingName.length() > 0
        && targetThingName != deviceConfig.awsThingName;
    if (jobId.length() == 0 || targetThingMismatch || version.length() == 0
            || jobDocument.isNull())
    {
        Serial.printf("Firmware job validation failed (jobId=%s, thingName=%s, version=%s, document=%s).\n",
                jobId.length() == 0 ? "<missing>" : jobId.c_str(),
                targetThingName.length() == 0 ? "<omitted>" : targetThingName.c_str(),
                version.length() == 0 ? "<missing>" : version.c_str(),
                jobDocument.isNull() ? "missing" : "present");
        failFirmwareJob(jobId, "Rejected malformed or mismatched firmware job.", "REJECTED");
        return;
    }

    otaExecutionActive = true;
    if (!installFirmwareFromUrl(jobId, version, firmwareUrl, checksum, sizeBytes))
    {
        failFirmwareJob(jobId, "Firmware download or verification failed.");
    }
}
}

void checkFirmwareOtaBoot()
{
    String jobId;
    String version;
    String result;
    uint32_t previousPartitionAddress = 0;
    if (!readPendingFirmwareJob(jobId, version, result, previousPartitionAddress))
    {
        return;
    }

    const esp_partition_t *runningPartition = esp_ota_get_running_partition();
    if (result == "FAILED")
    {
        pendingOtaBootStartedAt = millis();
        return;
    }
    if (version != FLOWMETER_FIRMWARE_VERSION)
    {
        if (runningPartition != nullptr && runningPartition->address != previousPartitionAddress)
        {
            rollbackPendingFirmware(jobId, previousPartitionAddress);
        }
        savePendingFirmwareResult("FAILED");
        pendingOtaBootStartedAt = millis();
        Serial.println("OTA image version did not match its job; reporting failure.");
        return;
    }

    Preferences preferences;
    if (preferences.begin(OTA_PREFERENCES_NAMESPACE, false))
    {
        uint32_t attempts = preferences.getUInt("attempts", 0) + 1;
        preferences.putUInt("attempts", attempts);
        preferences.end();
        if (attempts >= OTA_MAX_BOOT_ATTEMPTS)
        {
            rollbackPendingFirmware(jobId, previousPartitionAddress);
            return;
        }
    }
    pendingOtaBootStartedAt = millis();
}

/**
 * @brief Handles incoming AWS IoT MQTT JSON payloads: supports remote Wi-Fi reset/switch
 *        (`reset_wifi`, `wifi_ssid`/`wifi_password`) and Modbus writes (`min_flow_rate`,
 *        `max_flow_rate`, `flow_range`, `flow_unit`, `volume_unit`, `damping`), then publishes status acks.
 */
void messageHandler(char* topic, byte* payload, unsigned int length)
{
    Serial.println();
    Serial.println("====================================");
    Serial.print("ðŸ“© Incoming Message from AWS Topic: ");
    Serial.println(topic);

    // Convert payload to null-terminated string
    char message[length + 1];
    memcpy(message, payload, length);
    message[length] = '\0';

    if (strncmp(topic, "$aws/things/", 12) == 0)
    {
        handleFirmwareJobMessage(topic, message);
        return;
    }

    // Parse JSON
    JsonDocument doc;
    DeserializationError error = deserializeJson(doc, message);

    if (error)
    {
        Serial.print("âŒ JSON Parse Failed: ");
        Serial.println(error.f_str());

        publishStatus("{\"success\":false,\"error\":\"Invalid JSON\"}");
        return;
    }

    // Check for Remote WiFi Reset Command
    if (doc.containsKey("reset_wifi") && doc["reset_wifi"].as<bool>())
    {
        Serial.println("ðŸ”„ Remote WiFi Reset requested via AWS IoT!");
        publishStatus("{\"status\":\"resetting_wifi\",\"message\":\"ESP32 is clearing WiFi and rebooting into AP mode\"}");
        delay(500);
        resetWifiCredentials();
        delay(500);
        ESP.restart();
        return;
    }

    // Check for Direct Remote WiFi Switch Command
    if (doc.containsKey("wifi_ssid"))
    {
        String newSsid = doc["wifi_ssid"].as<String>();
        String newPass = doc.containsKey("wifi_password") ? doc["wifi_password"].as<String>() : "";
        newSsid.trim();
        if (newSsid.length() > 0)
        {
            addOrUpdateWifiProfile(newSsid, newPass);
            publishStatus("{\"status\":\"wifi_updated\",\"message\":\"ESP32 saved new WiFi credentials and is rebooting\"}");
            delay(500);
            ESP.restart();
            return;
        }
    }

    const char *requestId = doc["requestId"] | "";
    if (doc.containsKey("read_parameters"))
    {
        if (!doc["read_parameters"].is<bool>() || !doc["read_parameters"].as<bool>())
        {
            publishParameterStatus(requestId, false, false, "Invalid parameter read request");
            return;
        }
        bool readSucceeded = readConfigRegisters();
        updateFlowmeterData();
        publishParameterStatus(
            requestId, readSucceeded, readSucceeded,
            readSucceeded ? nullptr : "Could not read all Modbus configuration registers");
        return;
    }

    const bool hasStoreInDynamo = doc.containsKey("storeInDynamo");
    const bool hasStoreInS3 = doc.containsKey("storeInS3");
    if (hasStoreInDynamo || hasStoreInS3)
    {
        if ((hasStoreInDynamo && !doc["storeInDynamo"].is<bool>()) ||
            (hasStoreInS3 && !doc["storeInS3"].is<bool>()))
        {
            publishStatus("{\"success\":false,\"error\":\"Storage settings must be booleans\"}");
            return;
        }

        const bool storeInDynamo = hasStoreInDynamo
            ? doc["storeInDynamo"].as<bool>()
            : deviceConfig.storeInDynamo;
        const bool storeInS3 = hasStoreInS3
            ? doc["storeInS3"].as<bool>()
            : deviceConfig.storeInS3;
        if (storeInS3 && !storeInDynamo)
        {
            publishStatus("{\"success\":false,\"error\":\"S3 archival requires DynamoDB storage\"}");
            return;
        }

        deviceConfig.storeInDynamo = storeInDynamo;
        deviceConfig.storeInS3 = storeInS3;
        saveDeviceConfig();
    }

    // Extract settings if provided
    bool hasFlowUnit   = doc.containsKey("flow_unit");
    bool hasVolumeUnit = doc.containsKey("volume_unit");
    bool hasDamping    = doc.containsKey("damping");
    bool hasFlowRange  = doc.containsKey("flow_range");
    bool hasMinFlow    = doc.containsKey("min_flow_rate") || doc.containsKey("flow_range_high");
    bool hasMaxFlow    = doc.containsKey("max_flow_rate") || doc.containsKey("flow_range_low");

    bool rangeOk = true;
    if (hasMinFlow || hasMaxFlow)
    {
        uint16_t minF = doc.containsKey("min_flow_rate") ? (uint16_t)doc["min_flow_rate"]
                      : (doc.containsKey("flow_range_high") ? (uint16_t)doc["flow_range_high"] : flowData.flowRateRangeHigh);
        uint16_t maxF = doc.containsKey("max_flow_rate") ? (uint16_t)doc["max_flow_rate"]
                      : (doc.containsKey("flow_range_low") ? (uint16_t)doc["flow_range_low"] : flowData.flowRateRangeLow);
        Serial.printf("Writing Min/Max Flow Rate: Reg22(Min)=%u, Reg23(Max)=%u\n", minF, maxF);
        rangeOk = writeFlowMinMax(minF, maxF);
    }
    else if (hasFlowRange)
    {
        uint32_t r = doc["flow_range"];
        Serial.printf("Writing new Flow Rate Range (Reg 22/23): %u\n", r);
        rangeOk = writeFlowRateRange(r);
    }

    if (!hasFlowUnit && !hasVolumeUnit && !hasDamping && !hasFlowRange && !hasMinFlow && !hasMaxFlow)
    {
        if (hasStoreInDynamo || hasStoreInS3)
        {
            char response[128];
            snprintf(response, sizeof(response),
                     "{\"success\":true,\"storeInDynamo\":%s,\"storeInS3\":%s}",
                     deviceConfig.storeInDynamo ? "true" : "false",
                     deviceConfig.storeInS3 ? "true" : "false");
            publishStatus(response);
            return;
        }
        Serial.println("âŒ No valid settings found in payload");
        publishStatus("{\"success\":false,\"error\":\"No valid settings keys found\"}");
        return;
    }

    uint16_t flowUnit   = hasFlowUnit ? (uint16_t)doc["flow_unit"] : flowData.flowUnit;
    uint16_t volumeUnit = hasVolumeUnit ? (uint16_t)doc["volume_unit"] : flowData.volumeUnit;
    uint16_t damping    = hasDamping ? (uint16_t)doc["damping"] : flowData.damping;

    bool ok = true;
    if (hasFlowUnit || hasVolumeUnit || hasDamping)
    {
        Serial.println("Writing new configuration to Modbus...");
        Serial.printf("FlowUnit: %u, VolumeUnit: %u, Damping: %u\n", flowUnit, volumeUnit, damping);
        ok = writeConfiguration(flowUnit, volumeUnit, damping);
    }
    ok = ok && rangeOk;

    delay(50);
    bool configurationRead = readConfigRegisters();
    updateFlowmeterData();

    if (ok)
    {
        Serial.println("Configuration updated successfully!");
        publishParameterStatus(requestId, true, configurationRead);
    }
    else
    {
        Serial.println("âŒ Modbus write failed");
        publishParameterStatus(requestId, false, configurationRead, "Modbus write failed");
    }
    Serial.println("====================================");
}

/** Resolves the AWS endpoint, syncs NTP clock if unset, and opens the TLS MQTT session. */
static bool connectAWS()
{
    if (!deviceConfig.awsIdentityProvisioned)
    {
        return false;
    }

    if (client.connected())
    {
        return true;
    }

    Serial.println();
    Serial.print("Connecting to AWS IoT Core (");
    Serial.print(AWS_IOT_ENDPOINT);
    Serial.println(")...");

    // 1. Test DNS lookup
    IPAddress serverIP;
    if (Network.hostByName(AWS_IOT_ENDPOINT, serverIP))
    {
        Serial.print("ðŸŒ DNS resolved AWS to: ");
        Serial.println(serverIP);
    }
    else
    {
        Serial.println("âŒ DNS lookup failed for AWS endpoint! Retrying with 8.8.8.8...");
    }

    // 3. Ensure system clock is synced for TLS certificate validation
    time_t now = time(nullptr);
    if (now < 1700000000) // Before Nov 2023 (uninitialized clock)
    {
        Serial.println("ðŸ•’ Syncing system clock via NTP for TLS certificate validation...");
        configTime(19800, 0, "pool.ntp.org", "time.google.com"); // UTC+5:30 (India)
        int ntpTries = 0;
        while (time(nullptr) < 1700000000 && ntpTries < 10)
        {
            delay(500);
            ntpTries++;
        }
        now = time(nullptr);
        Serial.printf("ðŸ•’ Current time: %s", ctime(&now));
    }

    // 4. Connect using Thing Name as Client ID
    if (client.connect(deviceConfig.awsThingName.c_str()))
    {
        Serial.println(" âœ… Connected to AWS IoT Core!");

        // Subscribe to settings topic
        const String settingsTopic = deviceTopic(AWS_IOT_SUBSCRIBE_TOPIC);
        client.subscribe(settingsTopic.c_str());
        Serial.print("Subscribed to topic: ");
        Serial.println(settingsTopic);

        const String jobTopic = firmwareJobsPrefix();
        client.subscribe((jobTopic + "notify-next").c_str());
        client.subscribe((jobTopic + "start-next/accepted").c_str());
        client.subscribe((jobTopic + "start-next/rejected").c_str());

        // Publish online status
        publishStatus("{\"status\":\"online\"}");
        publishPendingFirmwareResult();
        requestNextFirmwareJob();
        return true;
    }
    else
    {
        Serial.print(" âŒ Connection failed, rc=");
        Serial.print(client.state());

        char errBuf[128] = {0};
        net.lastError(errBuf, sizeof(errBuf));
        if (strlen(errBuf) > 0)
        {
            Serial.print(" | TLS Error: ");
            Serial.print(errBuf);
        }
        Serial.println();
        return false;
    }
}

/** Loads X.509 credentials onto `WiFiClientSecure`, configures PubSubClient, and connects. */
void initAwsMqtt()
{
    if (!deviceConfig.awsIdentityProvisioned)
    {
        Serial.println("AWS IoT is offline until a device identity is provisioned in NVS.");
        return;
    }

    // Configure secure client with certificates
    net.setCACert(AWS_CERT_CA);
    net.setCertificate(deviceConfig.awsCertificate.c_str());
    net.setPrivateKey(deviceConfig.awsPrivateKey.c_str());
    net.setHandshakeTimeout(30); // 30s timeout for 2G cellular TLS 1.2 handshake

    // Configure PubSubClient
    client.setServer(AWS_IOT_ENDPOINT, 8883);
    client.setCallback(messageHandler);
    client.setBufferSize(4096); // Job responses include a time-limited S3 URL.
    client.setSocketTimeout(30);
    client.setKeepAlive(60);

    connectAWS();
}

#include "GsmManager.h"

/** Returns true when the PubSubClient MQTT session is connected. */
bool isAwsMqttConnected()
{
    return client.connected();
}

/** Pumps the MQTT client loop or attempts non-blocking reconnection every 5 seconds when online. */
void handleAwsMqtt()
{
    if (pendingOtaBootStartedAt != 0
            && millis() - pendingOtaBootStartedAt > OTA_BOOT_CONFIRM_TIMEOUT_MS)
    {
        String jobId;
        String version;
        String result;
        uint32_t previousPartitionAddress = 0;
        if (readPendingFirmwareJob(jobId, version, result, previousPartitionAddress)
                && result != "FAILED" && version == FLOWMETER_FIRMWARE_VERSION)
        {
            rollbackPendingFirmware(jobId, previousPartitionAddress);
        }
    }

    if (!deviceConfig.awsIdentityProvisioned)
    {
        return;
    }

    if (!client.connected())
    {
        unsigned long now = millis();
        if (now - lastReconnectAttempt > 5000)
        {
            lastReconnectAttempt = now;
            if (WiFi.status() == WL_CONNECTED || isGsmConnected())
            {
                connectAWS();
            }
        }
    }
    else
    {
        client.loop();
    }
}

bool publishTelemetrySummary(const TelemetrySummary &summary)
{
    if (!deviceConfig.storeInDynamo)
    {
        return true;
    }

    const String dynamoTopic = deviceConfig.storeInS3 ? "" : dynamoSummaryTopic();
    const char *summaryTopic = deviceConfig.storeInS3
        ? AWS_IOT_SUMMARY_TOPIC
        : dynamoTopic.c_str();
    if (summaryTopic[0] == '\0')
    {
        Serial.println("AWS Basic Ingest storage topic is not configured.");
        return false;
    }
    if (!client.connected())
    {
        return false;
    }

    const bool cellular = isGsmConnected();
    const char *networkType = cellular
        ? "cellular"
        : (WiFi.status() == WL_CONNECTED ? "wifi" : "unknown");
    int signalDbm = -127;
    if (cellular)
    {
        const int signalQuality = getGsmRSSI();
        if (signalQuality >= 0 && signalQuality <= 31)
        {
            signalDbm = -113 + (2 * signalQuality);
        }
    }
    else if (WiFi.status() == WL_CONNECTED)
    {
        signalDbm = WiFi.RSSI();
    }

    char json[512];
    const int length = snprintf(
        json,
        sizeof(json),
        "{\"eventTimeMs\":%llu,\"periodStartMs\":%llu,\"currentFlowRate\":%.3f,\"avgFlowRate\":%.3f,"
        "\"minFlowRate\":%.3f,\"maxFlowRate\":%.3f,\"totalizer\":%.3f,"
        "\"totalizerDelta\":%.3f,\"avgVelocity\":%.3f,\"flowUnit\":%u,"
        "\"volumeUnit\":%u,\"epdAlarm\":%u,\"excitationAlarm\":%u,"
        "\"alarmCount\":%lu,\"sampleCount\":%lu,\"sequence\":%lu,\"dataQuality\":\"%s\","
        "\"networkType\":\"%s\",\"signalDbm\":%d,\"firmwareVersion\":\"%s\"}",
        static_cast<unsigned long long>(summary.eventTimeMs),
        static_cast<unsigned long long>(summary.periodStartMs),
        summary.currentFlowRate,
        summary.averageFlowRate,
        summary.minimumFlowRate,
        summary.maximumFlowRate,
        summary.totalizer,
        summary.totalizerDelta,
        summary.averageVelocity,
        summary.flowUnit,
        summary.volumeUnit,
        summary.epdAlarm,
        summary.excitationAlarm,
        static_cast<unsigned long>(summary.alarmCount),
        static_cast<unsigned long>(summary.sampleCount),
        static_cast<unsigned long>(summary.sequence),
        summary.dataQuality,
        networkType,
        signalDbm,
        FLOWMETER_FIRMWARE_VERSION);

    if (length <= 0 || static_cast<size_t>(length) >= sizeof(json))
    {
        Serial.println("Telemetry summary serialization failed.");
        return false;
    }

    const bool published = client.publish(summaryTopic, json);
    if (!published)
    {
        Serial.println("Telemetry summary publish failed; summary remains buffered in RAM.");
    }
    return published;
}

bool publishAlarmEvent(uint16_t alarmCode, uint16_t alarmValue, uint32_t sequence)
{
#ifndef AWS_IOT_ALARM_TOPIC
    (void)alarmCode;
    (void)alarmValue;
    (void)sequence;
    return false;
#else
    if (!client.connected())
    {
        return false;
    }

    const time_t now = time(nullptr);
    if (now < 1700000000)
    {
        Serial.println("Alarm publish deferred until device time is synchronized.");
        return false;
    }

    char json[192];
    const int length = snprintf(
        json,
        sizeof(json),
        "{\"eventTimeMs\":%llu,\"alarmCode\":%u,\"alarmValue\":%u,\"sequence\":%lu}",
        static_cast<unsigned long long>(now) * 1000ULL,
        alarmCode,
        alarmValue,
        static_cast<unsigned long>(sequence));
    if (length <= 0 || static_cast<size_t>(length) >= sizeof(json))
    {
        Serial.println("Alarm event serialization failed.");
        return false;
    }
    return client.publish(AWS_IOT_ALARM_TOPIC, json);
#endif
}

