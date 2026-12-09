/**
 * @file WebServerManager.cpp
 * @brief Unified HTTP server routing (port 80) serving the Setup Portal on SoftAP IP
 *        (192.168.4.1) and the Local Live Dashboard + REST API on LAN STA IP.
 */
#include "WebServerManager.h"
#include "ApiManager.h"
#include "Dashboard.h"
#include "WebServerInstance.h"
#include "WifiManager.h"

#include <WiFi.h>
#include <WebServer.h>

WebServer server(80);

/** Dispatches `/` dynamically based on whether the client connected via SoftAP or router LAN. */
void handleHome()
{
    server.sendHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    server.sendHeader("Pragma", "no-cache");
    server.sendHeader("Expires", "-1");

    // If accessed via Setup Hotspot (192.168.4.1), open the WiFi & Commissioning Portal.
    // If accessed via Router WiFi (flowmeter.local / LAN IP), open the Live Telemetry Dashboard.
    if (server.client().localIP() == WiFi.softAPIP())
    {
        server.send(200, "text/html", buildPortalHtml(false));
    }
    else
    {
        server.send(200, "text/html", getDashboardHtml());
    }
}

/** Registers all HTTP endpoints, captive portal fallback, and starts listening on port 80. */
void startWebServer()
{
    server.on("/", handleHome);

    server.on("/wifi", []() {
        server.sendHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        server.send(200, "text/html", buildPortalHtml(false));
    });

    server.on("/rescan", []() {
        server.sendHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        server.send(200, "text/html", buildPortalHtml(true));
    });

    server.on("/save", HTTP_POST, handlePortalSave);

    server.on("/api/data", handleData);
    server.on("/api/settings", HTTP_POST, handleSettings);

    server.on("/reset-wifi", []() {
        server.send(200, "text/html",
                    "<html><body style='background:#090e17;color:#f8fafc;font-family:sans-serif;text-align:center;padding:40px;'>"
                    "<h2>📶 WiFi Cleared!</h2><p>Connect to <b>Flowmeter_Setup_AP</b> and open <b>http://192.168.4.1</b></p></body></html>");
        resetWifiCredentials();
        delay(1000);
        ESP.restart();
    });

    // Captive portal redirect for phones connecting to 192.168.4.1
    server.onNotFound([]() {
        if (server.client().localIP() == WiFi.softAPIP()) {
            server.sendHeader("Location", "http://192.168.4.1/", true);
            server.send(302, "text/plain", "");
        } else {
            server.send(404, "text/plain", "Not Found");
        }
    });

    server.begin();
    Serial.println("🌐 Unified Web Server Started (Dashboard on LAN IP + Setup Portal on 192.168.4.1 & /wifi)");
}

/** Services pending HTTP client requests; called every iteration of `loop()`. */
void handleWebServer()
{
    server.handleClient();
}
