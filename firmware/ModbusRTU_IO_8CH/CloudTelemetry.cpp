#include "CloudTelemetry.h"

#include "AmazonRootCA1.h"
#include "Config.h"

#include <Preferences.h>
#include <PubSubClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <time.h>

#if __has_include("DeviceSecrets.h")
#include "DeviceSecrets.h"
#define MODBUS_IO_HAS_DEVICE_SECRETS 1
#else
#define MODBUS_IO_HAS_DEVICE_SECRETS 0
#endif

namespace
{
WiFiClientSecure tlsClient;
PubSubClient mqttClient(tlsClient);
String wifiSsid;
String wifiPassword;
uint32_t lastWifiConnectAttemptMs = 0;
uint32_t lastMqttConnectAttemptMs = 0;
uint32_t lastPublishAttemptMs = 0;
bool timeSyncRequested = false;

bool loadWifiCredentials()
{
    Preferences preferences;
    if (!preferences.begin("io-cloud", true))
    {
        return false;
    }

    wifiSsid = preferences.getString("ssid", "");
    wifiPassword = preferences.getString("pass", "");
    preferences.end();
    return wifiSsid.length() > 0;
}

bool saveWifiValue(const char *key, const String &value)
{
    Preferences preferences;
    if (!preferences.begin("io-cloud", false))
    {
        return false;
    }

    size_t written = preferences.putString(key, value);
    preferences.end();
    return written == value.length();
}

bool hasValidSystemTime()
{
    return time(nullptr) > 1760000000;
}

void connectMqtt()
{
#if MODBUS_IO_HAS_DEVICE_SECRETS
    if (millis() - lastMqttConnectAttemptMs < 5000)
    {
        return;
    }
    lastMqttConnectAttemptMs = millis();

    if (!hasValidSystemTime())
    {
        if (!timeSyncRequested)
        {
            configTime(0, 0, "pool.ntp.org", "time.nist.gov");
            timeSyncRequested = true;
            Serial.println("Waiting for network time before AWS IoT TLS.");
        }
        return;
    }

    tlsClient.setCACert(AWS_ROOT_CA);
    tlsClient.setCertificate(AWS_DEVICE_CERTIFICATE);
    tlsClient.setPrivateKey(AWS_DEVICE_PRIVATE_KEY);
    if (mqttClient.connect(AWS_IOT_CLIENT_ID))
    {
        Serial.println("AWS IoT connected.");
    }
    else
    {
        Serial.printf("AWS IoT MQTT connect failed, state=%d\n", mqttClient.state());
    }
#endif
}
}

void beginCloudTelemetry()
{
    mqttClient.setServer(AWS_IOT_ENDPOINT, 8883);
    mqttClient.setBufferSize(512);

#if MODBUS_IO_HAS_DEVICE_SECRETS
    Serial.printf("Cloud telemetry device ID: %s\n", AWS_IOT_CLIENT_ID);
#else
    Serial.println("Cloud telemetry disabled: local DeviceSecrets.h is missing.");
#endif

    if (!loadWifiCredentials())
    {
        Serial.println("Wi-Fi credentials not configured. Use WIFISSID and WIFIPASS over USB serial.");
        return;
    }

    WiFi.mode(WIFI_STA);
    WiFi.setSleep(false);
    WiFi.setAutoReconnect(true);
    connectCloudWifi();
}

bool setCloudWifiSsid(const String &ssid)
{
    String value = ssid;
    value.trim();
    if (value.length() == 0 || !saveWifiValue("ssid", value))
    {
        return false;
    }
    wifiSsid = value;
    return true;
}

bool setCloudWifiPassword(const String &password)
{
    if (password.length() > 63 || !saveWifiValue("pass", password))
    {
        return false;
    }
    wifiPassword = password;
    return true;
}

bool connectCloudWifi()
{
    if (wifiSsid.length() == 0)
    {
        Serial.println("Wi-Fi SSID is not configured.");
        return false;
    }

    WiFi.mode(WIFI_STA);
    WiFi.setSleep(false);
    WiFi.begin(wifiSsid.c_str(), wifiPassword.c_str());
    lastWifiConnectAttemptMs = millis();
    Serial.println("Connecting to configured Wi-Fi.");
    return true;
}

void printCloudStatus()
{
    Serial.printf("Cloud network  : Wi-Fi %s, AWS IoT MQTT %s\n",
                  WiFi.status() == WL_CONNECTED ? "connected" : "disconnected",
                  mqttClient.connected() ? "connected" : "disconnected");
}

void handleCloudTelemetry(bool currentValid, uint16_t currentUa)
{
    if (wifiSsid.length() == 0)
    {
        return;
    }

    if (WiFi.status() != WL_CONNECTED)
    {
        if (millis() - lastWifiConnectAttemptMs >= 15000)
        {
            connectCloudWifi();
        }
        return;
    }

#if MODBUS_IO_HAS_DEVICE_SECRETS
    if (!mqttClient.connected())
    {
        connectMqtt();
        return;
    }
    mqttClient.loop();

    if (!currentValid ||
        millis() - lastPublishAttemptMs < AWS_TELEMETRY_PUBLISH_INTERVAL_MS)
    {
        return;
    }
    lastPublishAttemptMs = millis();

    const time_t eventTime = time(nullptr);
    if (eventTime <= 1760000000)
    {
        Serial.println("Telemetry not published: system time is not synchronized.");
        return;
    }

    char payload[256];
    int signalDbm = WiFi.RSSI();
    int length = snprintf(
        payload,
        sizeof(payload),
        "{\"eventTimeMs\":%llu,\"ai8CurrentUa\":%u,\"networkType\":\"wifi\","
        "\"signalDbm\":%d,\"firmwareVersion\":\"%s\","
        "\"dataQuality\":\"single_sample\",\"sampleCount\":1}",
        static_cast<unsigned long long>(eventTime) * 1000ULL,
        currentUa,
        signalDbm,
        MODBUS_IO_FIRMWARE_VERSION);
    if (length <= 0 || static_cast<size_t>(length) >= sizeof(payload))
    {
        Serial.println("Telemetry not published: payload formatting failed.");
        return;
    }

    if (!mqttClient.publish(AWS_IOT_BASIC_INGEST_TOPIC, payload))
    {
        Serial.println("AWS IoT telemetry publish failed.");
    }
    else
    {
        Serial.printf("Published AI8 current: %u uA, Wi-Fi signal: %d dBm\n",
                      currentUa, signalDbm);
    }
#else
    (void)currentValid;
    (void)currentUa;
#endif
}
