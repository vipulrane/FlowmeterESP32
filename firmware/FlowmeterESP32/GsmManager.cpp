#include "GsmManager.h"
#include "Config.h"
#include <Wire.h>
#include <PPP.h>

static bool gsmRunning = false;

void powerOnModem()
{
    Serial.println("⚡ Powering ON SIM800L modem...");

    // 1. Initialize I2C for IP5306 Power Management IC (keep boost converter permanently on)
    Wire.begin(I2C_SDA, I2C_SCL);
    Wire.beginTransmission(IP5306_ADDR);
    Wire.write(IP5306_REG_SYS_CTL0);
    Wire.write(0x37); // Enable boost output, charge on, keep-on enabled
    if (Wire.endTransmission() == 0)
    {
        Serial.println("✅ IP5306 Boost Keep-On configured successfully.");
    }

    // 2. Turn on main DC-DC power rail to SIM800L
    pinMode(MODEM_POWER_ON, OUTPUT);
    digitalWrite(MODEM_POWER_ON, HIGH);

    // 3. Keep reset line HIGH (inactive)
    pinMode(MODEM_RST, OUTPUT);
    digitalWrite(MODEM_RST, HIGH);

    // 4. Proper SIM800L PWRKEY Boot Pulse: HIGH -> LOW (1.2s) -> HIGH
    pinMode(MODEM_PWKEY, OUTPUT);
    digitalWrite(MODEM_PWKEY, HIGH);
    delay(100);
    digitalWrite(MODEM_PWKEY, LOW);
    delay(1200); // SIMCom specification: Hold LOW for at least 1.0 - 1.2 seconds
    digitalWrite(MODEM_PWKEY, HIGH);

    Serial.println("⏳ Waiting 3s for SIM800L to initialize...");
    delay(3000);
    Serial.println("✅ SIM800L powered on at 115200 baud.");
}

void powerOffModem()
{
    Serial.println("💤 Powering OFF SIM800L modem...");
    if (gsmRunning)
    {
        PPP.end();
        gsmRunning = false;
    }

    pinMode(MODEM_PWKEY, OUTPUT);
    digitalWrite(MODEM_PWKEY, LOW);
    delay(100);
    digitalWrite(MODEM_PWKEY, HIGH);
    delay(1200);
    digitalWrite(MODEM_PWKEY, LOW);

    digitalWrite(MODEM_POWER_ON, LOW);
}

bool startGsm()
{
    if (isGsmConnected())
    {
        return true;
    }

    Serial.println();
    Serial.println("========================================");
    Serial.println("📶 Starting SIM800L GPRS Connection...");
    Serial.println("========================================");

    powerOnModem();

    PPP.setApn(GSM_APN);
    if (String(GSM_PIN).length() > 0)
    {
        PPP.setPin(GSM_PIN);
    }
    // Do NOT call setResetPin - reset line is already held HIGH in powerOnModem()
    PPP.setPins(MODEM_TX, MODEM_RX, -1, -1, ESP_MODEM_FLOW_CONTROL_NONE);
    PPP.sendAtBurst(true);

    Serial.println("Initializing PPP Modem (SIM800)...");
    if (!PPP.begin(PPP_MODEM_SIM800, 1, 115200))
    {
        Serial.println("❌ Failed to start SIM800 modem driver!");
        return false;
    }

    gsmRunning = true;

    // Wait for network registration
    Serial.print("Attaching to GSM cellular network");
    int retries = 0;
    while (!PPP.attached() && retries < 40)
    {
        delay(500);
        Serial.print(".");
        retries++;
    }
    Serial.println();

    if (PPP.attached())
    {
        Serial.print("✅ GSM Network Attached! Operator: ");
        Serial.println(PPP.operatorName());
        Serial.print("📶 Signal Quality (RSSI): ");
        Serial.println(PPP.RSSI());

        Serial.println("Establishing GPRS Data Session...");
        PPP.mode(ESP_MODEM_MODE_CMUX); // Dual Data + AT command mode

        if (PPP.waitStatusBits(ESP_NETIF_CONNECTED_BIT, 8000))
        {
            Serial.println("✅ GPRS Data Connected! Got IP from Carrier!");
            Serial.print("Cellular IP: ");
            Serial.println(PPP.localIP());

            // Set PPP as default network route for all outgoing TCP/TLS traffic
            PPP.setDefault();
            Serial.println("🌐 Set Cellular (PPP) as default network route.");

            // Configure DNS fallback if carrier didn't assign one
            if (PPP.dnsIP(0) == IPAddress(0, 0, 0, 0))
            {
                PPP.dnsIP(0, IPAddress(8, 8, 8, 8));
                PPP.dnsIP(1, IPAddress(1, 1, 1, 1));
            }
            Serial.print("🌐 DNS Server: ");
            Serial.println(PPP.dnsIP(0));

            return true;
        }
        else
        {
            Serial.println("⚠️ GPRS data session timed out.");
            return false;
        }
    }
    else
    {
        Serial.println("❌ Failed to register on cellular network (Check SIM card & antenna)");
        return false;
    }
}

void stopGsm()
{
    if (gsmRunning)
    {
        Serial.println("Stopping GSM connection...");
        PPP.end();
        gsmRunning = false;
        powerOffModem();
    }
}

bool isGsmConnected()
{
    return gsmRunning && PPP.connected();
}

String getGsmOperator()
{
    if (gsmRunning && PPP.attached())
    {
        return PPP.operatorName();
    }
    return "Disconnected";
}

String getGsmIMEI()
{
    if (gsmRunning)
    {
        return PPP.IMEI();
    }
    return "";
}

int getGsmRSSI()
{
    if (gsmRunning && PPP.attached())
    {
        return PPP.RSSI();
    }
    return 0;
}
