/**
 * @file ApiManager.cpp
 * @brief REST API handlers (`/api/data` and `/api/settings`) consumed by the embedded local dashboard.
 */
#include "ApiManager.h"

#include "FlowmeterData.h"

#include "WebServerInstance.h"

#include <ArduinoJson.h>

#include "ModbusManager.h"

/** Returns live flow, totalizer, range, alarm, and unit configuration values as JSON (`GET /api/data`). */
void handleData()
{
    char json[512];

    snprintf(
        json,
        sizeof(json),
        "{\"flow_rate\":%.3f,"
        "\"totalizer\":%.3f,"
        "\"reverse_totalizer\":%.3f,"
        "\"net_totalizer\":%.3f,"
        "\"velocity\":%.3f,"
        "\"flow_ratio\":%.2f,"
        "\"min_flow_rate\":%u,"
        "\"max_flow_rate\":%u,"
        "\"flow_range\":%u,"
        "\"flow_range_high\":%u,"
        "\"flow_range_low\":%u,"
        "\"epd_value\":%u,"
        "\"epd_alarm\":%u,"
        "\"exc_alarm\":%u,"
        "\"flow_unit\":%u,"
        "\"volume_unit\":%u,"
        "\"damping\":%u}",
        flowData.flowRate,
        flowData.totalizer,
        flowData.reverseTotalizer,
        flowData.netTotalizer,
        flowData.velocity,
        flowData.flowRatio,
        flowData.flowRateRangeHigh,
        flowData.flowRateRangeLow,
        flowData.flowRateRange,
        flowData.flowRateRangeHigh,
        flowData.flowRateRangeLow,
        flowData.epdValue,
        flowData.epdAlarm,
        flowData.excitationAlarm,
        flowData.flowUnit,
        flowData.volumeUnit,
        flowData.damping
    );

    Serial.println("HTTP Request /api/data");

    server.sendHeader("Cache-Control","no-store, no-cache, must-revalidate");
    server.sendHeader("Pragma","no-cache");
    server.sendHeader("Expires","-1");

    server.send(200,"application/json",json);
}

/**
 * @brief Parses JSON body from `POST /api/settings`, writes updated range (Reg 22/23) and
 *        configuration registers (Reg 24-26) via Modbus FC16, then refreshes `flowData`.
 */
void handleSettings()
{
    Serial.println("===== SETTINGS API CALLED =====");

    if (!server.hasArg("plain"))
    {
        Serial.println("No JSON");

        server.send(400, "application/json",
                    "{\"success\":false}");

        return;
    }

    JsonDocument doc;

    DeserializationError error =
        deserializeJson(doc, server.arg("plain"));

    if (error)
    {
        Serial.println("JSON Parse Failed");

        server.send(400, "application/json",
                    "{\"success\":false}");

        return;
    }

    if (doc.containsKey("min_flow_rate") || doc.containsKey("max_flow_rate"))
    {
        uint16_t minF = doc.containsKey("min_flow_rate") ? (uint16_t)doc["min_flow_rate"] : flowData.flowRateRangeHigh;
        uint16_t maxF = doc.containsKey("max_flow_rate") ? (uint16_t)doc["max_flow_rate"] : flowData.flowRateRangeLow;
        writeFlowMinMax(minF, maxF);
    }
    else if (doc.containsKey("flow_range"))
    {
        uint32_t range = doc["flow_range"];
        Serial.print("FlowRateRange (Reg 22/23): ");
        Serial.println(range);
        writeFlowRateRange(range);
    }

    uint16_t flowUnit   = doc.containsKey("flow_unit") ? (uint16_t)doc["flow_unit"] : flowData.flowUnit;
    uint16_t volumeUnit = doc.containsKey("volume_unit") ? (uint16_t)doc["volume_unit"] : flowData.volumeUnit;
    uint16_t damping    = doc.containsKey("damping") ? (uint16_t)doc["damping"] : flowData.damping;

    Serial.print("FlowUnit: ");
    Serial.println(flowUnit);

    Serial.print("VolumeUnit: ");
    Serial.println(volumeUnit);

    bool ok = writeConfiguration(flowUnit, volumeUnit, damping);
    Serial.print("Write Configuration Success = ");
    Serial.println(ok);

    delay(50);
    readConfigRegisters();
    updateFlowmeterData();

    Serial.println("Done");

    if (ok)
    {
        server.send(200, "application/json", "{\"success\":true}");
    }
    else
    {
        server.send(500, "application/json", "{\"success\":false,\"error\":\"Modbus write failed\"}");
    }
}