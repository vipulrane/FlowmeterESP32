/**
 * @file WifiManager.h
 * @brief Persistent AP+STA Wi-Fi manager, multi-profile connector, internet probe, and setup portal.
 *
 * Keeps the `Flowmeter_Setup_AP` configuration hotspot available in AP+STA mode while
 * connecting to up to 3 saved NVS Wi-Fi networks and verifying real upstream internet access.
 */
#ifndef WIFI_MANAGER_H
#define WIFI_MANAGER_H

#include <Arduino.h>

/** Starts persistent AP+STA mode, DNS captive server, and attempts connection to saved profiles. */
void initWifiManager();

/** Scans nearby networks and tries each saved NVS profile in priority order. */
bool connectToWiFi();

/** Periodically verifies internet reachability and retries saved Wi-Fi networks when offline. */
void handleWifiManager();

/** Clears all saved NVS Wi-Fi profiles and disconnects STA while keeping SoftAP active. */
void resetWifiCredentials();

/** Ensures SoftAP + captive DNS are active (used at boot and on `/reset-wifi`). */
void startCaptivePortal();

/** Performs a lightweight TCP probe (8.8.8.8 / 1.1.1.1 port 53) to verify real WAN access. */
bool isWifiInternetAvailable();

/** Renders the responsive HTML Wi-Fi & barcode provisioning portal page. */
String buildPortalHtml(bool forceScan = false);

/** Handles `POST /save` from the setup portal (Wi-Fi credentials, flow range, device identity). */
void handlePortalSave();

/** Processes captive portal DNS requests so setup clients resolve to 192.168.4.1. */
void processCaptiveDns();

#endif
