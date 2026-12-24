/**
 * @file DeviceConfig.cpp
 * @brief Persistent NVS storage for device settings, AWS identity, and prioritized Wi-Fi profiles.
 */
#include "DeviceConfig.h"
#include "Config.h"
#include "Secrets.h"
#include <Preferences.h>
#include <ArduinoJson.h>

#ifndef FLOWMETER_SEED_FACTORY_WIFI
#define FLOWMETER_SEED_FACTORY_WIFI 0
#endif

#if FLOWMETER_SEED_FACTORY_WIFI
#ifndef FLOWMETER_FACTORY_WIFI_SSID
#define FLOWMETER_FACTORY_WIFI_SSID WIFI_SSID
#endif
#ifndef FLOWMETER_FACTORY_WIFI_PASSWORD
#define FLOWMETER_FACTORY_WIFI_PASSWORD WIFI_PASSWORD
#endif
#endif

#ifndef FLOWMETER_MIGRATE_COMPILED_IDENTITY
#define FLOWMETER_MIGRATE_COMPILED_IDENTITY 0
#endif

#ifndef FLOWMETER_REPLACE_COMPILED_IDENTITY
#define FLOWMETER_REPLACE_COMPILED_IDENTITY 0
#endif

#if FLOWMETER_MIGRATE_COMPILED_IDENTITY && FLOWMETER_REPLACE_COMPILED_IDENTITY
#error "Choose either identity migration or identity replacement, not both."
#endif

DeviceConfiguration deviceConfig;
static Preferences prefs;

namespace {

const char *DEVICE_IDENTITY_NAMESPACE = "dev_identity";

bool hasAwsDeviceIdentity() {
    return deviceConfig.awsThingName.length() > 0
        && deviceConfig.awsCertificate.length() > 0
        && deviceConfig.awsPrivateKey.length() > 0;
}

bool persistAwsDeviceIdentity(
    const String &thingName,
    const String &certificate,
    const String &privateKey,
    const String &setupApPassword) {
    if (thingName.length() == 0 || certificate.length() == 0 || privateKey.length() == 0) {
        return false;
    }

    Preferences identityPrefs;
    if (!identityPrefs.begin(DEVICE_IDENTITY_NAMESPACE, false)) {
        return false;
    }

    bool stored = identityPrefs.putBool("ready", false) > 0
        && identityPrefs.putString("thing", thingName) > 0
        && identityPrefs.putString("cert", certificate) > 0
        && identityPrefs.putString("privkey", privateKey) > 0
        && (setupApPassword.length() == 0
            || identityPrefs.putString("ap_pass", setupApPassword) > 0);
    if (stored && setupApPassword.length() == 0) {
        identityPrefs.remove("ap_pass");
    }
    if (stored) {
        stored = identityPrefs.getString("thing", "") == thingName
            && identityPrefs.getString("cert", "") == certificate
            && identityPrefs.getString("privkey", "") == privateKey
            && identityPrefs.getString("ap_pass", "") == setupApPassword
            && identityPrefs.putBool("ready", true) > 0;
    }
    if (!stored) {
        identityPrefs.remove("ready");
    }
    identityPrefs.end();
    return stored;
}

void loadAwsDeviceIdentity() {
    Preferences identityPrefs;
    if (identityPrefs.begin(DEVICE_IDENTITY_NAMESPACE, true)) {
        if (identityPrefs.getBool("ready", false)) {
            deviceConfig.awsThingName = identityPrefs.getString("thing", "");
            deviceConfig.awsCertificate = identityPrefs.getString("cert", "");
            deviceConfig.awsPrivateKey = identityPrefs.getString("privkey", "");
            deviceConfig.setupApPassword = identityPrefs.getString("ap_pass", "");
        }
        identityPrefs.end();
    } else {
        Serial.println("Could not open persistent AWS IoT identity storage.");
    }

    if (!hasAwsDeviceIdentity()) {
        deviceConfig.awsThingName = "";
        deviceConfig.awsCertificate = "";
        deviceConfig.awsPrivateKey = "";
        deviceConfig.setupApPassword = "";
    }

#if FLOWMETER_REPLACE_COMPILED_IDENTITY
    const String thingName = THINGNAME;
    const String certificate = AWS_CERT_CRT;
    const String privateKey = AWS_CERT_PRIVATE;
    const String setupApPassword = SETUP_AP_PASSWORD;
    bool compiledIdentityAlreadyStored = hasAwsDeviceIdentity()
        && deviceConfig.awsThingName == thingName
        && deviceConfig.awsCertificate == certificate
        && deviceConfig.awsPrivateKey == privateKey
        && deviceConfig.setupApPassword == setupApPassword;
    if (!compiledIdentityAlreadyStored) {
        bool replacingExistingIdentity = hasAwsDeviceIdentity();
        if (persistAwsDeviceIdentity(thingName, certificate, privateKey, setupApPassword)) {
            deviceConfig.awsThingName = thingName;
            deviceConfig.awsCertificate = certificate;
            deviceConfig.awsPrivateKey = privateKey;
            deviceConfig.setupApPassword = setupApPassword;
            Serial.println(replacingExistingIdentity
                    ? "Replaced AWS IoT identity in persistent NVS."
                    : "Provisioned compiled AWS IoT identity into persistent NVS.");
        } else {
            Serial.println("Could not replace AWS IoT identity in NVS.");
        }
    } else {
        Serial.println("Compiled AWS IoT identity already matches persistent NVS.");
    }
#elif FLOWMETER_MIGRATE_COMPILED_IDENTITY
    if (!hasAwsDeviceIdentity()) {
        const String thingName = THINGNAME;
        const String certificate = AWS_CERT_CRT;
        const String privateKey = AWS_CERT_PRIVATE;
        const String setupApPassword = SETUP_AP_PASSWORD;
        if (persistAwsDeviceIdentity(thingName, certificate, privateKey, setupApPassword)) {
            deviceConfig.awsThingName = thingName;
            deviceConfig.awsCertificate = certificate;
            deviceConfig.awsPrivateKey = privateKey;
            deviceConfig.setupApPassword = setupApPassword;
            Serial.println("Migrated compiled AWS IoT identity into persistent NVS.");
        } else {
            Serial.println("Could not migrate compiled AWS IoT identity into NVS.");
        }
    }
#else
    if (!hasAwsDeviceIdentity()) {
        Serial.println("AWS IoT identity is not provisioned in NVS.");
    }
#endif

    deviceConfig.awsIdentityProvisioned = hasAwsDeviceIdentity();
    if (deviceConfig.awsIdentityProvisioned) {
        Serial.printf("  AWS Thing    : %s\n", deviceConfig.awsThingName.c_str());
    }
}

}

/**
 * @brief Reads saved Wi-Fi profiles (`w_ssid0..2`) from NVS, migrating legacy single-SSID keys
 *        or seeding slot 0 from the per-device factory Wi-Fi settings on first boot.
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

#if FLOWMETER_SEED_FACTORY_WIFI
    // Seed on first boot, or replace the profile during an explicit identity replacement.
    if ((!seeded || FLOWMETER_REPLACE_COMPILED_IDENTITY)
            && String(FLOWMETER_FACTORY_WIFI_SSID).length() > 0) {
        if (FLOWMETER_REPLACE_COMPILED_IDENTITY) {
            for (int i = 1; i < MAX_WIFI_PROFILES; i++) {
                deviceConfig.wifiProfiles[i].ssid = "";
                deviceConfig.wifiProfiles[i].password = "";
                prefs.putString(("w_ssid" + String(i)).c_str(), "");
                prefs.putString(("w_pass" + String(i)).c_str(), "");
            }
        }
        deviceConfig.wifiProfiles[0].ssid = FLOWMETER_FACTORY_WIFI_SSID;
        deviceConfig.wifiProfiles[0].password = FLOWMETER_FACTORY_WIFI_PASSWORD;
        prefs.putString("w_ssid0", FLOWMETER_FACTORY_WIFI_SSID);
        prefs.putString("w_pass0", FLOWMETER_FACTORY_WIFI_PASSWORD);
        prefs.putString("wifi_ssid", FLOWMETER_FACTORY_WIFI_SSID);
        prefs.putString("wifi_pass", FLOWMETER_FACTORY_WIFI_PASSWORD);
        prefs.putBool("wifi_seeded", true);
    }
#endif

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
    loadAwsDeviceIdentity();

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

/** Resets device settings while retaining the separate persistent AWS IoT identity namespace. */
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
    deviceConfig.wifiSsid = "";
    deviceConfig.wifiPassword = "";
#if FLOWMETER_SEED_FACTORY_WIFI
    deviceConfig.wifiProfiles[0].ssid = FLOWMETER_FACTORY_WIFI_SSID;
    deviceConfig.wifiProfiles[0].password = FLOWMETER_FACTORY_WIFI_PASSWORD;
    deviceConfig.wifiSsid = FLOWMETER_FACTORY_WIFI_SSID;
    deviceConfig.wifiPassword = FLOWMETER_FACTORY_WIFI_PASSWORD;
#endif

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
