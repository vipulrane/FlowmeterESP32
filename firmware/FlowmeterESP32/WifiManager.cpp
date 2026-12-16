/**
 * @file WifiManager.cpp
 * @brief Persistent AP+STA Wi-Fi manager, multi-profile priority roaming, WAN health probe,
 *        captive DNS responder, and embedded QR/barcode commissioning portal.
 */
#include "WifiManager.h"
#include "Config.h"
#include "DeviceConfig.h"
#include "FlowmeterData.h"
#include "ModbusManager.h"
#include "AwsMqttManager.h"
#include "GsmManager.h"
#include "Secrets.h"

#include <WiFi.h>
#include <ESPmDNS.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <string.h>

#define AP_SSID "Flowmeter_Setup_AP"
#define DNS_PORT 53

#ifndef SETUP_AP_PASSWORD
#define SETUP_AP_PASSWORD ""
#endif

extern WebServer server;

static DNSServer dnsServer;
static bool apStarted = false;
static bool setupApErrorReported = false;
static bool wifiInternetOk = false;
static uint8_t internetFailCount = 0;

static int cachedNetCount = 0;
static String cachedSsids[20];
static int cachedRssis[20];
static unsigned long lastReconnectCheck = 0;
static unsigned long lastInternetProbe = 0;
static unsigned long lastGsmRecoveryProbe = 0;

/** Performs a blocking 2.4 GHz scan and caches up to 20 SSIDs/RSSIs for portal rendering & fast match. */
static void scanNetworksCached()
{
    Serial.println("🔍 Scanning nearby 2.4 GHz WiFi networks...");
    int n = WiFi.scanNetworks(false, false);
    if (n < 0) n = 0;
    cachedNetCount = (n > 20) ? 20 : n;
    for (int i = 0; i < cachedNetCount; i++) {
        cachedSsids[i] = WiFi.SSID(i);
        cachedRssis[i] = WiFi.RSSI(i);
    }
    WiFi.scanDelete();
    Serial.printf("📶 Found %d WiFi network(s).\n", cachedNetCount);
}

/** Checks real WAN connectivity by opening a short TCP socket to 8.8.8.8:53 or 1.1.1.1:53. */
static bool probeInternetOnce()
{
    if (WiFi.status() != WL_CONNECTED) return false;
    if (isAwsMqttConnected()) return true;

    WiFiClient probe;
    if (probe.connect(IPAddress(8, 8, 8, 8), 53, 1500)) {
        probe.stop();
        return true;
    }
    if (probe.connect(IPAddress(1, 1, 1, 1), 53, 1500)) {
        probe.stop();
        return true;
    }
    return false;
}

/** Starts the setup SoftAP only when a per-device password is configured. */
static void startSetupSoftAP()
{
    if (apStarted) return;
    const size_t passwordLength = strlen(SETUP_AP_PASSWORD);
    if (passwordLength < 8 || passwordLength > 63)
    {
        if (!setupApErrorReported)
        {
            Serial.println("Setup hotspot disabled: configure a unique 8-63 character SETUP_AP_PASSWORD.");
            setupApErrorReported = true;
        }
        return;
    }

    WiFi.mode(WIFI_AP_STA);
    WiFi.setSleep(false);
    WiFi.setAutoReconnect(false);

    IPAddress apIP(192, 168, 4, 1);
    IPAddress netMsk(255, 255, 255, 0);

    WiFi.softAPConfig(apIP, apIP, netMsk);
    if (!WiFi.softAP(AP_SSID, SETUP_AP_PASSWORD))
    {
        Serial.println("Setup hotspot failed to start.");
        return;
    }

    dnsServer.setErrorReplyCode(DNSReplyCode::NoError);
    dnsServer.start(DNS_PORT, "*", apIP);

    apStarted = true;
    Serial.println("========================================");
    Serial.print("📶 Persistent Setup Hotspot Active: ");
    Serial.println(AP_SSID);
    Serial.print("🌐 Setup Portal IP: ");
    Serial.println(WiFi.softAPIP());
    Serial.println("========================================");
}

/** Initializes persistent AP+STA mode and attempts to connect to saved Wi-Fi profiles. */
void initWifiManager()
{
    startSetupSoftAP();
    connectToWiFi();
}

/** Returns true only when STA is associated AND upstream WAN internet probe passed. */
bool isWifiInternetAvailable()
{
    return (WiFi.status() == WL_CONNECTED) && wifiInternetOk;
}

/** Services captive portal DNS queries whenever a phone/laptop is associated to SoftAP. */
void processCaptiveDns()
{
    if (apStarted && WiFi.softAPgetStationNum() > 0) {
        dnsServer.processNextRequest();
    }
}

/** Erases all stored Wi-Fi profiles and drops STA while keeping the setup hotspot active. */
void resetWifiCredentials()
{
    clearAllWifiProfiles();
    wifiInternetOk = false;
    internetFailCount = 0;
    WiFi.disconnect(false);
}

/** Drops STA association on demand, refreshes SSID scan, and leaves SoftAP ready at 192.168.4.1. */
void startCaptivePortal()
{
    startSetupSoftAP();
    if (!apStarted)
    {
        Serial.println("Setup hotspot unavailable; configure SETUP_AP_PASSWORD and rebuild firmware.");
        return;
    }
    WiFi.disconnect(false);
    wifiInternetOk = false;
    scanNetworksCached();
    Serial.println("📶 WiFi disconnected on demand. Connect phone to Flowmeter_Setup_AP -> http://192.168.4.1");
}

/** Connects to one SSID with a 12s timeout, starts mDNS (`flowmeter.local`), and probes internet. */
static bool tryConnectSingleNetwork(const String& ssid, const String& password)
{
    Serial.print("Connecting to WiFi SSID: ");
    Serial.println(ssid);

    WiFi.begin(ssid.c_str(), password.c_str());

    int retry = 0;
    while (WiFi.status() != WL_CONNECTED && retry < 24) {
        delay(500);
        Serial.print(".");
        retry++;
    }
    Serial.println();

    if (WiFi.status() == WL_CONNECTED) {
        Serial.println("✅ WiFi Connected!");
        Serial.print("IP Address: ");
        Serial.println(WiFi.localIP());

        if (!MDNS.begin("flowmeter")) {
            Serial.println("❌ Error starting mDNS");
        } else {
            MDNS.addService("http", "tcp", 80);
            Serial.println("✅ mDNS Started: http://flowmeter.local");
        }

        if (!isGsmConnected()) {
            wifiInternetOk = probeInternetOnce();
            internetFailCount = wifiInternetOk ? 0 : 1;
            Serial.println(wifiInternetOk
                ? "🌐 WiFi Internet Check: ONLINE"
                : "⚠️ WiFi connected, but NO INTERNET detected on this network!");
        } else {
            wifiInternetOk = true;
            internetFailCount = 0;
        }
        return true;
    }

    Serial.printf("⚠️ Failed to connect to %s.\n", ssid.c_str());
    WiFi.disconnect(false);
    return false;
}

/** Scans visible SSIDs and attempts stored NVS profiles (`0 -> 1 -> 2`) in priority order. */
bool connectToWiFi()
{
    startSetupSoftAP();

    bool hasAnySaved = false;
    for (int i = 0; i < MAX_WIFI_PROFILES; i++) {
        if (deviceConfig.wifiProfiles[i].ssid.length() > 0) {
            hasAnySaved = true;
            break;
        }
    }

    scanNetworksCached();

    if (!hasAnySaved) {
        Serial.println(apStarted
            ? "⚠️ No saved WiFi credentials. Use Flowmeter_Setup_AP (192.168.4.1) to configure WiFi."
            : "⚠️ No saved WiFi credentials and setup hotspot unavailable. Configure credentials through USB serial.");
        wifiInternetOk = false;
        return false;
    }

    // Try matching saved WiFi profiles in priority order (0 -> 1 -> 2)
    for (int p = 0; p < MAX_WIFI_PROFILES; p++) {
        const String& savedSsid = deviceConfig.wifiProfiles[p].ssid;
        const String& savedPass = deviceConfig.wifiProfiles[p].password;
        if (savedSsid.length() == 0) continue;

        bool seenInScan = (cachedNetCount == 0); // If scan returned 0, still try slot 0
        for (int s = 0; s < cachedNetCount; s++) {
            if (cachedSsids[s] == savedSsid) {
                seenInScan = true;
                break;
            }
        }

        if (!seenInScan) {
            Serial.printf("ℹ️ Saved WiFi [%d] '%s' is not in range, skipping wait.\n", p + 1, savedSsid.c_str());
            continue;
        }

        if (tryConnectSingleNetwork(savedSsid, savedPass)) {
            return true;
        }
    }

    wifiInternetOk = false;
    return false;
}

/**
 * @brief Runtime Wi-Fi watchdog: checks WAN health every 20s, probes Wi-Fi recovery every 5m
 *        while on GSM failover, and retries saved SSIDs every 45s if no setup client is connected.
 */
void handleWifiManager()
{
    processCaptiveDns();

    unsigned long now = millis();

    if (WiFi.status() == WL_CONNECTED) {
        if (isAwsMqttConnected()) {
            wifiInternetOk = true;
            internetFailCount = 0;
            return;
        }

        // Verify internet connectivity every 20s when GSM is not holding default route
        if (!isGsmConnected() && (now - lastInternetProbe >= 20000)) {
            lastInternetProbe = now;
            if (probeInternetOnce()) {
                if (!wifiInternetOk) {
                    Serial.println("🌐 WiFi Internet restored!");
                }
                wifiInternetOk = true;
                internetFailCount = 0;
            } else {
                internetFailCount++;
                Serial.printf("⚠️ WiFi Internet probe failed (%u/2)\n", internetFailCount);
                if (internetFailCount >= 2) {
                    if (wifiInternetOk) {
                        Serial.println("🚨 WiFi has NO INTERNET! Marking WiFi unusable for failover.");
                    }
                    wifiInternetOk = false;
                }
            }
        }
        else if (isGsmConnected() && !wifiInternetOk && (now - lastGsmRecoveryProbe >= 300000)) {
            // Every 5 minutes, check if WiFi router internet recovered while GSM was active
            lastGsmRecoveryProbe = now;
            Serial.println("🔄 Checking if WiFi internet recovered...");
            stopGsm();
            delay(200);
            if (probeInternetOnce()) {
                Serial.println("🎉 WiFi Internet is back online!");
                wifiInternetOk = true;
                internetFailCount = 0;
            } else {
                Serial.println("⚠️ WiFi still has no internet. Re-enabling GSM failover...");
                wifiInternetOk = false;
            }
        }
    } else {
        wifiInternetOk = false;

        // Retry saved WiFi networks every 45s, ONLY when no technician phone is actively on Setup AP
        if (WiFi.softAPgetStationNum() == 0 && (now - lastReconnectCheck >= 45000)) {
            lastReconnectCheck = now;
            Serial.println("🔄 Periodic check for saved WiFi networks...");
            connectToWiFi();
        }
    }
}

/** Builds the mobile-first setup portal HTML with saved profile management and camera barcode scanner. */
String buildPortalHtml(bool forceScan)
{
    if (forceScan || cachedNetCount == 0) {
        scanNetworksCached();
    }

    String wifiBadgeColor = (WiFi.status() == WL_CONNECTED)
        ? (wifiInternetOk ? "#10b981" : "#f59e0b")
        : "#ef4444";
    String wifiStatusText = (WiFi.status() == WL_CONNECTED)
        ? (wifiInternetOk ? ("Connected + Internet (" + WiFi.SSID() + " / " + WiFi.localIP().toString() + ")")
                          : ("Connected NO INTERNET (" + WiFi.SSID() + ")"))
        : "WiFi Disconnected (Setup AP Active)";

    String savedListHtml = "";
    for (int i = 0; i < MAX_WIFI_PROFILES; i++) {
        if (deviceConfig.wifiProfiles[i].ssid.length() > 0) {
            savedListHtml += "<span class='saved-pill'>" + String(i + 1) + ". " + deviceConfig.wifiProfiles[i].ssid + "</span> ";
        }
    }
    if (savedListHtml.length() == 0) {
        savedListHtml = "<span style='color:#94a3b8;font-size:12px;'>No saved WiFi networks yet</span>";
    }

    String html = R"rawhtml(
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<title>Aura Flowmeter - Setup & WiFi Portal</title>
<style>
  :root {
    --bg-dark: #090e17;
    --card-bg: #131c2e;
    --accent-cyan: #00f2fe;
    --accent-blue: #0284c7;
    --accent-emerald: #10b981;
    --text-main: #f8fafc;
    --text-muted: #94a3b8;
    --border: #22324e;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
  body { background: var(--bg-dark); color: var(--text-main); min-height: 100vh; padding: 16px; display: flex; justify-content: center; }
  .container { width: 100%; max-width: 480px; }
  .header { text-align: center; margin-bottom: 18px; padding-top: 8px; }
  .logo { font-size: 30px; color: var(--accent-cyan); margin-bottom: 4px; }
  h1 { font-size: 20px; font-weight: 700; color: var(--text-main); }
  .subtitle { font-size: 12px; color: var(--text-muted); margin-top: 2px; }
  .status-banner { margin-top: 10px; padding: 8px 12px; border-radius: 10px; font-size: 12px; font-weight: 600; background: #0b1320; border: 1px solid )rawhtml" + wifiBadgeColor + R"rawhtml(; color: )rawhtml" + wifiBadgeColor + R"rawhtml(; }
  .saved-pill { display: inline-block; padding: 3px 8px; border-radius: 6px; font-size: 11px; background: rgba(56,189,248,0.12); border: 1px solid rgba(56,189,248,0.3); color: #38bdf8; margin: 3px 2px; }

  .card { background: var(--card-bg); border: 1px solid var(--border); border-radius: 14px; padding: 18px; margin-bottom: 16px; box-shadow: 0 10px 25px rgba(0,0,0,0.4); }
  .card-title { font-size: 14px; font-weight: 700; color: var(--accent-cyan); text-transform: uppercase; letter-spacing: 0.6px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: center; }
  .form-group { margin-bottom: 14px; }
  label { display: block; font-size: 12px; font-weight: 600; color: var(--text-muted); margin-bottom: 6px; }
  .input-with-action, .input-with-scan { display: flex; gap: 8px; }
  .input-with-action input, .input-with-scan input { flex: 1; }
  input[type="text"], input[type="password"], input[type="number"], select {
    width: 100%; padding: 12px; border-radius: 8px; border: 1px solid var(--border); background: #0b1320; color: var(--text-main); font-size: 14px; outline: none;
  }
  input:focus, select:focus { border-color: var(--accent-cyan); }
  .btn-scan-cam, .btn-scan {
    background: linear-gradient(135deg, #0284c7, #00f2fe); color: #0b1320; font-weight: 700; border: none; padding: 0 14px; border-radius: 8px; cursor: pointer; font-size: 12px; white-space: nowrap;
  }
  .btn-small { background: #1e293b; color: #38bdf8; border: 1px solid #334155; padding: 5px 10px; border-radius: 6px; font-size: 11px; font-weight: 600; text-decoration: none; cursor: pointer; }
  .btn-danger { width: 100%; padding: 11px; border-radius: 8px; border: 1px solid #ef4444; background: rgba(239,68,68,0.1); color: #f87171; font-size: 13px; font-weight: 600; cursor: pointer; margin-top: 10px; }
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .btn-submit {
    width: 100%; padding: 14px; border-radius: 10px; border: none; font-size: 15px; font-weight: 700; cursor: pointer;
    background: linear-gradient(135deg, #10b981, #059669); color: white; box-shadow: 0 4px 15px rgba(16, 185, 129, 0.35); margin-top: 10px;
  }
  .modal-overlay { display: none; position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; background: rgba(0,0,0,0.9); z-index: 1000; flex-direction: column; align-items: center; justify-content: center; padding: 16px; }
  .modal-overlay.active { display: flex; }
  .camera-viewfinder { position: relative; width: 100%; max-width: 380px; aspect-ratio: 1; border-radius: 16px; overflow: hidden; background: #000; border: 2px solid var(--accent-cyan); }
  #camera-stream { width: 100%; height: 100%; object-fit: cover; }
  .scanner-reticle { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 70%; height: 40%; border: 2px dashed rgba(0,242,254,0.8); box-shadow: 0 0 0 9999px rgba(0,0,0,0.5); border-radius: 8px; }
  .scan-laser-line { position: absolute; top: 0; left: 0; right: 0; height: 2px; background: #ff0055; animation: scanAnim 2s infinite linear; }
  @keyframes scanAnim { 0% { top: 0%; } 50% { top: 98%; } 100% { top: 0%; } }
  .modal-close-btn { margin-top: 18px; background: #334155; color: white; border: none; padding: 10px 24px; border-radius: 8px; font-size: 14px; cursor: pointer; }
</style>
</head>
<body>
<div class="container">
  <div class="header">
    <div class="logo">⚡</div>
    <h1>AURA FLOWMETER</h1>
    <p class="subtitle">WiFi Networking &amp; Commissioning Portal</p>
    <div class="status-banner">)rawhtml" + wifiStatusText + R"rawhtml(</div>
  </div>

  <form action="/save" method="POST" id="config-form">
    <!-- Card 1: WiFi Network Setup -->
    <div class="card">
      <div class="card-title">
        <span>📶 1. WiFi Connectivity</span>
        <a href="/rescan" class="btn-small">🔄 Rescan WiFi</a>
      </div>

      <div class="form-group">
        <label>Saved Networks (Auto-Detected on Boot)</label>
        <div>)rawhtml" + savedListHtml + R"rawhtml(</div>
      </div>

      <div class="form-group">
        <label for="ssid">Switch / Add 2.4 GHz WiFi Network</label>
        <select name="ssid" id="ssid" onchange="checkManualSsid(this.value)">
)rawhtml";

    if (deviceConfig.wifiSsid.length() > 0) {
        html += "<option value='__keep__' selected>-- Keep Current (" + deviceConfig.wifiSsid + ") --</option>";
    }

    for (int i = 0; i < cachedNetCount; ++i) {
        String ssid = cachedSsids[i];
        int rssi = cachedRssis[i];
        String quality = (rssi > -60) ? "Strong" : (rssi > -75) ? "Medium" : "Weak";
        html += "<option value='" + ssid + "'>" + ssid + " (" + quality + ")</option>";
    }
    html += "<option value='__manual__'>+ Enter SSID Manually...</option>";

    html += R"rawhtml(
        </select>
      </div>

      <div id="manual_box" style="display:none;" class="form-group">
        <label for="manual_ssid">Custom Network SSID (2.4 GHz)</label>
        <input type="text" id="manual_ssid" name="manual_ssid" placeholder="Enter exact WiFi name">
      </div>

      <div class="form-group" id="pass_box">
        <label for="password">WiFi Password (leave blank only if keeping current or open WiFi)</label>
        <input type="password" id="password" name="password" placeholder="Enter WiFi password">
      </div>
    </div>

    <!-- Card 2: Device Identification -->
    <div class="card">
      <div class="card-title"><span>📱 2. Meter Identification</span></div>
      <div class="form-group">
        <label for="dev_id">Device Serial / Telemetry ID</label>
        <div class="input-with-action">
          <input type="text" id="dev_id" name="dev_id" value=")rawhtml" + deviceConfig.deviceId + R"rawhtml(" placeholder="e.g. FM-02" required>
          <button type="button" class="btn-scan-cam" onclick="openCameraScanner('dev_id')">📷 Scan</button>
        </div>
      </div>
      <div class="form-group">
        <label for="cust_id">Client / Customer Account ID</label>
        <div class="input-with-action">
          <input type="text" id="cust_id" name="cust_id" value=")rawhtml" + deviceConfig.customerId + R"rawhtml(" placeholder="e.g. 1014" required>
          <button type="button" class="btn-scan-cam" onclick="openCameraScanner('cust_id')">📷 Scan</button>
        </div>
      </div>
      <div class="form-group">
        <label for="model">Flowmeter Hardware Profile</label>
        <select id="model" name="model">
          <option value="Aura MagFlow 500")rawhtml" + String(deviceConfig.meterModel == "Aura MagFlow 500" ? " selected" : "") + R"rawhtml(>Aura MagFlow 500 (Modbus RTU)</option>
          <option value="Krohne Optiflux 4000")rawhtml" + String(deviceConfig.meterModel == "Krohne Optiflux 4000" ? " selected" : "") + R"rawhtml(>Krohne Optiflux 4000 (Modbus RTU)</option>
          <option value="Siemens MAG 5100W")rawhtml" + String(deviceConfig.meterModel == "Siemens MAG 5100W" ? " selected" : "") + R"rawhtml(>Siemens MAG 5100W (RS485)</option>
        </select>
      </div>
    </div>

    <!-- Card 3: Modbus & Measurement Units -->
    <div class="card">
      <div class="card-title"><span>⚙️ 3. Modbus &amp; Parameters</span></div>
      <div class="grid-2">
        <div class="form-group">
          <label for="slave_id">Modbus Slave ID</label>
          <input type="number" id="slave_id" name="slave_id" min="1" max="247" value=")rawhtml" + String(deviceConfig.modbusSlaveId) + R"rawhtml(">
        </div>
        <div class="form-group">
          <label for="baud">Baud Rate</label>
          <select id="baud" name="baud">
            <option value="9600")rawhtml" + String(deviceConfig.modbusBaud == 9600 ? " selected" : "") + R"rawhtml(>9600</option>
            <option value="19200")rawhtml" + String(deviceConfig.modbusBaud == 19200 ? " selected" : "") + R"rawhtml(>19200</option>
            <option value="38400")rawhtml" + String(deviceConfig.modbusBaud == 38400 ? " selected" : "") + R"rawhtml(>38400</option>
          </select>
        </div>
      </div>

      <div class="grid-2">
        <div class="form-group">
          <label for="flow_unit">Flow Rate Unit (Reg 24)</label>
          <select id="flow_unit" name="flow_unit">
            <option value="0")rawhtml" + String(deviceConfig.flowUnit == 0 ? " selected" : "") + R"rawhtml(>0: L/h</option>
            <option value="1")rawhtml" + String(deviceConfig.flowUnit == 1 ? " selected" : "") + R"rawhtml(>1: L/min</option>
            <option value="2")rawhtml" + String(deviceConfig.flowUnit == 2 ? " selected" : "") + R"rawhtml(>2: L/s</option>
            <option value="3")rawhtml" + String(deviceConfig.flowUnit == 3 ? " selected" : "") + R"rawhtml(>3: m³/h</option>
            <option value="4")rawhtml" + String(deviceConfig.flowUnit == 4 ? " selected" : "") + R"rawhtml(>4: m³/min</option>
            <option value="5")rawhtml" + String(deviceConfig.flowUnit == 5 ? " selected" : "") + R"rawhtml(>5: m³/s</option>
            <option value="6")rawhtml" + String(deviceConfig.flowUnit == 6 ? " selected" : "") + R"rawhtml(>6: kg/h</option>
            <option value="7")rawhtml" + String(deviceConfig.flowUnit == 7 ? " selected" : "") + R"rawhtml(>7: kg/min</option>
            <option value="8")rawhtml" + String(deviceConfig.flowUnit == 8 ? " selected" : "") + R"rawhtml(>8: kg/s</option>
            <option value="9")rawhtml" + String(deviceConfig.flowUnit == 9 ? " selected" : "") + R"rawhtml(>9: t/h</option>
            <option value="10")rawhtml" + String(deviceConfig.flowUnit == 10 ? " selected" : "") + R"rawhtml(>10: t/min</option>
            <option value="11")rawhtml" + String(deviceConfig.flowUnit == 11 ? " selected" : "") + R"rawhtml(>11: t/s</option>
          </select>
        </div>
        <div class="form-group">
          <label for="vol_unit">Volume Unit (Reg 25)</label>
          <select id="vol_unit" name="vol_unit">
            <option value="0")rawhtml" + String(deviceConfig.volumeUnit == 0 ? " selected" : "") + R"rawhtml(>0: 0.001 L</option>
            <option value="1")rawhtml" + String(deviceConfig.volumeUnit == 1 ? " selected" : "") + R"rawhtml(>1: 0.01 L</option>
            <option value="2")rawhtml" + String(deviceConfig.volumeUnit == 2 ? " selected" : "") + R"rawhtml(>2: 0.1 L</option>
            <option value="3")rawhtml" + String(deviceConfig.volumeUnit == 3 ? " selected" : "") + R"rawhtml(>3: 1 L</option>
            <option value="4")rawhtml" + String(deviceConfig.volumeUnit == 4 ? " selected" : "") + R"rawhtml(>4: 0.001 m³</option>
            <option value="5")rawhtml" + String(deviceConfig.volumeUnit == 5 ? " selected" : "") + R"rawhtml(>5: 0.01 m³</option>
            <option value="6")rawhtml" + String(deviceConfig.volumeUnit == 6 ? " selected" : "") + R"rawhtml(>6: 0.1 m³</option>
            <option value="7")rawhtml" + String(deviceConfig.volumeUnit == 7 ? " selected" : "") + R"rawhtml(>7: 1 m³</option>
            <option value="8")rawhtml" + String(deviceConfig.volumeUnit == 8 ? " selected" : "") + R"rawhtml(>8: 1 kg</option>
            <option value="9")rawhtml" + String(deviceConfig.volumeUnit == 9 ? " selected" : "") + R"rawhtml(>9: 1 t</option>
          </select>
        </div>
      </div>

      <div class="grid-2">
        <div class="form-group">
          <label for="min_flow">Min Flow Rate (Reg 22)</label>
          <div class="input-with-scan">
            <input type="number" id="min_flow" name="min_flow" placeholder="e.g. 10" value=")rawhtml" + String(flowData.flowRateRangeHigh) + R"rawhtml(">
            <button type="button" class="btn-scan" onclick="openCameraScanner('min_flow')">📷</button>
          </div>
        </div>
        <div class="form-group">
          <label for="max_flow">Max Flow Rate (Reg 23)</label>
          <div class="input-with-scan">
            <input type="number" id="max_flow" name="max_flow" placeholder="e.g. 200" value=")rawhtml" + String(flowData.flowRateRangeLow) + R"rawhtml(">
            <button type="button" class="btn-scan" onclick="openCameraScanner('max_flow')">📷</button>
          </div>
        </div>
      </div>

      <div class="form-group">
        <label for="damping">Damping Filter (seconds)</label>
        <input type="number" id="damping" name="damping" min="0" max="100" value=")rawhtml" + String(deviceConfig.damping) + R"rawhtml(">
      </div>
    </div>

    <button type="submit" class="btn-submit">✅ Save &amp; Connect Flowmeter</button>
  </form>

  <form action="/reset-wifi" method="POST" onsubmit="return confirm('Forget ALL saved WiFi networks?');">
    <button type="submit" class="btn-danger">🗑️ Forget All Saved WiFi Networks</button>
  </form>
</div>

<!-- Live Camera Barcode Scanner Modal -->
<div class="modal-overlay" id="scanner-modal">
  <div class="camera-viewfinder">
    <video id="camera-stream" playsinline autoplay muted></video>
    <div class="scanner-reticle"><div class="scan-laser-line"></div></div>
  </div>
  <p style="color: #cbd5e1; margin-top: 14px; font-size: 13px; text-align: center;">Align barcode or QR code inside the frame</p>
  <button type="button" class="modal-close-btn" onclick="closeCameraScanner()">Cancel</button>
</div>

<script>
let currentTargetField = null;
let activeStream = null;
let scanInterval = null;

function checkManualSsid(val) {
  document.getElementById('manual_box').style.display = (val === '__manual__') ? 'block' : 'none';
}

function playBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1800, ctx.currentTime);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
  } catch(e) {}
}

async function openCameraScanner(targetFieldId) {
  currentTargetField = document.getElementById(targetFieldId);
  const modal = document.getElementById('scanner-modal');
  const video = document.getElementById('camera-stream');

  try {
    activeStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false
    });
    video.srcObject = activeStream;
    await video.play();
    modal.classList.add('active');

    if ('BarcodeDetector' in window) {
      const barcodeDetector = new BarcodeDetector({
        formats: ['code_128', 'code_39', 'qr_code', 'ean_13', 'data_matrix', 'upc_a']
      });
      scanInterval = setInterval(async () => {
        try {
          const barcodes = await barcodeDetector.detect(video);
          if (barcodes.length > 0) handleBarcodeFound(barcodes[0].rawValue);
        } catch (err) {}
      }, 250);
    }
  } catch (err) {
    alert("Camera access denied or not available: " + err.message);
  }
}

function handleBarcodeFound(decodedValue) {
  playBeep();
  if (navigator.vibrate) navigator.vibrate([80, 40, 80]);
  if (currentTargetField) {
    currentTargetField.value = decodedValue.trim();
    currentTargetField.style.borderColor = "#10b981";
    setTimeout(() => { currentTargetField.style.borderColor = ""; }, 2000);
  }
  closeCameraScanner();
}

function closeCameraScanner() {
  if (scanInterval) clearInterval(scanInterval);
  if (activeStream) {
    activeStream.getTracks().forEach(track => track.stop());
    activeStream = null;
  }
  document.getElementById('scanner-modal').classList.remove('active');
}
</script>
</body>
</html>
)rawhtml";

    return html;
}

/** Processes `POST /save`: updates NVS identity/Wi-Fi profiles and writes Modbus flow parameters. */
void handlePortalSave()
{
    if (server.hasArg("dev_id")) deviceConfig.deviceId = server.arg("dev_id");
    if (server.hasArg("cust_id")) deviceConfig.customerId = server.arg("cust_id");
    if (server.hasArg("model")) deviceConfig.meterModel = server.arg("model");
    if (server.hasArg("slave_id")) deviceConfig.modbusSlaveId = server.arg("slave_id").toInt();
    if (server.hasArg("baud")) deviceConfig.modbusBaud = server.arg("baud").toInt();
    if (server.hasArg("flow_unit")) deviceConfig.flowUnit = server.arg("flow_unit").toInt();
    if (server.hasArg("vol_unit")) deviceConfig.volumeUnit = server.arg("vol_unit").toInt();
    if (server.hasArg("damping")) deviceConfig.damping = server.arg("damping").toInt();
    if (server.hasArg("min_flow") || server.hasArg("max_flow")) {
        uint16_t minF = server.hasArg("min_flow") ? (uint16_t)strtoul(server.arg("min_flow").c_str(), NULL, 10) : flowData.flowRateRangeHigh;
        uint16_t maxF = server.hasArg("max_flow") ? (uint16_t)strtoul(server.arg("max_flow").c_str(), NULL, 10) : flowData.flowRateRangeLow;
        writeFlowMinMax(minF, maxF);
    } else if (server.hasArg("flow_range")) {
        uint32_t fr = strtoul(server.arg("flow_range").c_str(), NULL, 10);
        writeFlowRateRange(fr);
    }
    writeConfiguration(deviceConfig.flowUnit, deviceConfig.volumeUnit, deviceConfig.damping);

    String ssid = server.arg("ssid");
    String pass = server.arg("password");

    if (ssid == "__manual__") {
        ssid = server.arg("manual_ssid");
    }

    if (ssid == "__keep__") {
        saveDeviceConfig();
    } else if (ssid.length() > 0) {
        addOrUpdateWifiProfile(ssid, pass);
    } else {
        saveDeviceConfig();
    }

    String resp = R"rawhtml(
<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Saved</title>
<style>
  body { background: #090e17; color: #f8fafc; display: flex; justify-content: center; align-items: center; min-height: 100vh; font-family: sans-serif; text-align: center; padding: 20px; }
  .box { background: #131c2e; padding: 30px; border-radius: 16px; border: 1px solid #10b981; max-width: 400px; }
  h2 { color: #10b981; margin-bottom: 12px; }
  p { color: #94a3b8; font-size: 14px; line-height: 1.5; }
</style>
</head>
<body>
<div class="box">
  <h2>✅ Saved Successfully!</h2>
  <p>Device <b>)rawhtml" + deviceConfig.deviceId + R"rawhtml(</b> &amp; WiFi <b>)rawhtml" + deviceConfig.wifiSsid + R"rawhtml(</b> saved permanently to ESP32 flash.</p>
  <p style="margin-top:10px;">ESP32 is rebooting and connecting automatically...</p>
</div>
</body>
</html>
)rawhtml";

    server.send(200, "text/html", resp);
    delay(1500);
    ESP.restart();
}
