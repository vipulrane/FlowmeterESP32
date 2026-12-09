# Aura Flowmeter — Barcode & QR Commissioning Guide

This guide explains how to configure flowmeter gateways rapidly using barcodes, QR codes, or USB Serial without editing firmware code for each unit.

---

## Two Zero-Cost Commissioning Methods

| Method | Best Used For | Hardware Needed | How It Works |
| :--- | :--- | :--- | :--- |
| **Method A: Smartphone Camera Portal** | On-site commissioning & Wi-Fi setup | Technician smartphone | Phone joins `Flowmeter_Setup_AP` (`192.168.4.1`), scans barcodes using the browser camera, and submits settings straight to ESP32 NVS + Modbus. |
| **Method B: Web Serial Factory Tool** | Factory bench & batch flashing | PC/laptop + USB barcode scanner | ESP32 plugs into PC via micro-USB (115200 baud). Chrome/Edge sends scanned barcodes and settings over Web Serial via `tools/Factory_Configurator.html`. |

---

## Method A: Field Commissioning via Smartphone Camera

1. **Access the Persistent Setup Hotspot**:
   - The ESP32 runs in dual `AP + STA` mode, so **`Flowmeter_Setup_AP`** (open network, no hotspot password required) stays available at `http://192.168.4.1`.
   - Alternatively, hold the physical **`BOOT` button (`GPIO 0`) for 3 seconds** to trigger an immediate fresh Wi-Fi scan, or open `http://<LAN-IP>/wifi` / `http://flowmeter.local/wifi` when already on LAN.
2. **Open the Setup Portal**:
   - Connect your phone/laptop to `Flowmeter_Setup_AP`.
   - Captive DNS redirects automatically, or open `http://192.168.4.1` in Chrome/Safari.
3. **Scan Barcodes / Enter Parameters**:
   - Select or type a 2.4 GHz Wi-Fi SSID & password (the gateway retains up to **3 prioritized Wi-Fi profiles** in NVS flash).
   - Tap **"📷 Scan"** on the portal to use the device camera (`BarcodeDetector` API on supported mobile browsers) for **Device ID**, **Customer ID**, or **Min/Max Flow Range**.
4. **Save & Apply**:
   - Submitting the form stores Device/Customer/Wi-Fi settings in NVS (`DeviceConfig`) and immediately writes Min Flow (`Reg 22`), Max Flow (`Reg 23`), Units (`Reg 24/25`), and Damping (`Reg 26`) over Modbus RS-485.

---

## Method B: Factory Bench Commissioning (Web Serial)

Use this workflow when provisioning batches of flowmeter gateways on a workbench.

### Prerequisites
* Desktop **Google Chrome** or **Microsoft Edge** (Web Serial API support required).
* Micro-USB cable connecting PC to ESP32 (CP210x / CH340 COM driver installed).
* Optional handheld HID USB barcode scanner plugged into the PC and label sheets printed from [`tools/Barcode_Generator.html`](../tools/Barcode_Generator.html).

### Steps
1. Open [`tools/Factory_Configurator.html`](../tools/Factory_Configurator.html) in Chrome or Edge.
2. Click **🔌 Connect to ESP32**, pick the ESP32 COM port, and confirm the badge switches to `CONNECTED` (it sends `GET:CONFIG` automatically to populate current NVS settings).
3. Choose the **Scanner Target** radio button (Min Flow Reg 22, Max Flow Reg 23, Combined `<deviceId>/<min>/<max>`, or Device ID), click into the barcode box, and scan the label.
4. Use the manual panel to adjust **Customer ID**, **Meter Model**, **Modbus Slave ID / Baud**, **Flow/Volume Units**, **Damping**, or **Wi-Fi credentials**, or trigger **Reset Totalizer (Reg 96)** / **Open Setup AP**.

---

## USB Serial Command Reference (115200 Baud)

All commands are newline-terminated (`\n` or `\r\n`) and handled in [`SerialCommandManager.cpp`](../firmware/FlowmeterESP32/SerialCommandManager.cpp):

| Command | Description | Example |
| :--- | :--- | :--- |
| `GET:CONFIG` | Prints current NVS configuration as JSON (`CONFIG:{...}`) | `GET:CONFIG` |
| `SET:DEVICE_ID:<val>` | Saves Device ID to NVS flash | `SET:DEVICE_ID:139875032890` |
| `SET:CUSTOMER_ID:<val>` | Saves Customer / Site ID to NVS flash | `SET:CUSTOMER_ID:1014` |
| `SET:MODEL:<val>` | Saves meter hardware model string to NVS | `SET:MODEL:Aura MagFlow 500` |
| `SET:MIN:<val>` or `MIN:<val>` | Writes minimum flow range (`REG_FLOW_MIN`, Reg 22) via Modbus FC16 | `MIN:10` |
| `SET:MAX:<val>` or `MAX:<val>` | Writes maximum flow range (`REG_FLOW_MAX`, Reg 23) via Modbus FC16 | `MAX:200` |
| `SET:MINMAX:<min>:<max>` | Atomically writes Reg 22 & Reg 23 via Modbus FC16 | `SET:MINMAX:10:200` |
| `SET:RANGE:<val>` or `SET:FLOW_RANGE:<val>` | Writes 32-bit flow range across Reg 22–23 | `SET:RANGE:200` |
| `SET:CONFIG:<json>` | Updates NVS config from JSON and writes Flow/Vol/Damping to Modbus | `SET:CONFIG:{"deviceId":"FM-05","flowUnit":2,"volumeUnit":7,"damping":1}` |
| `CFG:<devId>:<min>:<max>` | Updates Device ID in NVS + writes Min/Max Flow to Reg 22/23 | `CFG:139875032890:10:200` |
| `SET:WIFI:<ssid>\|<pass>` | Saves Wi-Fi profile as Priority #1 and reboots | `SET:WIFI:PlantWiFi|secret123` |
| `RESET:WIFI` | Clears all saved Wi-Fi profiles and reboots into Setup AP | `RESET:WIFI` |
| `RESET:TOTALIZER` | Issues flowmeter totalizer reset command (`REG_TOTALIZER_RESET`, Reg 96) | `RESET:TOTALIZER` |
| `FACTORY:RESET` | Erases NVS `dev_cfg` namespace and restores `Config.h` defaults | `FACTORY:RESET` |
| `REBOOT` / `RESTART` | Reboots the ESP32 gateway | `REBOOT` |

### Direct Unprefixed Barcode Formats
Handheld scanners can also send barcodes without prefixes:
* **3-part (`<deviceId>/<min>/<max>`)**: e.g., `139875032890/10/200` (updates NVS Device ID and Modbus Reg 22/23)
* **2-part short min/max (`<min>/<max>`)**: e.g., `10/200` (writes Reg 22 & Reg 23)
* **Alphanumeric Device ID (3–24 chars without `:`)**: e.g., `FM-05` (updates NVS Device ID automatically)

---

## Commissioning Firmware Modules

* [`DeviceConfig.h`](../firmware/FlowmeterESP32/DeviceConfig.h) / [`DeviceConfig.cpp`](../firmware/FlowmeterESP32/DeviceConfig.cpp) — Persistent ESP32 NVS (`Preferences`) storage across reboots and reflashes.
* [`SerialCommandManager.h`](../firmware/FlowmeterESP32/SerialCommandManager.h) / [`SerialCommandManager.cpp`](../firmware/FlowmeterESP32/SerialCommandManager.cpp) — Non-blocking 115200-baud ASCII, JSON, and barcode parser.
* [`WifiManager.cpp`](../firmware/FlowmeterESP32/WifiManager.cpp) — Persistent SoftAP portal (`192.168.4.1`) with embedded barcode camera UI and 3-slot Wi-Fi roaming.
* [`AwsMqttManager.cpp`](../firmware/FlowmeterESP32/AwsMqttManager.cpp) — Publishes dynamic identity metadata and handles remote `wifi_ssid`, `reset_wifi`, and Modbus configuration messages from AWS IoT Core.
