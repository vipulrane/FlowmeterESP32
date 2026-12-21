/**
 * @file FlowmeterESP32.ino
 * @brief Main ESP32 firmware entry point for the Aura Smart Flowmeter Gateway.
 *
 * Architecture overview:
 *  - Loads persisted identity, Modbus settings, and up to 3 Wi-Fi profiles from NVS flash.
 *  - Exposes a 115200-baud USB Serial provisioning & barcode command listener.
 *  - Polls an industrial electromagnetic flowmeter over RS-485 Modbus RTU.
 *  - Runs a persistent AP+STA hotspot (`Flowmeter_Setup_AP` @ 192.168.4.1) alongside
 *    priority STA Wi-Fi connection with active WAN reachability probing.
 *  - Automatically fails over to a SIM800L GSM/GPRS cellular modem when Wi-Fi is offline
 *    or lacks upstream internet, and returns to Wi-Fi once recovered.
 *  - Publishes telemetry readings every 10 seconds and receives per-device configuration updates via AWS IoT Core.
 */
#include "ModbusManager.h"
#include "WifiManager.h"
#include "WebServerManager.h"
#include "AwsMqttManager.h"
#include "GsmManager.h"
#include "FlowmeterData.h"
#include "DeviceConfig.h"
#include "SerialCommandManager.h"
#include <WiFi.h>
#include <float.h>
#include <time.h>

namespace
{
struct SummaryAccumulator
{
    bool initialized = false;
    float flowSum = 0.0f;
    float velocitySum = 0.0f;
    float minimumFlow = FLT_MAX;
    float maximumFlow = -FLT_MAX;
    float startingTotalizer = 0.0f;
    uint32_t sampleCount = 0;
    uint32_t alarmCount = 0;
    uint16_t lastEpdAlarm = 0;
    uint16_t lastExcitationAlarm = 0;
    uint64_t periodStartMs = 0;
    uint64_t pendingEventTimeMs = 0;
    uint32_t pendingSequence = 0;
};

SummaryAccumulator summary;
uint32_t nextTelemetrySequence = 1;
uint16_t lastPublishedAlarmCode = 0;

uint16_t currentAlarmCode()
{
    return static_cast<uint16_t>((flowData.epdAlarm ? 1 : 0) | (flowData.excitationAlarm ? 2 : 0));
}

void accumulateReading(uint64_t sampleTimeMs)
{
    if (!summary.initialized)
    {
        summary.initialized = true;
        summary.minimumFlow = flowData.flowRate;
        summary.maximumFlow = flowData.flowRate;
        summary.startingTotalizer = flowData.totalizer;
        summary.periodStartMs = sampleTimeMs;
    }
    else if (summary.periodStartMs == 0 && sampleTimeMs > 0)
    {
        summary.periodStartMs = sampleTimeMs;
    }

    summary.flowSum += flowData.flowRate;
    summary.velocitySum += flowData.velocity;
    summary.minimumFlow = min(summary.minimumFlow, flowData.flowRate);
    summary.maximumFlow = max(summary.maximumFlow, flowData.flowRate);
    summary.sampleCount++;

    const uint16_t alarmCode = currentAlarmCode();
    if (alarmCode != 0)
    {
        summary.alarmCount++;
    }
}

void resetSummary()
{
    summary = SummaryAccumulator();
}

void publishPendingSummary(uint64_t eventTimeMs)
{
    if (!summary.initialized || summary.sampleCount == 0 || eventTimeMs == 0)
    {
        return;
    }
    summary.pendingEventTimeMs = eventTimeMs;
    if (summary.pendingSequence == 0)
    {
        summary.pendingSequence = nextTelemetrySequence++;
    }

    TelemetrySummary payload{
        summary.pendingEventTimeMs,
        summary.periodStartMs,
        flowData.flowRate,
        summary.flowSum / summary.sampleCount,
        summary.minimumFlow,
        summary.maximumFlow,
        flowData.totalizer,
        flowData.totalizer - summary.startingTotalizer,
        summary.velocitySum / summary.sampleCount,
        flowData.flowUnit,
        flowData.volumeUnit,
        flowData.epdAlarm,
        flowData.excitationAlarm,
        summary.alarmCount,
        summary.sampleCount,
        summary.pendingSequence,
        summary.sampleCount == 1 ? "complete" : "buffered"
    };

    if (publishTelemetrySummary(payload))
    {
        resetSummary();
    }
}
}

void setup()
{
    Serial.begin(115200);
    checkFirmwareOtaBoot();
    delay(2000); // Give Serial Monitor time to reconnect

    Serial.println();
    Serial.println("=========================================");
    Serial.println("  AURA FLOWMETER GATEWAY (ESP32)         ");
    Serial.println("  DUAL-MODE: Persistent AP + STA         ");
    Serial.println("  FAILOVER: WiFi (Internet Check) + GSM  ");
    Serial.println("=========================================");

    // 1. Initialize persistent configuration & saved WiFi profiles from NVS Flash
    initDeviceConfig();

    // Configure built-in BOOT button (GPIO 0) for on-demand WiFi rescan / AP focus
    pinMode(0, INPUT_PULLUP);

    // 2. Initialize USB Serial Command Listener (Approach B: Factory Scanner)
    initSerialCommands();

    // 3. Initialize Modbus hardware
    initModbus();
    readConfigRegisters();

    // 4. Always start Persistent Setup Hotspot (192.168.4.1) + try saved WiFi networks
    initWifiManager();

    // 5. Always start Web Server (Dashboard on LAN IP, Setup Portal on 192.168.4.1 & /wifi)
    startWebServer();

    // 6. If WiFi is unavailable or has no internet, try SIM800L GSM fallback
    if (!isWifiInternetAvailable())
    {
        Serial.println("⚠️ WiFi unavailable or no internet! Trying SIM800L Cellular fallback...");
        startGsm();
    }

    // 7. Connect to AWS IoT Core (over whichever connection has internet)
    initAwsMqtt();

    updateFlowmeterData();

    Serial.println("=========================================");
    Serial.println("  FLOWMETER GATEWAY RUNNING");
    Serial.println("  Setup Hotspot: Flowmeter_Setup_AP (192.168.4.1)");
    Serial.println("=========================================");
}

void loop()
{
    // ----------------------------------------------------
    // Physical BOOT Button (GPIO 0): Hold 3s to Force Setup AP Scan
    // ----------------------------------------------------
    static unsigned long bootPressStart = 0;
    if (digitalRead(0) == LOW)
    {
        if (bootPressStart == 0)
        {
            bootPressStart = millis();
        }
        else if (millis() - bootPressStart >= 3000)
        {
            bootPressStart = 0;
            Serial.println("📶 BOOT button held for 3s -> Refreshing WiFi Setup AP...");
            startCaptivePortal();
        }
    }
    else
    {
        bootPressStart = 0;
    }

    // ----------------------------------------------------
    // Approach B: Service Factory USB Barcode Scanner Commands
    // ----------------------------------------------------
    handleSerialCommands();

    // Unified Web Server runs ALWAYS (Setup AP 192.168.4.1 + LAN Dashboard)
    handleWebServer();

    // Mature WiFi Manager (Captive DNS + Real Internet Check + Auto-Reconnect)
    handleWifiManager();

    // MQTT client loop (handles AWS telemetry over WiFi or Cellular)
    handleAwsMqtt();

    // ----------------------------------------------------
    // Smart Network Failover Watchdog (Runs every 10 seconds)
    // Detects BOTH WiFi disconnect AND "WiFi connected without internet"
    // ----------------------------------------------------
    static unsigned long lastNetWatchdog = 0;
    if (millis() - lastNetWatchdog >= 10000)
    {
        lastNetWatchdog = millis();

        bool wifiUsable = isWifiInternetAvailable();

        if (!wifiUsable)
        {
            // WiFi is down OR has no internet! Try GSM every 45s if not connected
            static unsigned long lastGsmAttempt = 0;
            if (!isGsmConnected() && (millis() - lastGsmAttempt >= 45000 || lastGsmAttempt == 0))
            {
                lastGsmAttempt = millis();
                Serial.println("🚨 WiFi offline or no internet! Checking SIM800L Cellular Failover...");
                startGsm();
            }
        }
        else
        {
            // WiFi is UP AND has confirmed internet!
            if (isGsmConnected())
            {
                Serial.println("🎉 WiFi + Internet healthy! Switching back to WiFi and standing down GSM...");
                stopGsm();
            }
        }
    }

    // ----------------------------------------------------
    // Sample and publish telemetry every 10 seconds.
    // ----------------------------------------------------
    static unsigned long lastRead = 0;
    static unsigned long lastSummaryAttempt = 0;
    if (millis() - lastRead >= 10000)
    {
        lastRead = millis();

        updateFlowmeterData();
        const time_t now = time(nullptr);
        const uint64_t sampleTimeMs = now >= 1700000000
                ? static_cast<uint64_t>(now) * 1000ULL
                : 0;
        accumulateReading(sampleTimeMs);

        const uint16_t alarmCode = currentAlarmCode();
        if (alarmCode != lastPublishedAlarmCode || alarmCode != 0)
        {
            const uint32_t alarmSequence = nextTelemetrySequence;
            const uint16_t alarmValue = static_cast<uint16_t>(
                    ((flowData.epdAlarm & 0xFF) << 8) | (flowData.excitationAlarm & 0xFF));
            if (publishAlarmEvent(alarmCode, alarmValue, alarmSequence))
            {
                lastPublishedAlarmCode = alarmCode;
                nextTelemetrySequence++;
            }
        }

        if (millis() - lastSummaryAttempt >= 10000)
        {
            lastSummaryAttempt = millis();
            publishPendingSummary(sampleTimeMs);
        }
    }
}
