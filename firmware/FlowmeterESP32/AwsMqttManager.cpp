/**
 * @file AwsMqttManager.cpp
 * @brief Mutual-TLS AWS IoT Core MQTT client for telemetry publishing and remote configuration.
 *
 * Uses device X.509 certificates from `Secrets.h`, syncs system time via NTP for TLS validation,
 * subscribes to settings/Wi-Fi commands, and publishes 10-second telemetry summaries.
 */
#include "AwsMqttManager.h"
#include "Secrets.h"
#include "FlowmeterData.h"
#include "DeviceConfig.h"
#include "ModbusManager.h"

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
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

#include "WifiManager.h"

static String deviceTopic(const char *baseTopic)
{
#if AWS_IOT_DEVICE_SCOPED_TOPICS
    return String(baseTopic) + "/" + THINGNAME;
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
    if (client.connect(THINGNAME))
    {
        Serial.println(" âœ… Connected to AWS IoT Core!");

        // Subscribe to settings topic
        const String settingsTopic = deviceTopic(AWS_IOT_SUBSCRIBE_TOPIC);
        client.subscribe(settingsTopic.c_str());
        Serial.print("Subscribed to topic: ");
        Serial.println(settingsTopic);

        // Publish online status
        publishStatus("{\"status\":\"online\"}");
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
    // Configure secure client with certificates
    net.setCACert(AWS_CERT_CA);
    net.setCertificate(AWS_CERT_CRT);
    net.setPrivateKey(AWS_CERT_PRIVATE);
    net.setHandshakeTimeout(30); // 30s timeout for 2G cellular TLS 1.2 handshake

    // Configure PubSubClient
    client.setServer(AWS_IOT_ENDPOINT, 8883);
    client.setCallback(messageHandler);
    client.setBufferSize(1024); // Ensure buffer is large enough for JSON payloads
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
        "\"networkType\":\"%s\",\"signalDbm\":%d}",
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
        signalDbm);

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

