/**
 * @file DeviceConfig.cpp
 * @brief Persistent NVS storage (`dev_cfg` namespace) for device identity, Modbus defaults,
 *        and up to three prioritized Wi-Fi profiles.
 */
#include "DeviceConfig.h"
#include "Config.h"
#include <Preferences.h>
#include <ArduinoJson.h>

DeviceConfiguration deviceConfig;
static Preferences prefs;

/**
 * @brief Reads saved Wi-Fi profiles (`w_ssid0..2`) from NVS, migrating legacy single-SSID keys
 *        or seeding slot 0 from Config.h on the very first factory boot.
 */
static void loadWifiProfilesFromPrefs() {
    bool seeded = prefs.getBool("wifi_seeded", false);

    for (int i = 0; i < MAX_WIFI_PROFILES; i++) {
        String kSsid = "w_ssid" + String(i);
        String kPass = "w_pass" + String(i);
        deviceConfig.wifiProfiles[i].ssid = prefs.getString(kSsid.c_str(), "");
        deviceConfig.wifiProfiles[i].password = prefs.getString(kPass.c_str(), "");
    }

    // Backwards compatibility: migrate legacy single wifi_ssid key if w_ssid0 is empty
    if (deviceConfig.wifiProfiles[0].ssid.length() == 0) {
        String legacySsid = prefs.getString("wifi_ssid", "");
        String legacyPass = prefs.getString("wifi_pass", "");
        if (legacySsid.length() > 0) {
            deviceConfig.wifiProfiles[0].ssid = legacySsid;
            deviceConfig.wifiProfiles[0].password = legacyPass;
            prefs.putString("w_ssid0", legacySsid);
            prefs.putString("w_pass0", legacyPass);
            prefs.putBool("wifi_seeded", true);
            seeded = true;
        }
    }

    // First-ever factory boot: seed slot 0 from Config.h
    if (!seeded && String(WIFI_SSID).length() > 0) {
        deviceConfig.wifiProfiles[0].ssid = WIFI_SSID;
        deviceConfig.wifiProfiles[0].password = WIFI_PASSWORD;
        prefs.putString("w_ssid0", WIFI_SSID);
        prefs.putString("w_pass0", WIFI_PASSWORD);
        prefs.putString("wifi_ssid", WIFI_SSID);
        prefs.putString("wifi_pass", WIFI_PASSWORD);
        prefs.putBool("wifi_seeded", true);
    }

    deviceConfig.wifiSsid = deviceConfig.wifiProfiles[0].ssid;
    deviceConfig.wifiPassword = deviceConfig.wifiProfiles[0].password;
}

/** Loads persisted metadata, Modbus settings, and Wi-Fi profiles from NVS at boot. */
void initDeviceConfig() {
    prefs.begin("dev_cfg", false);

    deviceConfig.deviceId = prefs.getString("dev_id", "FM-02");
    deviceConfig.customerId = prefs.getString("cust_id", "1014");
    deviceConfig.meterModel = prefs.getString("model", "Aura MagFlow 500");
    deviceConfig.modbusSlaveId = (uint8_t)prefs.getUChar("slave_id", MODBUS_SLAVE_ID);
    deviceConfig.modbusBaud = prefs.getULong("baud", MODBUS_BAUDRATE);
    deviceConfig.flowUnit = (uint16_t)prefs.getUShort("flow_unit", 2);
    deviceConfig.volumeUnit = (uint16_t)prefs.getUShort("vol_unit", 7);
    deviceConfig.damping = (uint16_t)prefs.getUShort("damping", 0);
    deviceConfig.storeInDynamo = prefs.getBool("store_dynamo", true);
    deviceConfig.storeInS3 = prefs.getBool("store_s3", true);

    loadWifiProfilesFromPrefs();

    prefs.end();

    Serial.println();
    Serial.println("=========================================");
    Serial.println("  LOADED ESP32 DEVICE CONFIGURATION      ");
    Serial.println("=========================================");
    Serial.printf("  Device ID    : %s\n", deviceConfig.deviceId.c_str());
    Serial.printf("  Customer ID  : %s\n", deviceConfig.customerId.c_str());
    Serial.printf("  Meter Model  : %s\n", deviceConfig.meterModel.c_str());
    Serial.printf("  Modbus Slave : %u @ %lu bps\n", deviceConfig.modbusSlaveId, deviceConfig.modbusBaud);
    Serial.printf("  Units        : Flow=%u, Vol=%u, Damping=%u\n", deviceConfig.flowUnit, deviceConfig.volumeUnit, deviceConfig.damping);
    Serial.print("  Saved WiFi   : ");
    bool anyWifi = false;
    for (int i = 0; i < MAX_WIFI_PROFILES; i++) {
        if (deviceConfig.wifiProfiles[i].ssid.length() > 0) {
            if (anyWifi) Serial.print(", ");
            Serial.printf("[%d] %s", i + 1, deviceConfig.wifiProfiles[i].ssid.c_str());
            anyWifi = true;
        }
    }
    if (!anyWifi) Serial.print("(none)");
    Serial.println();
    Serial.println("=========================================");
}

/** Writes the current `deviceConfig` struct back to NVS flash. */
void saveDeviceConfig() {
    prefs.begin("dev_cfg", false);

    prefs.putString("dev_id", deviceConfig.deviceId);
    prefs.putString("cust_id", deviceConfig.customerId);
    prefs.putString("model", deviceConfig.meterModel);
    prefs.putUChar("slave_id", deviceConfig.modbusSlaveId);
    prefs.putULong("baud", deviceConfig.modbusBaud);
    prefs.putUShort("flow_unit", deviceConfig.flowUnit);
    prefs.putUShort("vol_unit", deviceConfig.volumeUnit);
    prefs.putUShort("damping", deviceConfig.damping);
    prefs.putBool("store_dynamo", deviceConfig.storeInDynamo);
    prefs.putBool("store_s3", deviceConfig.storeInS3);

    prefs.putString("wifi_ssid", deviceConfig.wifiSsid);
    prefs.putString("wifi_pass", deviceConfig.wifiPassword);

    for (int i = 0; i < MAX_WIFI_PROFILES; i++) {
        String kSsid = "w_ssid" + String(i);
        String kPass = "w_pass" + String(i);
        prefs.putString(kSsid.c_str(), deviceConfig.wifiProfiles[i].ssid);
        prefs.putString(kPass.c_str(), deviceConfig.wifiProfiles[i].password);
    }

    prefs.end();

    Serial.println("✅ Configuration permanently saved to NVS Flash memory!");
}

/**
 * @brief Inserts or promotes `rawSsid` to Priority #1 (`wifiProfiles[0]`), shifting older
 *        unique SSIDs down and evicting the oldest slot beyond MAX_WIFI_PROFILES.
 */
void addOrUpdateWifiProfile(const String& rawSsid, const String& password) {
    String ssid = rawSsid;
    ssid.trim();
    if (ssid.length() == 0) return;

    WifiProfile updated[MAX_WIFI_PROFILES];
    updated[0].ssid = ssid;
    updated[0].password = password;

    int idx = 1;
    for (int i = 0; i < MAX_WIFI_PROFILES && idx < MAX_WIFI_PROFILES; i++) {
        if (deviceConfig.wifiProfiles[i].ssid.length() > 0 &&
            deviceConfig.wifiProfiles[i].ssid != ssid) {
            updated[idx++] = deviceConfig.wifiProfiles[i];
        }
    }

    for (int i = 0; i < MAX_WIFI_PROFILES; i++) {
        deviceConfig.wifiProfiles[i] = updated[i];
    }
    deviceConfig.wifiSsid = ssid;
    deviceConfig.wifiPassword = password;

    prefs.begin("dev_cfg", false);
    prefs.putBool("wifi_seeded", true);
    prefs.end();

    saveDeviceConfig();
    Serial.printf("📶 WiFi profile saved to Priority #1: %s\n", ssid.c_str());
}

/** Clears all saved Wi-Fi slots while keeping `wifi_seeded=true` so defaults are not re-added. */
void clearAllWifiProfiles() {
    for (int i = 0; i < MAX_WIFI_PROFILES; i++) {
        deviceConfig.wifiProfiles[i].ssid = "";
        deviceConfig.wifiProfiles[i].password = "";
    }
    deviceConfig.wifiSsid = "";
    deviceConfig.wifiPassword = "";

    prefs.begin("dev_cfg", false);
    prefs.putBool("wifi_seeded", true);
    prefs.end();

    saveDeviceConfig();
    Serial.println("🗑️ All stored WiFi profiles cleared!");
}

/** Erases the entire NVS namespace and restores hardcoded factory defaults from Config.h. */
void resetDeviceConfigToDefaults() {
    prefs.begin("dev_cfg", false);
    prefs.clear();
    prefs.end();

    deviceConfig.deviceId = "FM-02";
    deviceConfig.customerId = "1014";
    deviceConfig.meterModel = "Aura MagFlow 500";
    deviceConfig.modbusSlaveId = MODBUS_SLAVE_ID;
    deviceConfig.modbusBaud = MODBUS_BAUDRATE;
    deviceConfig.flowUnit = 2;
    deviceConfig.volumeUnit = 7;
    deviceConfig.damping = 0;
    deviceConfig.storeInDynamo = true;
    deviceConfig.storeInS3 = true;

    for (int i = 0; i < MAX_WIFI_PROFILES; i++) {
        deviceConfig.wifiProfiles[i].ssid = "";
        deviceConfig.wifiProfiles[i].password = "";
    }
    deviceConfig.wifiProfiles[0].ssid = WIFI_SSID;
    deviceConfig.wifiProfiles[0].password = WIFI_PASSWORD;
    deviceConfig.wifiSsid = WIFI_SSID;
    deviceConfig.wifiPassword = WIFI_PASSWORD;

    prefs.begin("dev_cfg", false);
    prefs.putBool("wifi_seeded", true);
    prefs.end();

    saveDeviceConfig();
    Serial.println("⚠️ Configuration reset to factory defaults!");
}

/** Returns device configuration (excluding passwords) serialized as JSON for serial tools. */
String getDeviceConfigJson() {
    JsonDocument doc;
    doc["deviceId"] = deviceConfig.deviceId;
    doc["customerId"] = deviceConfig.customerId;
    doc["meterModel"] = deviceConfig.meterModel;
    doc["slaveId"] = deviceConfig.modbusSlaveId;
    doc["baudRate"] = deviceConfig.modbusBaud;
    doc["flowUnit"] = deviceConfig.flowUnit;
    doc["volumeUnit"] = deviceConfig.volumeUnit;
    doc["damping"] = deviceConfig.damping;
    doc["storeInDynamo"] = deviceConfig.storeInDynamo;
    doc["storeInS3"] = deviceConfig.storeInS3;
    doc["wifiSsid"] = deviceConfig.wifiSsid;

    String output;
    serializeJson(doc, output);
    return output;
}

/** Parses JSON provisioning data and updates/saves matching fields in `deviceConfig`. */
bool applyDeviceConfigFromJson(const String& jsonStr) {
    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, jsonStr);
    if (err) {
        Serial.print("❌ JSON Deserialization error: ");
        Serial.println(err.f_str());
        return false;
    }

    if ((doc.containsKey("storeInDynamo") && !doc["storeInDynamo"].is<bool>()) ||
        (doc.containsKey("storeInS3") && !doc["storeInS3"].is<bool>())) {
        return false;
    }

    if (doc.containsKey("deviceId")) deviceConfig.deviceId = doc["deviceId"].as<String>();
    if (doc.containsKey("customerId")) deviceConfig.customerId = doc["customerId"].as<String>();
    if (doc.containsKey("meterModel")) deviceConfig.meterModel = doc["meterModel"].as<String>();
    if (doc.containsKey("slaveId")) deviceConfig.modbusSlaveId = doc["slaveId"].as<uint8_t>();
    if (doc.containsKey("baudRate")) deviceConfig.modbusBaud = doc["baudRate"].as<uint32_t>();
    if (doc.containsKey("flowUnit")) deviceConfig.flowUnit = doc["flowUnit"].as<uint16_t>();
    if (doc.containsKey("volumeUnit")) deviceConfig.volumeUnit = doc["volumeUnit"].as<uint16_t>();
    if (doc.containsKey("damping")) deviceConfig.damping = doc["damping"].as<uint16_t>();
    bool storeInDynamo = doc.containsKey("storeInDynamo")
        ? doc["storeInDynamo"].as<bool>()
        : deviceConfig.storeInDynamo;
    bool storeInS3 = doc.containsKey("storeInS3")
        ? doc["storeInS3"].as<bool>()
        : deviceConfig.storeInS3;
    if (storeInS3 && !storeInDynamo) {
        return false;
    }
    deviceConfig.storeInDynamo = storeInDynamo;
    deviceConfig.storeInS3 = storeInS3;

    if (doc.containsKey("wifiSsid")) {
        String s = doc["wifiSsid"].as<String>();
        String p = doc.containsKey("wifiPassword") ? doc["wifiPassword"].as<String>() : "";
        addOrUpdateWifiProfile(s, p);
        return true;
    }

    saveDeviceConfig();
    return true;
}
