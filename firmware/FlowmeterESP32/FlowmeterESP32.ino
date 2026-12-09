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
 *  - Publishes 1 Hz telemetry and receives remote configuration updates via AWS IoT Core TLS MQTT.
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

void setup()
{
    Serial.begin(115200);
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
    // Telemetry Polling (Every 1000ms)
    // ----------------------------------------------------
    static unsigned long lastRead = 0;
    if (millis() - lastRead >= 1000)
    {
        lastRead = millis();

        updateFlowmeterData();
        publishTelemetry();

        Serial.println("----------------------");
        Serial.printf("[%s] Flow Rate : %.3f\n", deviceConfig.deviceId.c_str(), flowData.flowRate);
        Serial.printf("[%s] Totalizer : %.3f\n", deviceConfig.deviceId.c_str(), flowData.totalizer);
        Serial.printf("[%s] Velocity  : %.3f\n", deviceConfig.deviceId.c_str(), flowData.velocity);
        Serial.printf("Units: Flow=%u, Vol=%u, Damping=%u\n", flowData.flowUnit, flowData.volumeUnit, flowData.damping);
    }
}
