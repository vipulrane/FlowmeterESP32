#ifndef CONFIG_H
#define CONFIG_H

#ifndef FLOWMETER_FIRMWARE_VERSION
#define FLOWMETER_FIRMWARE_VERSION "1.0.5"
#endif

#define FLOWMETER_MAX_FIRMWARE_BYTES 1900000UL
#define TELEMETRY_PUBLISH_INTERVAL_MS 60000UL

// -----------------------------
// Legacy Wi-Fi seed fallback; prefer per-device values in Secrets.h.
// -----------------------------
#define WIFI_SSID ""
#define WIFI_PASSWORD ""

// -----------------------------
// Modbus Configuration
// -----------------------------
#define MODBUS_SLAVE_ID 1
#define MODBUS_BAUDRATE 9600

// -----------------------------
// MAX485 Pins (LILYGO T-Call V1.4)
// -----------------------------
#define MAX485_RE 13
#define MAX485_DE 14

// ESP32 UART2 Pins
#define MODBUS_RX 32
#define MODBUS_TX 33

// -----------------------------
// SIM800L Cellular (LILYGO T-Call V1.4)
// -----------------------------
#define GSM_APN              "airtelgprs.com"
#define GSM_PIN              ""
#define MODEM_RST            5
#define MODEM_PWKEY          4
#define MODEM_POWER_ON       23
#define MODEM_TX             27
#define MODEM_RX             26
#define I2C_SDA              21
#define I2C_SCL              22
#define IP5306_ADDR          0x75
#define IP5306_REG_SYS_CTL0  0x00

#endif