/**
 * @file AwsMqttManager.cpp
 * @brief Mutual-TLS AWS IoT Core MQTT client for telemetry publishing and remote configuration.
 *
 * Uses device X.509 certificates from `Secrets.h`, syncs system time via NTP for TLS validation,
 * subscribes to settings/Wi-Fi commands, and publishes telemetry JSON every second.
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

static WiFiClientSecure net;
static PubSubClient client(net);

static unsigned long lastReconnectAttempt = 0;

#include "WifiManager.h"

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

    Serial.print("Payload: ");
    Serial.println(message);

    // Parse JSON
    JsonDocument doc;
    DeserializationError error = deserializeJson(doc, message);

    if (error)
    {
        Serial.print("âŒ JSON Parse Failed: ");
        Serial.println(error.f_str());

        client.publish(AWS_IOT_STATUS_TOPIC, "{\"success\":false,\"error\":\"Invalid JSON\"}");
        return;
    }

    // Check for Remote WiFi Reset Command
    if (doc.containsKey("reset_wifi") && doc["reset_wifi"].as<bool>())
    {
        Serial.println("ðŸ”„ Remote WiFi Reset requested via AWS IoT!");
        client.publish(AWS_IOT_STATUS_TOPIC, "{\"status\":\"resetting_wifi\",\"message\":\"ESP32 is clearing WiFi and rebooting into AP mode\"}");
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
            Serial.printf("📶 Remote WiFi Switch requested -> SSID: %s\n", newSsid.c_str());
            addOrUpdateWifiProfile(newSsid, newPass);
            client.publish(AWS_IOT_STATUS_TOPIC, "{\"status\":\"wifi_updated\",\"message\":\"ESP32 saved new WiFi credentials and is rebooting\"}");
            delay(500);
            ESP.restart();
            return;
        }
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
        Serial.println("âŒ No valid settings found in payload");
        client.publish(AWS_IOT_STATUS_TOPIC, "{\"success\":false,\"error\":\"No valid settings keys found\"}");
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
    readConfigRegisters();
    updateFlowmeterData();

    if (ok)
    {
        Serial.println("Configuration updated successfully!");
        char response[256];
        snprintf(response, sizeof(response),
                 "{\"success\":true,\"flow_unit\":%u,\"volume_unit\":%u,\"damping\":%u,"
                 "\"min_flow_rate\":%u,\"max_flow_rate\":%u,\"flow_range_high\":%u,\"flow_range_low\":%u}",
                 flowData.flowUnit, flowData.volumeUnit, flowData.damping,
                 flowData.flowRateRangeHigh, flowData.flowRateRangeLow,
                 flowData.flowRateRangeHigh, flowData.flowRateRangeLow);
        client.publish(AWS_IOT_STATUS_TOPIC, response);
    }
    else
    {
        Serial.println("âŒ Modbus write failed");
        client.publish(AWS_IOT_STATUS_TOPIC, "{\"success\":false,\"error\":\"Modbus write failed\"}");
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
        client.subscribe(AWS_IOT_SUBSCRIBE_TOPIC);
        Serial.print("Subscribed to topic: ");
        Serial.println(AWS_IOT_SUBSCRIBE_TOPIC);

        // Publish online status
        client.publish(AWS_IOT_STATUS_TOPIC, "{\"status\":\"online\",\"device\":\"ESP32_Flowmeter\"}");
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

/** Serializes live flowmeter measurements, alarms, and device metadata to `AWS_IOT_PUBLISH_TOPIC`. */
void publishTelemetry()
{
    if (!client.connected())
    {
        return;
    }

    char json[560];
    snprintf(
        json,
        sizeof(json),
        "{\"deviceId\":\"%s\","
        "\"customerId\":\"%s\","
        "\"model\":\"%s\","
        "\"flow_rate\":%.3f,"
        "\"totalizer\":%.3f,"
        "\"totalizer_reverse\":%.3f,"
        "\"totalizer_net\":%.3f,"
        "\"velocity\":%.3f,"
        "\"flow_ratio\":%.2f,"
        "\"min_flow_rate\":%u,"
        "\"max_flow_rate\":%u,"
        "\"flow_range\":%u,"
        "\"flow_range_high\":%u,"
        "\"flow_range_low\":%u,"
        "\"epd_value\":%u,"
        "\"epd_alarm\":%u,"
        "\"exc_alarm\":%u,"
        "\"flow_unit\":%u,"
        "\"volume_unit\":%u,"
        "\"damping\":%u}",
        deviceConfig.deviceId.c_str(),
        deviceConfig.customerId.c_str(),
        deviceConfig.meterModel.c_str(),
        flowData.flowRate,
        flowData.totalizer,
        flowData.reverseTotalizer,
        flowData.netTotalizer,
        flowData.velocity,
        flowData.flowRatio,
        flowData.flowRateRangeHigh,
        flowData.flowRateRangeLow,
        flowData.flowRateRange,
        flowData.flowRateRangeHigh,
        flowData.flowRateRangeLow,
        flowData.epdValue,
        flowData.epdAlarm,
        flowData.excitationAlarm,
        flowData.flowUnit,
        flowData.volumeUnit,
        flowData.damping
    );

    client.publish(AWS_IOT_PUBLISH_TOPIC, json);
    Serial.print("📤 Published Telemetry to AWS [via ");
    Serial.print(WiFi.status() == WL_CONNECTED ? "WiFi" : "Cellular (Airtel)");
    Serial.print("]: ");
    Serial.println(json);
}

