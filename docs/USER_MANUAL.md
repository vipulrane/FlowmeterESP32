# 🌊 Aura Industrial Flowmeter: User Manual & End-to-End Operational Guide

An enterprise guide to operating the **Aura Smart Flowmeter IoT Gateway & Multi-Tenant Cloud Platform**.

---

## 🏛 1. End-to-End System Architecture & Data Flow

```mermaid
sequenceDiagram
    autonumber
    actor Tech as On-Site Technician
    participant FM as Electromagnetic Flowmeter (RS485 Modbus)
    participant ESP as TTGO T-Call ESP32 Gateway
    participant Cloud as AWS IoT Core (ap-south-1)
    participant DB as Amazon DynamoDB
    participant Auth as AWS Cognito (User & Identity Pools)
    actor User as Dashboard User (Admin / Dealer / Client)

    Note over Tech,FM: 1. Physical Sensing
    FM->>ESP: Raw Modbus RTU Registers (Flow Rate, Totalizer, Velocity, Units)
    
    Note over ESP: 2. Dual-Failover Watchdog
    alt Saved Wi-Fi Connected & Internet Verified
        ESP->>Cloud: TLS 1.2 MQTTS over Wi-Fi (Topic: esp32/flowmeter/data)
    else Wi-Fi Missing or No WAN Internet
        ESP->>ESP: Fallback to SIM800L 2G GPRS (airtelgprs.com)
        ESP->>Cloud: TLS 1.2 MQTTS over Cellular SIM800L
    end

    Note over Cloud,DB: 3. Serverless Ingestion
    Cloud->>DB: IoT Topic Rule writes deviceId + timestamp + TTL into DynamoDB

    Note over Auth,User: 4. Automated Zero-Key Authentication
    User->>Auth: Login / Open Web Dashboard (Cognito Federated Identity)
    Auth-->>User: Temporary rotating STS tokens (No manual keys required)
    User->>Cloud: Connect SigV4 MQTTS over WebSockets
    Cloud-->>User: Live Stream Telemetry & Real-Time Alerts
```

---

## 🆔 2. How Each Machine / Flowmeter is Identified Uniquely

In high-reliability industrial fleets, each flowmeter gateway has an immutable, unique digital identity:

| Identity Layer | Identifier Example | Where It Originates | How It Is Used in the Platform |
| :--- | :--- | :--- | :--- |
| **1. Hardware Serial / Device ID** | `FM-01`, `FM-02`, `FM-03` | Factory laser label / Firmware `Config.h` | Primary partition key in DynamoDB tables (`flowmeter-cloud-devices-prod`). Shown on all dashboard tabs and CSV audit reports. |
| **2. AWS IoT Thing Name** | `ESP32_Flowmeter` | AWS IoT Core Registry | Connects via TLS certificate. The AWS IoT Topic Rule extracts `clientId()` automatically so messages are mapped directly to the device. |
| **3. Cellular SIM Identity** | `+91 98765 43210` (MSISDN / IMEI) | Physical Airtel SIM card | Used by the **SIM Expiry Engine** to track plan expiration dates, remaining validity days, and alert before disconnection. |
| **4. Factory / Client Assignment** | `Avenza Textiles Ltd` | Super Admin / Dealer Database Mapping | Ties each machine to a specific factory and tenant. Users outside this company cannot view or access this device. |

---

## 👥 3. Three-Tier Role-Based Access Hierarchy

```mermaid
graph TD
    SA["👑 Super Admin<br>(Full Global Access)"]
    D1["🏢 Dealer 1<br>(e.g. Apex Industrial)"]
    D2["🏢 Dealer 2<br>(e.g. Zenith Controls)"]
    
    C1["👤 Factory Client A<br>(Max 5 Users)"]
    C2["👤 Factory Client B<br>(Max 5 Users)"]
    
    M1["🌊 Flowmeter FM-01"]
    M2["🌊 Flowmeter FM-02"]

    SA -->|Creates Dealers & Fleet Mapping| D1
    SA -->|Creates Dealers & Fleet Mapping| D2
    D1 -->|Provisions Customer Accounts| C1
    D1 -->|Provisions Customer Accounts| C2
    C1 -->|Monitors Live & Downloads Reports| M1
    C2 -->|Monitors Live & Downloads Reports| M2
```

### Role Permissions Matrix:

| Feature / Action | Super Admin | Dealer | End User (Client) |
| :--- | :---: | :---: | :---: |
| **View readings, history, alarms, and reports** | ✅ Across organizations | ✅ Devices in active Dealer companies | ✅ Assigned devices only |
| **Create and manage EndUser accounts** | ✅ | ✅ Only in active Dealer companies | ❌ |
| **Assign devices to EndUsers** | ✅ Company devices | ✅ Devices registered to the Dealer's company | ❌ |
| **Activate or deactivate EndUsers** | ✅ | ✅ Only in active Dealer companies | ❌ |
| **Create Dealer accounts or change membership roles** | ✅ | ❌ | ❌ |
| **Create companies or register/deactivate devices** | ✅ | ❌ | ❌ |
| **Change organization display settings** | ✅ | ❌ | ❌ |

Dealer permissions require both the Cognito Dealer group and an active Dealer membership for the selected company. EndUsers have read-only access to the devices assigned to their active company membership.

---

## 🔑 4. Super Admin Login & Initial Credentials

### Where is the Super Admin Account Maintained?
The Super Admin is maintained inside your deployed **AWS Cognito User Pool** (`<YOUR_USER_POOL_ID>` from `terraform output`) under the **`SuperAdmin`** group.

### How to Create or Set Your Initial Super Admin Password:

#### Method A: From the AWS Console (Visual)
1. Open the **AWS Cognito Console** in your deployment region (e.g., `ap-south-1`) and select your deployed User Pool.
2. Click **Create user**.
3. Enter your email (e.g., `admin@yourdomain.com`).
4. Select **Set a permanent password** (must contain uppercase, lowercase, and numbers, e.g. `Admin@Flowmeter2026`).
5. Click **Create user**.
6. Click on your newly created user ➔ Go to the **Groups** tab ➔ Click **Add user to group** ➔ Select **`SuperAdmin`**.

#### Method B: One-Click Instant Script (via PowerShell / AWS CLI)
Replace `<YOUR_USER_POOL_ID>` with the value from `terraform output -raw cognito_user_pool_id`:
```powershell
aws cognito-idp admin-create-user `
  --user-pool-id "<YOUR_USER_POOL_ID>" `
  --username "admin@flowmeter.com" `
  --user-attributes Name=email,Value="admin@flowmeter.com" Name=email_verified,Value=true `
  --message-action SUPPRESS

aws cognito-idp admin-set-user-password `
  --user-pool-id "<YOUR_USER_POOL_ID>" `
  --username "admin@flowmeter.com" `
  --password "Admin@Flowmeter2026" `
  --permanent

aws cognito-idp admin-add-user-to-group `
  --user-pool-id "<YOUR_USER_POOL_ID>" `
  --username "admin@flowmeter.com" `
  --group-name "SuperAdmin"
```

---

## 📋 5. Step-by-Step Operator Manual

### A. How to Add a New Dealer (Super Admin Workflow)
1. Log in to the Cloud Dashboard as **Super Admin**.
2. Select the company the Dealer will administer.
3. Open **User Management** and create a user.
4. Enter the Dealer's full name and email address, then select **Dealer** as the role.
5. Send the invitation. The Dealer can manage EndUsers and view devices only in the company where they have an active Dealer membership.

---

### B. How to Create an EndUser (Dealer or Super Admin Workflow)
1. Log in as a **Dealer** or **Super Admin** and select the company to manage.
2. Open **User Management** and create a user.
3. Fill in:
   * **Full Name:** e.g. `Rajesh Patel`
   * **Email Address:** e.g. `rajesh@avenzatextiles.com`
   * **Assigned Flowmeters:** choose registered devices in the selected company, or allow access to all devices there.
   * A Dealer-created account is always an **EndUser**; only Super Admin can select the role.
4. Click **Create user and send invitation**.
   > [!NOTE]
   > The account is created in Cognito and receives an invitation email. Deactivating an EndUser blocks access to that company but preserves the membership and history.

---

### C. How to Onboard a New Flowmeter Unit
1. Go to the **Telemetry & SIM Fleet** tab.
2. Click the **`+ Add Telemetry Unit`** button.
3. Enter:
   * **Device ID / Serial Number:** e.g. `FM-03`
   * **SIM Mobile Number:** e.g. `+91 98123 45678`
   * **Cellular Operator:** `AirTel (2G GPRS)`
   * **SIM Plan Expiry Date:** Select the date when the Airtel plan expires.
   * **Assign to Dealer:** Select the regional dealer responsible for this unit.
4. Click **Add Telemetry Unit**.
5. Once your ESP32 gateway is turned on with this device ID, it starts streaming telemetry automatically!

---

### D. Time-Limited Access Delegation (Remote Calibration Window)

By default, Modbus registers (flow units, damping, calibration) are **locked** for End Users to prevent accidental misconfiguration or tampering.

When an on-site calibration or pipe maintenance is needed:
```mermaid
graph LR
    Dealer["Dealer opens<br>Access Delegation"] -->|Selects User + 2 Hours| Grant["Issue Temporary Token"]
    Grant -->|Unlocks Controls| Client["Client Calibrates Parameters"]
    Client -->|Writes via AWS IoT| Flowmeter["Modbus Registers Updated"]
    Grant -.->|Timer expires (2h)| Lock["Controls Auto-Lock Instantly"]
```

1. Go to the **Access Delegation** tab.
2. Under **Grant Temporary Edit Window**:
   * Select the **Target User** (e.g. `Rajesh Patel - Avenza Textiles Ltd`).
   * Select the **Duration:** `1 Hour`, `2 Hours`, `4 Hours`, `8 Hours`, or `24 Hours`.
   * Enter the **Reason / Work Order:** e.g. `Quarterly Pipe Descaling & Zero-Point Calibration`.
3. Click **Grant Access Window**.
4. The client's dashboard displays a live countdown badge: `[EDIT ACCESS ACTIVE: 01:59:45]`.
5. Once the countdown hits `00:00:00`, the controls automatically lock again with zero manual intervention required.

---

### E. Cellular SIM Expiry & Alert Engine
1. The portal continuously scans all fleet SIM validity dates against the local calendar.
2. **Alert Thresholds:**
   * **Normal (> 7 days):** Green badge showing days remaining (e.g. `45 Days Left`).
   * **Warning (≤ 7 days):** Orange pulsing badge and a top-bar warning banner.
   * **Critical (0 days / Expired):** Red critical alert banner stating that data loss is imminent.
3. **Logging a Recharge:**
   * Click **Log Recharge** next to the expiring meter.
   * Enter the recharge amount (e.g. `₹199`) and the **New Expiry Date**.
   * The countdown resets and an immutable entry is logged in the `flowmeter-cloud-sim-recharges-prod` audit table.

---

## 🛠 6. Hardware Gateway: On-Site Technician Reference

### Power & LED Indicator Guide:
* **Power Source:** 3.7V Li-Po battery plugged into the TTGO JST-2.0 connector **plus** external 5V USB-C/adapter for continuous charging via the on-board IP5306 power management IC.
* **Network Status on ESP32:**
  1. Boot loads persisted Device ID, Modbus defaults, and up to 3 prioritized Wi-Fi profiles from NVS (`DeviceConfig`), while keeping the open `Flowmeter_Setup_AP` hotspot active on `192.168.4.1`.
  2. When connected to a saved Wi-Fi SSID, verifies real upstream internet via TCP probe (`8.8.8.8:53` / `1.1.1.1:53`) and connects to AWS IoT Core over port `8883` using TLS 1.2 certificates in `Secrets.h`.
  3. If Wi-Fi is unavailable or fails two internet probes, powers on SIM800L, connects to `airtelgprs.com`, fails over telemetry to cellular GPRS, and probes Wi-Fi recovery every 5 minutes.

### On-Site Local Diagnostics (Without Internet):
If cellular or internet is down at the factory site:
1. Connect a phone/laptop to the ESP32’s persistent open hotspot **`Flowmeter_Setup_AP`** (or access its local router IP / `http://flowmeter.local`).
2. Browse to `http://192.168.4.1` for the Setup Portal (or `http://flowmeter.local` / the STA LAN IP for the Live Dashboard; `/wifi` also opens the Setup Portal on LAN).
3. The embedded **On-Chip Local Dashboard** ([`Dashboard.cpp`](../firmware/FlowmeterESP32/Dashboard.cpp)) shows live Modbus flow rate, velocity, totalizers, alarms, and register controls directly over local Wi-Fi with zero cloud dependency.

---

## 🔒 7. Summary of Permanent Zero-Key Security
* **No Access Keys in Browser:** The web dashboard utilizes **AWS Cognito Federated Identities** (`cognito_identity_pool_id` output by Terraform).
* **Short-Lived STS Tokens:** The browser requests temporary credentials directly from Cognito. These tokens expire every 60 minutes and only have permissions to listen to `esp32/flowmeter/*`.
* **Private Cloud:** Even if end users inspect the browser DevTools, your AWS IAM master credentials remain completely private and unreachable.
