#include "ModbusIoManager.h"

#include "Config.h"
#include <Preferences.h>

namespace
{
uint8_t ioSlaveId = MODBUS_IO_DEFAULT_SLAVE_ID;

uint16_t modbusCrc(const uint8_t *data, size_t length)
{
    uint16_t crc = 0xFFFF;
    for (size_t i = 0; i < length; i++)
    {
        crc ^= data[i];
        for (uint8_t bit = 0; bit < 8; bit++)
        {
            crc = (crc & 1) ? ((crc >> 1) ^ 0xA001) : (crc >> 1);
        }
    }
    return crc;
}

void setTransmitDirection(bool transmit)
{
    if (transmit)
    {
        digitalWrite(MODBUS_IO_DE_PIN, HIGH);
        digitalWrite(MODBUS_IO_RE_PIN, HIGH);
        delayMicroseconds(50);
    }
    else
    {
        Serial2.flush();
        delayMicroseconds(50);
        digitalWrite(MODBUS_IO_DE_PIN, LOW);
        digitalWrite(MODBUS_IO_RE_PIN, LOW);
    }
}

bool sendAndRead(uint8_t slaveId, uint8_t function, uint16_t address, uint16_t quantity,
                 uint8_t *txPayload, size_t txPayloadLength,
                 uint8_t *response, size_t &responseLength)
{
    uint8_t request[16];
    size_t requestLength = 0;
    request[requestLength++] = slaveId;
    request[requestLength++] = function;
    request[requestLength++] = address >> 8;
    request[requestLength++] = address & 0xFF;

    if (txPayload != nullptr)
    {
        for (size_t i = 0; i < txPayloadLength && requestLength < sizeof(request); i++)
        {
            request[requestLength++] = txPayload[i];
        }
    }
    else
    {
        request[requestLength++] = quantity >> 8;
        request[requestLength++] = quantity & 0xFF;
    }

    uint16_t crc = modbusCrc(request, requestLength);
    request[requestLength++] = crc & 0xFF;
    request[requestLength++] = crc >> 8;

    while (Serial2.available())
    {
        Serial2.read();
    }

    setTransmitDirection(true);
    Serial2.write(request, requestLength);
    Serial2.flush();
    setTransmitDirection(false);

    uint8_t frame[64];
    size_t frameLength = 0;
    size_t expectedFrameLength = 0;
    uint32_t start = millis();
    while (millis() - start < MODBUS_IO_RESPONSE_TIMEOUT_MS)
    {
        if (Serial2.available())
        {
            frame[frameLength++] = Serial2.read();
            if (frameLength >= sizeof(frame))
            {
                break;
            }
            if (frameLength >= 2 && expectedFrameLength == 0)
            {
                if (frame[1] & 0x80)
                {
                    expectedFrameLength = 5;
                }
                else if (frame[1] == 0x03 || frame[1] == 0x04)
                {
                    if (frameLength >= 3)
                    {
                        expectedFrameLength = 5 + frame[2];
                    }
                }
                else if (frame[1] == 0x06 || frame[1] == 0x10)
                {
                    expectedFrameLength = 8;
                }
            }
            if (expectedFrameLength > 0 && frameLength >= expectedFrameLength)
            {
                frameLength = expectedFrameLength;
                break;
            }
        }
    }

    if (frameLength < 5)
    {
        return false;
    }

    crc = modbusCrc(frame, frameLength - 2);
    uint16_t receivedCrc = frame[frameLength - 2] | (frame[frameLength - 1] << 8);
    if (crc != receivedCrc || frame[0] != slaveId)
    {
        return false;
    }
    if (frame[1] & 0x80)
    {
        return false;
    }

    responseLength = frameLength - 2;
    for (size_t i = 0; i < responseLength; i++)
    {
        response[i] = frame[i];
    }
    return true;
}

bool sendRead(uint8_t function, uint16_t address, uint16_t quantity,
              uint8_t *response, size_t &responseLength)
{
    return sendAndRead(ioSlaveId, function, address, quantity, nullptr, 0,
                       response, responseLength);
}

bool writeSingleRegister(uint8_t slaveId, uint16_t address, uint16_t value)
{
    uint8_t response[64];
    size_t length = 0;
    uint8_t payload[2] = {
        static_cast<uint8_t>(value >> 8),
        static_cast<uint8_t>(value & 0xFF)
    };
    return sendAndRead(slaveId, 0x06, address, 0, payload, sizeof(payload),
                       response, length) &&
           length == 6 &&
           response[1] == 0x06 &&
           response[2] == static_cast<uint8_t>(address >> 8) &&
           response[3] == static_cast<uint8_t>(address & 0xFF) &&
           response[4] == payload[0] &&
           response[5] == payload[1];
}
}

void initModbusIo()
{
    Preferences preferences;
    if (preferences.begin("modbus-io", true))
    {
        ioSlaveId = preferences.getUChar("slave", MODBUS_IO_DEFAULT_SLAVE_ID);
        if (ioSlaveId == 1 && MODBUS_IO_DEFAULT_SLAVE_ID == 2)
        {
            preferences.end();
            if (preferences.begin("modbus-io", false))
            {
                size_t written = preferences.putUChar("slave", MODBUS_IO_DEFAULT_SLAVE_ID);
                preferences.end();
                if (written != sizeof(uint8_t))
                {
                    Serial.println("ERROR: failed to migrate saved Modbus module address to 2.");
                }
                else
                {
                    ioSlaveId = MODBUS_IO_DEFAULT_SLAVE_ID;
                    Serial.println("Migrated saved Modbus module address from 1 to 2.");
                }
            }
            else
            {
                Serial.println("ERROR: could not open Modbus settings to migrate module address.");
            }
        }
        else
        {
            preferences.end();
        }
    }

    pinMode(MODBUS_IO_RE_PIN, OUTPUT);
    pinMode(MODBUS_IO_DE_PIN, OUTPUT);
    digitalWrite(MODBUS_IO_RE_PIN, LOW);
    digitalWrite(MODBUS_IO_DE_PIN, LOW);

    Serial2.begin(MODBUS_IO_BAUDRATE, SERIAL_8N1,
                  MODBUS_IO_RX_PIN, MODBUS_IO_TX_PIN);

    Serial.printf("Modbus RTU analog bus: module slave=%u, baud=%u RX=%u TX=%u\n",
                  ioSlaveId, MODBUS_IO_BAUDRATE,
                  MODBUS_IO_RX_PIN, MODBUS_IO_TX_PIN);
}

uint8_t getModbusIoSlaveId()
{
    return ioSlaveId;
}

bool setModbusIoSlaveId(uint8_t slaveId)
{
    if (slaveId == 0)
    {
        return false;
    }

    uint8_t previousSlaveId = ioSlaveId;
    Preferences preferences;
    if (!preferences.begin("modbus-io", false))
    {
        return false;
    }
    size_t written = preferences.putUChar("slave", slaveId);
    preferences.end();
    if (written != sizeof(uint8_t))
    {
        return false;
    }

    if (!writeSingleRegister(previousSlaveId, 0x4000, slaveId))
    {
        bool restored = false;
        if (preferences.begin("modbus-io", false))
        {
            restored = preferences.putUChar("slave", previousSlaveId) == sizeof(uint8_t);
            preferences.end();
        }
        if (!restored)
        {
            Serial.println("ERROR: module address write failed and saved address rollback failed.");
        }
        return false;
    }

    ioSlaveId = slaveId;
    return true;
}

bool readAnalogChannels(uint16_t *values)
{
    uint8_t response[64];
    size_t length = 0;
    if (!sendRead(0x04, 0x0000, 8, response, length) ||
        length < 19 || response[1] != 0x04 || response[2] != 16)
    {
        return false;
    }
    for (uint8_t channel = 0; channel < 8; channel++)
    {
        size_t offset = 3 + (channel * 2);
        values[channel] = ((uint16_t)response[offset] << 8) | response[offset + 1];
    }
    return true;
}

bool readChannelRanges(uint16_t *ranges)
{
    uint8_t response[64];
    size_t length = 0;
    if (!sendRead(0x03, 0x1000, 8, response, length) ||
        length < 19 || response[1] != 0x03 || response[2] != 16)
    {
        return false;
    }
    for (uint8_t channel = 0; channel < 8; channel++)
    {
        size_t offset = 3 + (channel * 2);
        ranges[channel] = ((uint16_t)response[offset] << 8) | response[offset + 1];
    }
    return true;
}

bool setChannelRange(uint8_t channel, uint16_t range)
{
    if (channel > 7 || range > 4)
    {
        return false;
    }
    return writeSingleRegister(ioSlaveId, 0x1000 + channel, range);
}

bool pollModbusIo(ModbusIoStatus &status)
{
    status.ioSlaveId = ioSlaveId;
    status.channelsValid = readAnalogChannels(status.channels);
    delay(5);
    status.rangesValid = readChannelRanges(status.ranges);
    return status.channelsValid;
}
