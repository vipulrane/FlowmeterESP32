#ifndef MODBUS_IO_CLOUD_TELEMETRY_H
#define MODBUS_IO_CLOUD_TELEMETRY_H

#include <Arduino.h>

void beginCloudTelemetry();
void handleCloudTelemetry(bool currentValid, uint16_t currentUa);
bool setCloudWifiSsid(const String &ssid);
bool setCloudWifiPassword(const String &password);
bool connectCloudWifi();
void printCloudStatus();

#endif
