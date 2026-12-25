#include "Config.h"
#include "ModbusIoManager.h"
#include "CloudTelemetry.h"

namespace
{
ModbusIoStatus ioStatus;
uint32_t lastPollMs = 0;
String serialCommand;

void printStatus()
{
    Serial.println();
    Serial.print("Analog channels: ");
    if (!ioStatus.channelsValid)
    {
        Serial.print("READ FAILED");
    }
    else
    {
        for (uint8_t channel = 0; channel < 8; channel++)
        {
            Serial.printf("AI%u=%u ", channel + 1, ioStatus.channels[channel]);
        }
    }

    Serial.print("\nChannel ranges : ");
    if (!ioStatus.rangesValid)
    {
        Serial.print("READ FAILED");
    }
    else
    {
        for (uint8_t channel = 0; channel < 8; channel++)
        {
            Serial.printf("AI%u=%u ", channel + 1, ioStatus.ranges[channel]);
        }
    }
    Serial.println();

    if (!ioStatus.channelsValid)
    {
        Serial.println("AI8 current    : unavailable (analog read failed)");
    }
    else if (!ioStatus.rangesValid || ioStatus.ranges[FLOW_AI_CHANNEL] != 3)
    {
        Serial.println("AI8 current    : unavailable (AI8 must be in 4-20 mA mode 3)");
    }
    else
    {
        Serial.printf("AI8 current    : %u uA\n",
                      ioStatus.channels[FLOW_AI_CHANNEL]);
    }
}

bool parseIoAddressCommand(const String &command)
{
    if (!command.startsWith("SETIOID "))
    {
        return false;
    }

    String addressText = command.substring(8);
    addressText.trim();
    int address = addressText.toInt();
    if (address < 1 || address > 247)
    {
        Serial.println("Invalid address. Use SETIOID 1..247");
        return true;
    }

    if (setModbusIoSlaveId(static_cast<uint8_t>(address)))
    {
        Serial.printf("Analog module address saved as %u\n", address);
    }
    else
    {
        Serial.println("Address change failed; verify the module is isolated and reachable at its current ID.");
    }
    return true;
}

bool parseWifiCommand(const String &command)
{
    int separator = command.indexOf(' ');
    String name = separator < 0 ? command : command.substring(0, separator);
    name.toUpperCase();

    if (name == "WIFICONNECT")
    {
        Serial.println(connectCloudWifi() ? "Wi-Fi connection started" : "Wi-Fi connect failed");
        return true;
    }
    if (name == "WIFISTATUS")
    {
        printCloudStatus();
        return true;
    }
    if (name != "WIFISSID" && name != "WIFIPASS")
    {
        return false;
    }
    if (separator < 0)
    {
        Serial.println("Provide the value after WIFISSID or WIFIPASS.");
        return true;
    }

    String value = command.substring(separator + 1);
    if (name == "WIFISSID")
    {
        Serial.println(setCloudWifiSsid(value) ? "Wi-Fi SSID saved" : "Could not save Wi-Fi SSID");
    }
    else
    {
        Serial.println(setCloudWifiPassword(value) ? "Wi-Fi password saved" : "Could not save Wi-Fi password");
    }
    return true;
}

bool parseRangeCommand(const String &command)
{
    if (!command.startsWith("AI"))
    {
        return false;
    }

    int separator = command.indexOf(' ');
    if (separator < 0)
    {
        return false;
    }

    String channelText = command.substring(2, separator);
    channelText.trim();
    String action = command.substring(separator + 1);
    action.trim();
    action.toUpperCase();

    int channelNumber = channelText.toInt();
    if (channelNumber < 1 || channelNumber > 8)
    {
        return false;
    }

    uint8_t channel = channelNumber - 1;
    int range = action.toInt();
    if (range < 0 || range > 4)
    {
        return false;
    }
    Serial.println(setChannelRange(channel, range) ? "Range set" : "Write failed");
    return true;
}

void handleSerialCommand()
{
    while (Serial.available())
    {
        char c = Serial.read();
        if (c == '\r' || c == '\n')
        {
            serialCommand.trim();
            if (parseWifiCommand(serialCommand))
            {
                serialCommand = "";
                continue;
            }

            String normalizedCommand = serialCommand;
            normalizedCommand.toUpperCase();
            if (normalizedCommand == "STATUS")
            {
                printStatus();
            }
            else if (normalizedCommand == "POLL")
            {
                Serial.println(pollModbusIo(ioStatus) ? "Poll OK" : "Poll failed");
                printStatus();
            }
            else if (!parseIoAddressCommand(normalizedCommand) &&
                     !parseRangeCommand(normalizedCommand))
            {
                Serial.println("Commands: STATUS, POLL, WIFISSID <ssid>, WIFIPASS <password>, WIFICONNECT, WIFISTATUS, SETIOID 2, AI1 3 .. AI8 3");
            }
            serialCommand = "";
        }
        else
        {
            serialCommand += c;
        }
    }
}
}

void setup()
{
    Serial.begin(115200);
    delay(1500);

    Serial.println();
    Serial.println("======================================");
    Serial.printf(" Modbus RTU Analog Input 8CH firmware v%s\n", MODBUS_IO_FIRMWARE_VERSION);
    Serial.println(" ESP32-SIM7670 / RS-485 gateway");
    Serial.println("======================================");

    initModbusIo();
    pollModbusIo(ioStatus);
    beginCloudTelemetry();
    printStatus();

    Serial.println("Commands: STATUS, POLL, WIFISSID <ssid>, WIFIPASS <password>, WIFICONNECT, WIFISTATUS, SETIOID 2, AI1 3 .. AI8 3");
}

void loop()
{
    handleSerialCommand();
    bool currentValid = ioStatus.channelsValid &&
                        ioStatus.rangesValid &&
                        ioStatus.ranges[FLOW_AI_CHANNEL] == FLOW_AI_RANGE_4_20_MA;
    handleCloudTelemetry(currentValid, ioStatus.channels[FLOW_AI_CHANNEL]);

    uint32_t now = millis();
    if (now - lastPollMs >= MODBUS_IO_POLL_INTERVAL_MS)
    {
        lastPollMs = now;
        pollModbusIo(ioStatus);
    }
}
