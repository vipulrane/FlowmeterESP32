/**
 * @file SerialCommandManager.cpp
 * @brief USB Serial provisioning & barcode command processor (115200 baud).
 *
 * Supports interactive/factory commands (`GET:CONFIG`, `SET:DEVICE_ID:`, `SET:CUSTOMER_ID:`,
 * `SET:MODEL:`, `MIN:`, `MAX:`, `SET:MINMAX:`, `SET:RANGE:`, `SET:CONFIG:`, `CFG:`,
 * `SET:WIFI:<ssid>|<pass>`, `RESET:WIFI`, `RESET:TOTALIZER`, `FACTORY:RESET`, `REBOOT`)
 * as well as direct unprefixed barcode formats (`<min>/<max>`, `<deviceId>/<min>/<max>`,
 * or standalone Device IDs).
 */
#include "SerialCommandManager.h"
#include "DeviceConfig.h"
#include "FlowmeterData.h"
#include "ModbusManager.h"
#include "WifiManager.h"

static String inputBuffer = "";

/** Pre-allocates the serial line buffer and prints startup listener banner. */
void initSerialCommands() {
    inputBuffer.reserve(128);
    Serial.println("â„¹ï¸   Serial Command Listener Active (115200 baud)");
    Serial.println("    Supported: GET:CONFIG, SET:DEVICE_ID:<val>, SET:CUSTOMER_ID:<val>, SET:MODEL:<val>");
}

/** Parses and executes a single newline-terminated command or scanned barcode string. */
void processCommand(String cmd) {
    cmd.trim();
    if (cmd.length() == 0) return;

    Serial.println("\n-----------------------------------------");
    Serial.print(">>> RECEIVED SERIAL COMMAND: ");
    Serial.println(cmd);

    if (cmd.equalsIgnoreCase("GET:CONFIG")) {
        Serial.print("CONFIG:");
        Serial.println(getDeviceConfigJson());
    }
    else if (cmd.startsWith("SET:DEVICE_ID:")) {
        String val = cmd.substring(14);
        val.trim();
        if (val.length() > 0) {
            deviceConfig.deviceId = val;
            saveDeviceConfig();
            Serial.print("OK:DEVICE_ID:");
            Serial.println(val);
        } else {
            Serial.println("ERR:DEVICE_ID_EMPTY");
        }
    }
    else if (cmd.startsWith("SET:CUSTOMER_ID:")) {
        String val = cmd.substring(16);
        val.trim();
        if (val.length() > 0) {
            deviceConfig.customerId = val;
            saveDeviceConfig();
            Serial.print("OK:CUSTOMER_ID:");
            Serial.println(val);
        } else {
            Serial.println("ERR:CUSTOMER_ID_EMPTY");
        }
    }
    else if (cmd.startsWith("SET:MODEL:")) {
        String val = cmd.substring(10);
        val.trim();
        if (val.length() > 0) {
            deviceConfig.meterModel = val;
            saveDeviceConfig();
            Serial.print("OK:MODEL:");
            Serial.println(val);
        } else {
            Serial.println("ERR:MODEL_EMPTY");
        }
    }
    else if (cmd.startsWith("SET:MIN:") || cmd.startsWith("MIN:")) {
        int colonIdx = cmd.lastIndexOf(':');
        uint16_t minVal = (uint16_t)strtoul(cmd.substring(colonIdx + 1).c_str(), NULL, 10);
        if (writeFlowMin(minVal)) {
            Serial.printf("OK:MIN_FLOW:%u:REG22:%u:REG23:%u\n",
                          minVal, flowData.flowRateRangeHigh, flowData.flowRateRangeLow);
        } else {
            Serial.println("ERR:MIN_FLOW_WRITE_FAILED");
        }
    }
    else if (cmd.startsWith("SET:MAX:") || cmd.startsWith("MAX:")) {
        int colonIdx = cmd.lastIndexOf(':');
        uint16_t maxVal = (uint16_t)strtoul(cmd.substring(colonIdx + 1).c_str(), NULL, 10);
        if (writeFlowMax(maxVal)) {
            Serial.printf("OK:MAX_FLOW:%u:REG22:%u:REG23:%u\n",
                          maxVal, flowData.flowRateRangeHigh, flowData.flowRateRangeLow);
        } else {
            Serial.println("ERR:MAX_FLOW_WRITE_FAILED");
        }
    }
    else if (cmd.startsWith("SET:MINMAX:")) {
        // Format: SET:MINMAX:<min>:<max>
        String rest = cmd.substring(11);
        int c = rest.indexOf(':');
        if (c > 0) {
            uint16_t minVal = (uint16_t)strtoul(rest.substring(0, c).c_str(), NULL, 10);
            uint16_t maxVal = (uint16_t)strtoul(rest.substring(c + 1).c_str(), NULL, 10);
            if (writeFlowMinMax(minVal, maxVal)) {
                Serial.printf("OK:MINMAX_FLOW:REG22:%u:REG23:%u\n", minVal, maxVal);
            } else {
                Serial.println("ERR:MINMAX_FLOW_WRITE_FAILED");
            }
        } else {
            Serial.println("ERR:MINMAX_FORMAT_INVALID");
        }
    }
    else if (cmd.startsWith("SET:RANGE:") || cmd.startsWith("SET:FLOW_RANGE:")) {
        int colonIdx = cmd.lastIndexOf(':');
        String valStr = cmd.substring(colonIdx + 1);
        valStr.trim();
        uint32_t rangeVal = strtoul(valStr.c_str(), NULL, 10);
        if (writeFlowRateRange(rangeVal)) {
            Serial.printf("OK:FLOW_RANGE:%u:REG22:%u:REG23:%u\n",
                          rangeVal, (rangeVal >> 16) & 0xFFFF, rangeVal & 0xFFFF);
        } else {
            Serial.println("ERR:FLOW_RANGE_WRITE_FAILED");
        }
    }
    else if (cmd.startsWith("SET:CONFIG:")) {
        String jsonPayload = cmd.substring(11);
        jsonPayload.trim();
        if (applyDeviceConfigFromJson(jsonPayload)) {
            bool mbOk = writeConfiguration(deviceConfig.flowUnit, deviceConfig.volumeUnit, deviceConfig.damping);
            Serial.printf("OK:CONFIG_UPDATED:MODBUS_%s\n", mbOk ? "OK" : "FAILED");
        } else {
            Serial.println("ERR:CONFIG_PARSE_FAILED");
        }
    }
    else if (cmd.startsWith("CFG:") || cmd.startsWith("SET:ALL:")) {
        // Formats: CFG:<deviceId>:<min>:<max> OR CFG:<deviceId>:<range>
        int c1 = cmd.indexOf(':');
        int c2 = cmd.indexOf(':', c1 + 1);
        int c3 = (c2 != -1) ? cmd.indexOf(':', c2 + 1) : -1;
        if (c3 > c2) {
            String devId = cmd.substring(c1 + 1, c2);
            uint16_t minVal = (uint16_t)strtoul(cmd.substring(c2 + 1, c3).c_str(), NULL, 10);
            uint16_t maxVal = (uint16_t)strtoul(cmd.substring(c3 + 1).c_str(), NULL, 10);
            devId.trim();
            if (devId.length() > 0) {
                deviceConfig.deviceId = devId;
                saveDeviceConfig();
            }
            bool rangeOk = writeFlowMinMax(minVal, maxVal);
            Serial.printf("OK:COMBINED_CONFIG:DEVICE_ID:%s:MIN:%u:MAX:%u:REG22:%u:REG23:%u:RANGE_OK:%s\n",
                          devId.c_str(), minVal, maxVal, minVal, maxVal, rangeOk ? "TRUE" : "FALSE");
        } else if (c2 > c1) {
            String devId = cmd.substring(c1 + 1, c2);
            String rangeStr = cmd.substring(c2 + 1);
            devId.trim();
            rangeStr.trim();
            uint32_t rangeVal = strtoul(rangeStr.c_str(), NULL, 10);

            if (devId.length() > 0) {
                deviceConfig.deviceId = devId;
                saveDeviceConfig();
            }
            bool rangeOk = writeFlowRateRange(rangeVal);

            Serial.printf("OK:COMBINED_CONFIG:DEVICE_ID:%s:FLOW_RANGE:%u:REG22:%u:REG23:%u:RANGE_OK:%s\n",
                          devId.c_str(), rangeVal, flowData.flowRateRangeHigh, flowData.flowRateRangeLow, rangeOk ? "TRUE" : "FALSE");
        } else {
            Serial.println("ERR:COMBINED_FORMAT_INVALID");
        }
    }
    else if (cmd.equalsIgnoreCase("RESET:WIFI")) {
        Serial.println("OK:WIFI_RESET_REBOOTING");
        resetWifiCredentials();
        delay(500);
        ESP.restart();
    }
    else if (cmd.startsWith("SET:WIFI:")) {
        // Format: SET:WIFI:<ssid>|<password>
        String body = cmd.substring(9);
        int sepIdx = body.indexOf('|');
        if (sepIdx > 0) {
            String ssid = body.substring(0, sepIdx);
            String pass = body.substring(sepIdx + 1);
            ssid.trim();
            addOrUpdateWifiProfile(ssid, pass);
            Serial.printf("OK:WIFI_UPDATED:%s\n", ssid.c_str());
            delay(500);
            ESP.restart();
        } else {
            Serial.println("ERR:WIFI_FORMAT_USE_PIPE_SSID|PASS");
        }
    }
    else if (cmd.equalsIgnoreCase("RESET:TOTALIZER")) {
        if (resetModbusTotalizer()) {
            Serial.println("OK:TOTALIZER_RESET_SUCCESS");
        } else {
            Serial.println("ERR:TOTALIZER_RESET_FAILED");
        }
    }
    else if (cmd.equalsIgnoreCase("FACTORY:RESET")) {
        resetDeviceConfigToDefaults();
        Serial.println("OK:FACTORY_RESET_DONE");
    }
    else if (cmd.equalsIgnoreCase("REBOOT") || cmd.equalsIgnoreCase("RESTART")) {
        Serial.println("OK:REBOOTING");
        delay(500);
        ESP.restart();
    }
    // Direct Combined Barcode Scan without prefix:
    //   3-part: "<deviceId>/<min>/<max>" (e.g. "139875032890/10/200")
    //   2-part: "<min>/<max>" (e.g. "10/200") or "<deviceId>/<range>" (e.g. "139875032890/200")
    else if (cmd.indexOf('/') != -1 || cmd.indexOf(',') != -1 || cmd.indexOf(';') != -1) {
        char sep = '/';
        if (cmd.indexOf('/') != -1) sep = '/';
        else if (cmd.indexOf(',') != -1) sep = ',';
        else sep = ';';

        int sep1 = cmd.indexOf(sep);
        int sep2 = cmd.indexOf(sep, sep1 + 1);

        if (sep2 != -1) {
            // 3-part: <deviceId>/<min>/<max>
            String devId = cmd.substring(0, sep1);
            uint16_t minVal = (uint16_t)strtoul(cmd.substring(sep1 + 1, sep2).c_str(), NULL, 10);
            uint16_t maxVal = (uint16_t)strtoul(cmd.substring(sep2 + 1).c_str(), NULL, 10);
            devId.trim();

            if (devId.length() > 0) {
                deviceConfig.deviceId = devId;
                saveDeviceConfig();
            }
            bool rangeOk = writeFlowMinMax(minVal, maxVal);
            Serial.printf("OK:COMBINED_CONFIG:DEVICE_ID:%s:MIN:%u:MAX:%u:REG22:%u:REG23:%u:RANGE_OK:%s\n",
                          devId.c_str(), minVal, maxVal, minVal, maxVal, rangeOk ? "TRUE" : "FALSE");
        } else {
            // 2-part: <part1>/<part2>
            String part1 = cmd.substring(0, sep1);
            String part2 = cmd.substring(sep1 + 1);
            part1.trim();
            part2.trim();

            bool part1IsShortNum = (part1.length() > 0 && part1.length() <= 5);
            for (unsigned int i = 0; i < part1.length() && part1IsShortNum; i++) {
                if (!isDigit(part1[i])) part1IsShortNum = false;
            }

            if (part1IsShortNum) {
                uint16_t minVal = (uint16_t)strtoul(part1.c_str(), NULL, 10);
                uint16_t maxVal = (uint16_t)strtoul(part2.c_str(), NULL, 10);
                if (writeFlowMinMax(minVal, maxVal)) {
                    Serial.printf("OK:MINMAX_FLOW:REG22:%u:REG23:%u\n", minVal, maxVal);
                } else {
                    Serial.println("ERR:MINMAX_FLOW_WRITE_FAILED");
                }
            } else {
                uint32_t rangeVal = strtoul(part2.c_str(), NULL, 10);
                if (part1.length() > 0) {
                    deviceConfig.deviceId = part1;
                    saveDeviceConfig();
                }
                bool rangeOk = writeFlowRateRange(rangeVal);
                Serial.printf("OK:COMBINED_CONFIG:DEVICE_ID:%s:FLOW_RANGE:%u:REG22:%u:REG23:%u:RANGE_OK:%s\n",
                              part1.c_str(), rangeVal, flowData.flowRateRangeHigh, flowData.flowRateRangeLow, rangeOk ? "TRUE" : "FALSE");
            }
        }
    }
    // Direct Barcode Scan Heuristic:
    // If a handheld scanner directly types into Serial without prefix:
    // (e.g. "FM-01", "FM-02", "FLM:001", or alphanumeric code between 3 and 24 chars)
    else if (cmd.indexOf(':') == -1 && cmd.length() >= 3 && cmd.length() <= 24) {
        deviceConfig.deviceId = cmd;
        saveDeviceConfig();
        Serial.print("OK:DEVICE_ID_AUTO_DETECTED:");
        Serial.println(cmd);
    }
    else {
        Serial.print("ERR:UNKNOWN_COMMAND:");
        Serial.println(cmd);
    }
    Serial.println("-----------------------------------------");
}

/** Non-blocking character reader invoked in `loop()` to assemble and dispatch serial lines. */
void handleSerialCommands() {
    while (Serial.available()) {
        char c = (char)Serial.read();
        if (c == '\n' || c == '\r') {
            if (inputBuffer.length() > 0) {
                processCommand(inputBuffer);
                inputBuffer = "";
            }
        } else {
            if (inputBuffer.length() < 120) {
                inputBuffer += c;
            }
        }
    }
}
