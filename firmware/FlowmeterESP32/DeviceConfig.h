/**
 * @file DeviceConfig.h
 * @brief Persistent NVS configuration storage for device identity, Modbus, and Wi-Fi profiles.
 *
 * Manages the `dev_cfg` Preferences namespace on ESP32 flash, storing up to
 * MAX_WIFI_PROFILES (3) saved Wi-Fi networks, device/customer IDs, and Modbus defaults.
 */
#ifndef DEVICE_CONFIG_H
#define DEVICE_CONFIG_H

#include <Arduino.h>

#define MAX_WIFI_PROFILES 3

/** Single stored Wi-Fi network credential pair saved in NVS. */
struct WifiProfile {
    String ssid;
    String password;
};

/** Runtime and persisted device settings loaded at boot from NVS. */
struct DeviceConfiguration {
    String deviceId;      ///< Unique device identifier (auto-derived from MAC if unset)
    String awsThingName;  ///< Persistent AWS IoT identity, retained independently of OTA app images
    String awsCertificate;
    String awsPrivateKey;
    String setupApPassword;
    bool awsIdentityProvisioned = false;
    String customerId;    ///< Customer/site code used for grouping in cloud telemetry
    String meterModel;    ///< Flowmeter hardware model string
    uint8_t modbusSlaveId;
    uint32_t modbusBaud;
    uint16_t flowUnit;
    uint16_t volumeUnit;
    uint16_t damping;
    bool storeInDynamo;
    bool storeInS3;
    String wifiSsid;      ///< Primary/last active Wi-Fi SSID
    String wifiPassword;
    WifiProfile wifiProfiles[MAX_WIFI_PROFILES]; ///< Rotating list of up to 3 saved Wi-Fi networks
};

extern DeviceConfiguration deviceConfig;

/** Loads saved configuration from NVS or seeds factory defaults on first boot. */
void initDeviceConfig();

/** Persists the current in-memory `deviceConfig` struct to NVS flash. */
void saveDeviceConfig();

/** Restores factory defaults in NVS (device metadata, Modbus settings, and Wi-Fi list). */
void resetDeviceConfigToDefaults();

/** Adds a new Wi-Fi profile or updates an existing SSID's password (FIFO eviction at max capacity). */
void addOrUpdateWifiProfile(const String& ssid, const String& password);

/** Erases all stored Wi-Fi credentials from NVS and sets `wifi_cleared` so defaults are not re-seeded. */
void clearAllWifiProfiles();

/** Serializes non-sensitive device configuration fields to a compact JSON string. */
String getDeviceConfigJson();

/** Parses a JSON configuration payload (from serial/MQTT provisioning) and saves changes to NVS. */
bool applyDeviceConfigFromJson(const String& jsonStr);

#endif
