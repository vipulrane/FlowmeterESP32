/**
 * @file GsmManager.h
 * @brief SIM800L GSM/GPRS cellular modem lifecycle, network registration, and diagnostics.
 *
 * Provides fallback cellular connectivity when Wi-Fi internet is unavailable and
 * exposes TinyGSM status helpers (operator, IMEI, RSSI) for cloud telemetry.
 */
#ifndef GSM_MANAGER_H
#define GSM_MANAGER_H

#include <Arduino.h>

/** Powers on the IP5306 rail (if fitted) and pulses SIM800L PWRKEY/RESET pins to boot the modem. */
void powerOnModem();

/** Powers down the SIM800L radio cleanly via PWRKEY/POWER_ON control pins. */
void powerOffModem();

/** Initializes UART AT communication, waits for cellular registration, and opens the GPRS context. */
bool startGsm();

/** Disconnects GPRS cleanly and powers down the modem when Wi-Fi internet recovers. */
void stopGsm();

/** Returns true if GPRS data connectivity is currently active. */
bool isGsmConnected();

/** Returns the registered cellular carrier/operator name. */
String getGsmOperator();

/** Returns the SIM800L module IMEI string. */
String getGsmIMEI();

/** Returns cellular signal quality in raw AT+CSQ units (0-31, 99 = unknown). */
int getGsmRSSI();

#endif
