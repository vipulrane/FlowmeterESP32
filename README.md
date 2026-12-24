# Aura Smart Flowmeter: Dual-Network Gateway & Multi-Tenant Cloud Platform

An industrial IoT telemetry platform connecting RS-485 Modbus electromagnetic flowmeters to AWS IoT Core with **Wi-Fi + SIM800L 2G Cellular Dual-Failover**, a **Persistent Setup Hotspot & Barcode Commissioning System**, a **3-Tier Role-Based Cloud Dashboard**, and **Terraform Infrastructure as Code (IaC)**.

---

## Architecture Overview

The diagram below reflects the original lab deployment. The isolated production stack under `terraform/production` uses the new API-based path described later in this README; the legacy deployment and Terraform state are intentionally preserved.

```mermaid
graph TD
    A["Electromagnetic Flowmeter<br>(Modbus RS485 RTU)"] -->|"RO / DI / DE / RE"| B["MAX485 Transceiver"]
    B -->|"GPIO 32 (RX) / 33 (TX)<br>GPIO 14 (DE) / 13 (RE)"| C["LILYGO TTGO T-Call V1.4<br>(ESP32 + SIM800L)"]

    C -->|"1. Primary Network<br>(TLS 1.2 MQTTS + WAN Probe)"| D["Wi-Fi Router (Up to 3 NVS Profiles)"]
    C -->|"2. Cellular Failover<br>(Airtel GPRS PPP)"| E["SIM800L 2G Cell Tower"]
    C <-->|"Always-On Setup AP<br>192.168.4.1"| P["Field Commissioning Portal"]

    D --> F["AWS IoT Core<br>(MQTT over TLS 8883)"]
    E --> F

    F -->|"Topic Rule: esp32/flowmeter/data"| G["AWS DynamoDB<br>(Telemetry & Device Registry)"]

    H["Multi-Tenant Web Dashboard<br>(Role-Based Access Control)"] -->|"Cognito Auth"| I["AWS Cognito User & Identity Pools"]
    H -->|"SigV4 MQTTS WebSockets"| F
    H -->|"Telemetry Queries"| G
```

---

## Repository Structure

```text
FlowmeterESP32_V2/
├── firmware/
│   └── FlowmeterESP32/                 # Arduino / ESP32 Gateway Sketch
│       ├── FlowmeterESP32.ino          # Main setup & loop (10s sampling, minute summaries, failover watchdog)
│       ├── Config.h                    # Default Wi-Fi seed, Modbus RS-485 pins, SIM800L & IP5306 I2C pins
│       ├── Registers.h                 # Flowmeter Modbus Protocol V1.3.1 register addresses
│       ├── FlowmeterData.h             # Shared live telemetry & parameter struct
│       ├── DeviceConfig.h / .cpp       # Persistent NVS device settings, AWS identity, and 3 Wi-Fi profiles
│       ├── ModbusManager.h / .cpp      # RS-485 Modbus RTU FC03 polling & FC16 configuration writes
│       ├── WifiManager.h / .cpp        # Persistent AP+STA (`Flowmeter_Setup_AP`), captive DNS, WAN TCP probe, portal UI
│       ├── WebServerInstance.h         # Shared HTTP server extern (`WebServer server(80)`)
│       ├── WebServerManager.h / .cpp   # Port 80 HTTP router (Setup Portal on AP IP, Local Dashboard on LAN IP)
│       ├── ApiManager.h / .cpp         # Local JSON API (`GET /api/data`, `POST /api/settings`)
│       ├── Dashboard.h / .cpp          # Embedded PROGMEM local flowmeter diagnostics UI
│       ├── GsmManager.h / .cpp         # SIM800L GPRS failover, IP5306 PMIC keep-alive, operator/IMEI/RSSI
│       ├── AwsMqttManager.h / .cpp     # Mutual-TLS AWS IoT Core client, NTP clock sync, remote commands
│       ├── SerialCommandManager.h/.cpp # 115200-baud USB Serial & handheld barcode provisioning parser
│       └── Secrets.h.example           # Shared AWS settings and optional per-device migration credentials
│
├── dashboard/                          # Multi-Tenant Cloud Web App (Vanilla HTML5/CSS/JS)
│   ├── index.html                      # Multi-tab UI layout & modals
│   ├── style.css                       # Dark cyber-industrial theme & print styles
│   └── app.js                          # 3-Tier RBAC, live SigV4 MQTT over WSS, SIM alerts, parameter delegation
│
├── AggavantDashboard/                  # Separate reference-based operations dashboard preview
│   ├── index.html                      # Monitoring, analytics, reports, and admin views
│   ├── style.css                       # Responsive light-theme interface
│   ├── app.js                          # Dashboard rendering and interactions
│   ├── data.js                         # Separate sample devices, users, and chart data
│   └── assets/
│       └── aggavant-logo.jpeg          # Aggavant company logo
│
├── backend/                            # Java 17 API Lambda (Maven)
│   └── src/main/java/...               # JWT-authorized, tenant-scoped read API
│
├── tools/                              # Factory & Field Commissioning Utilities
│   ├── Factory_Configurator.html       # Web Serial bench configurator for handheld USB barcode scanners
│   └── Barcode_Generator.html          # Printable Code128 barcode label sheet generator
│
├── docs/                               # Operational & Commissioning Documentation
│   ├── USER_MANUAL.md                  # End-to-end operator guide, RBAC workflows, and field diagnostics
│   ├── BARCODE_PROVISIONING.md         # Mobile camera & Web Serial barcode provisioning reference
│   ├── PRODUCTION_PLAN.md              # Low-cost serverless backend, security, rollout, and acceptance plan
│   └── SETUP_FROM_SCRATCH.md           # Legacy lab/test deployment walkthrough
│
└── terraform/                          # AWS Infrastructure as Code (Terraform)
    ├── main.tf                         # AWS provider & region setup
    ├── variables.tf                    # Project, region, and retention variables
    ├── cognito.tf                      # Cognito User Pool, App Client, Identity Pool & IAM roles
    ├── dynamodb.tf                     # Telemetry, Devices, Dealers, End Users, and SIM Recharge tables
    ├── iot_rule.tf                     # AWS IoT Topic Rule -> DynamoDB serverless ingestion
    ├── outputs.tf                      # Endpoints & ready-to-paste `dashboard_config_snippet`
    ├── terraform.tfvars.example        # Legacy lab Terraform variables
    └── production/                     # Isolated new Cognito/API/DynamoDB/S3/IoT stack
```

---

## Hardware Wiring & Pinout Guide

### 1. MAX485 to ESP32 (LILYGO TTGO T-Call V1.4)
* **RO (Receiver Output)** -> `GPIO 32` (Modbus RX)
* **DI (Driver Input)** -> `GPIO 33` (Modbus TX)
* **DE (Driver Enable)** -> `GPIO 14` (Active HIGH for TX)
* **RE (Receiver Enable)** -> `GPIO 13` (Active LOW for RX)
* **VCC** -> `5V` (External supply or board 5V)
* **GND** -> Common `GND`

> **Critical Hardware Note:** Keep `GPIO 12` completely disconnected. It is an ESP32 strapping pin for internal flash voltage; loading it can cause `flash read err, 1000`.

### 2. SIM800L & Power Management (Internal on T-Call V1.4)
* **MODEM_TX** -> `GPIO 27`
* **MODEM_RX** -> `GPIO 26`
* **MODEM_PWRKEY** -> `GPIO 4`
* **MODEM_POWER_ON** -> `GPIO 23`
* **MODEM_RST** -> `GPIO 5`
* **IP5306 PMIC (I2C)** -> `SDA: GPIO 21`, `SCL: GPIO 22`

---

## Key Platform Capabilities

1. **Resilient Dual-Network Failover**:
   * Tries **SIM800L 2G GPRS first at boot**, then uses up to **3 Wi-Fi profiles** stored in ESP32 NVS when cellular is unavailable. The password-protected setup hotspot (`Flowmeter_Setup_AP` @ `192.168.4.1`) remains available when a unique per-device `SETUP_AP_PASSWORD` is configured.
   * Performs active TCP reachability checks (`8.8.8.8:53` / `1.1.1.1:53`) to avoid treating captive or internet-less Wi-Fi as a working fallback.
2. **Field & Factory Provisioning**:
   * **Mobile Camera Portal**: Connect to `Flowmeter_Setup_AP` (`http://192.168.4.1`) to configure Wi-Fi, device identity, and Modbus min/max range via smartphone barcode scanning.
   * **Factory USB Bench**: Open [tools/Factory_Configurator.html](tools/Factory_Configurator.html) in Chrome/Edge over Web Serial (115200 baud) with printable labels from [tools/Barcode_Generator.html](tools/Barcode_Generator.html).
   * See [docs/BARCODE_PROVISIONING.md](docs/BARCODE_PROVISIONING.md) for the complete command reference.
3. **3-Tier Role-Based Cloud Platform & Security**:
   * **Super Admin**, **Dealer** (with per-client user quota enforcement), and **End User** roles backed by AWS Cognito User Pools & Federated Identity Pools (temporary SigV4 STS credentials—no hardcoded IAM keys in the browser).
   * Includes **SIM Plan Expiry Tracking**, **Time-Limited Calibration Delegation**, and **CSV / PDF** reporting.
   * See [docs/USER_MANUAL.md](docs/USER_MANUAL.md) for operational workflows.

---

## Developer Handover & Quickstart

For a beginner-friendly Windows walkthrough covering AWS account access, Terraform, manual IoT device provisioning, firmware upload, Wi-Fi setup, verification, costs, and cleanup, see [docs/SETUP_FROM_SCRATCH.md](docs/SETUP_FROM_SCRATCH.md).

For the target low-cost production architecture, security requirements, staged rollout, and production acceptance gates, see [docs/PRODUCTION_PLAN.md](docs/PRODUCTION_PLAN.md).

The `Aggavant-2` branch adds a separate production stack: inline Cognito SRP email/password sign-in with the Hosted UI available for account recovery, a JWT-protected Java API, scoped device/membership/summary tables, Basic Ingest rules, per-flowmeter DynamoDB/S3 storage controls routed by firmware, private CloudFront dashboard hosting, and an API-backed Aggavant dashboard mode. It intentionally does not reuse the existing Terraform state.

This scaffold is **not yet production-ready**: archived-history reads, user/device administration, exports, remote settings, durable firmware offline storage, production account/state bootstrap, and acceptance testing still need completion. Do not apply it to a production account until [terraform/production/README.md](terraform/production/README.md) and the production acceptance gates have been followed.

### 1. Deploy the legacy lab stack (Terraform)
Ensure Terraform (`>= 1.5`) and AWS CLI (`aws configure`) are configured for your target AWS account:
```bash
cd terraform
cp terraform.tfvars.example terraform.tfvars
terraform init
terraform plan
terraform apply
```
Copy the generated `dashboard_config_snippet` from `terraform output -raw dashboard_config_snippet` into `dashboard/app.js`.

### 2. Provision Device Firmware Identity
Create the ESP32 credentials header from the template before compiling:
```bash
cp firmware/FlowmeterESP32/Secrets.h.example firmware/FlowmeterESP32/Secrets.h
```
Fill in the shared `AWS_IOT_ENDPOINT`, MQTT topics, and Amazon Root CA 1. For a
per-device migration/provisioning build, set
`FLOWMETER_MIGRATE_COMPILED_IDENTITY` to `1` and fill in that device's unique
`THINGNAME`, 8-63 character `SETUP_AP_PASSWORD`, X.509 certificate, and private
key. On first boot, the firmware copies these values into a separate persistent
NVS namespace. For generic release builds, leave both identity flags at `0` and
omit all per-device identity values; the same `.bin` can then be installed on
devices that have already been provisioned in NVS. NVS is not encrypted by
default, so physical flash access can expose stored credentials.

To replace the identity of an already-migrated meter, create the new AWS IoT
Thing and its policy/certificate first, then use a one-device USB build with
`FLOWMETER_REPLACE_COMPILED_IDENTITY` set to `1` and the new identity in the
local `Secrets.h`. This credential-bearing image overwrites that device's NVS
identity; never distribute it or use it for OTA. After verifying the new Thing
connects, set the flag back to `0` and return to generic firmware.

### 3. Flash ESP32 Firmware
* Open `firmware/FlowmeterESP32/FlowmeterESP32.ino` in Arduino IDE (or compile with `arduino-cli` targeting FQBN `esp32:esp32:esp32`, Board: `ESP32 Dev Module`).
* Existing devices with credentials embedded in their current app need one per-device migration flash before they can use a generic OTA image.
* Install CP210x / CH340 USB-UART drivers if the COM port does not appear on Windows.
* Required external libraries: `ModbusMaster`, `PubSubClient`, and `ArduinoJson` 7.x. `PPP.h` and the standard Wi-Fi/web/network libraries come from the Espressif ESP32 core. (The current firmware source uses `PPP.h`; it does not include `TinyGsmClient`.)

### 4. Run the Cloud Web Dashboard Locally
```bash
cd dashboard
python -m http.server 8080
```
Open `http://localhost:8080` in Chrome, Edge, or Firefox.

### Preview the Aggavant Operations Dashboard

The reference-based dashboard is kept separate from the existing cloud dashboard and currently uses sample data. Its company selector switches between isolated ABC Manufacturing and XYZ Industries demo views; dashboard lists and CSV exports are scoped to the selected company. To preview it locally:
```bash
cd AggavantDashboard
python -m http.server 8081
```
Open `http://localhost:8081` in your browser. This client-side preview is not connected to AWS or live flowmeter telemetry; production access control must also be enforced by the backend.
