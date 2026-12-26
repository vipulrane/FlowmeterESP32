#ifndef MODBUS_IO_8CH_CONFIG_H
#define MODBUS_IO_8CH_CONFIG_H

#define MODBUS_IO_FIRMWARE_VERSION "1.0.5"

// This ESP32 bus connects only to the Waveshare analog input module.
#define MODBUS_IO_DEFAULT_SLAVE_ID 2
#define MODBUS_IO_BAUDRATE       9600
#define MODBUS_IO_POLL_INTERVAL_MS 500
#define MODBUS_IO_RESPONSE_TIMEOUT_MS 300
#define AWS_IOT_ENDPOINT "a3g96us3gpnxz1-ats.iot.ap-south-1.amazonaws.com"
#define AWS_IOT_CLIENT_ID "MODBUS-RTU-IO-8CH"
#define AWS_IOT_BASIC_INGEST_TOPIC "$aws/rules/aggavant_flowmeter_summary_dev/esp32/flowmeter/summary"
#define AWS_TELEMETRY_PUBLISH_INTERVAL_MS 60000UL

// ESP32-SIM7670/VER 2.0 UART2 RS-485 interface.
// Use IO15/IO16 so UART0 USB pins GPIO43/44 remain available for Serial Monitor.
#define MODBUS_IO_RX_PIN         15
#define MODBUS_IO_TX_PIN         16

// RS-485 transceiver direction pins.
// The board photo exposes IO41 at the UART header; this is used for DE/RE.
// Join DE and RE together or set them to the same GPIO in the converter firmware.
#define MODBUS_IO_RE_PIN         41
#define MODBUS_IO_DE_PIN         41

// The flowmeter current loop is connected to AI8.
#define FLOW_AI_CHANNEL          7
#define FLOW_AI_RANGE_4_20_MA    3

#endif
