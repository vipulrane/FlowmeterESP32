/**
 * @file AwsMqttManager.h
 * @brief AWS IoT Core TLS MQTT client, shadow/command subscriber, and telemetry publisher.
 *
 * Synchronizes NTP time for X.509 certificate verification, maintains the MQTT connection
 * over Wi-Fi or SIM800L GSM fallback, publishes 1 Hz telemetry JSON, and handles remote
 * Wi-Fi and Modbus configuration commands.
 */
#ifndef AWS_MQTT_MANAGER_H
#define AWS_MQTT_MANAGER_H

#include <Arduino.h>

/** Configures TLS certificates, NTP clock sync, and the AWS IoT MQTT endpoint/callback. */
void initAwsMqtt();

/** Maintains the active MQTT session and triggers automatic reconnection when disconnected. */
void handleAwsMqtt();

/** Serializes current flowmeter telemetry and metadata to JSON and publishes to AWS IoT. */
void publishTelemetry();

/** Returns true if the MQTT client currently holds an active session with AWS IoT Core. */
bool isAwsMqttConnected();

#endif
