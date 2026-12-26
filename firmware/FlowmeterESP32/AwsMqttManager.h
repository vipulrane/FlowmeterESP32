/**
 * @file AwsMqttManager.h
 * @brief AWS IoT Core TLS MQTT client, shadow/command subscriber, and telemetry publisher.
 *
 * Synchronizes NTP time for X.509 certificate verification, maintains the MQTT connection
 * over Wi-Fi or SIM800L GSM fallback, publishes 60-second telemetry summaries, and handles remote
 * Wi-Fi and Modbus configuration commands.
 */
#ifndef AWS_MQTT_MANAGER_H
#define AWS_MQTT_MANAGER_H

#include <Arduino.h>
#include "TelemetrySummary.h"

/** Configures TLS certificates, NTP clock sync, and the AWS IoT MQTT endpoint/callback. */
void initAwsMqtt();

/** Checks a pending OTA boot and rolls back an unconfirmed image when possible. */
void checkFirmwareOtaBoot();

/** Maintains the active MQTT session and triggers automatic reconnection when disconnected. */
void handleAwsMqtt();

/** Publishes a bounded telemetry summary through the configured AWS IoT Basic Ingest topic. */
bool publishTelemetrySummary(const TelemetrySummary &summary);

/** Publishes an alarm state change immediately; returns false if it could not be sent. */
bool publishAlarmEvent(uint16_t alarmCode, uint16_t alarmValue, uint32_t sequence);

/** Returns true if the MQTT client currently holds an active session with AWS IoT Core. */
bool isAwsMqttConnected();

#endif
