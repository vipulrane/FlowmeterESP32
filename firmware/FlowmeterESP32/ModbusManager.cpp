#include "ModbusManager.h"

#include <ModbusMaster.h>

#include "FlowmeterData.h"
#include "DeviceConfig.h"
#include "Config.h"
#include "Registers.h"

ModbusMaster node;

// Helper to decode 32-bit IEEE 754 float from 2 Modbus 16-bit registers (High word first)
static inline float decodeFloat(uint16_t high, uint16_t low)
{
    uint32_t raw = ((uint32_t)high << 16) | low;
    float val;
    memcpy(&val, &raw, sizeof(val));
    return val;
}

//-------------------------------------------------
// RS485 Direction Control
//-------------------------------------------------

void preTransmission()
{
    digitalWrite(MAX485_RE, HIGH);
    digitalWrite(MAX485_DE, HIGH);
    delayMicroseconds(50);
}

void postTransmission()
{
    Serial2.flush(); // Ensure all bytes are physically transmitted
    delayMicroseconds(50);
    digitalWrite(MAX485_RE, LOW);
    digitalWrite(MAX485_DE, LOW);
}

//-------------------------------------------------
// Initialization
//-------------------------------------------------

void initModbus()
{
    pinMode(MAX485_RE, OUTPUT);
    pinMode(MAX485_DE, OUTPUT);

    digitalWrite(MAX485_RE, LOW);
    digitalWrite(MAX485_DE, LOW);

    uint32_t baud = (deviceConfig.modbusBaud > 0) ? deviceConfig.modbusBaud : MODBUS_BAUDRATE;
    uint8_t slaveId = (deviceConfig.modbusSlaveId > 0) ? deviceConfig.modbusSlaveId : MODBUS_SLAVE_ID;

    Serial2.begin(
        baud,
        SERIAL_8N1,
        MODBUS_RX,
        MODBUS_TX
    );

    node.begin(slaveId, Serial2);

    node.preTransmission(preTransmission);
    node.postTransmission(postTransmission);

    Serial.printf("ℹ️ Modbus initialized on Serial2: Slave ID=%u, Baud=%u\n", slaveId, baud);
}

//-------------------------------------------------
// Config Register Batch Read (Registers 22..26)
//-------------------------------------------------

bool readConfigRegisters()
{
    // Batch read 5 consecutive registers starting at 22:
    //   22: Flow Rate Range High
    //   23: Flow Rate Range Low
    //   24: Flow Rate Unit
    //   25: Volume Unit
    //   26: Damping Period
    uint8_t result = node.readHoldingRegisters(REG_FLOW_RATE_RANGE, 5);

    if (result == node.ku8MBSuccess)
    {
        flowData.flowRateRangeHigh = node.getResponseBuffer(0);
        flowData.flowRateRangeLow  = node.getResponseBuffer(1);
        flowData.flowRateRange     = ((uint32_t)flowData.flowRateRangeHigh << 16) | flowData.flowRateRangeLow;

        flowData.flowUnit   = node.getResponseBuffer(2);
        flowData.volumeUnit = node.getResponseBuffer(3);
        flowData.damping    = node.getResponseBuffer(4);
        Serial.printf("✅ Config registers read! Range Reg22=0x%04X, Reg23=0x%04X (Total=%u)\n",
                      flowData.flowRateRangeHigh, flowData.flowRateRangeLow, flowData.flowRateRange);
        return true;
    }
    else
    {
        // Fallback: Read 3 registers starting at 24 (Flow Unit, Volume Unit, Damping)
        result = node.readHoldingRegisters(REG_FLOW_UNIT, 3);
        if (result == node.ku8MBSuccess)
        {
            flowData.flowUnit   = node.getResponseBuffer(0);
            flowData.volumeUnit = node.getResponseBuffer(1);
            flowData.damping    = node.getResponseBuffer(2);
            Serial.println("✅ Config registers 24-26 read successfully!");
        }
        else
        {
            Serial.print("⚠️ Config read failed, Modbus Error: 0x");
            Serial.println(result, HEX);
        }
    }
    return false;
}

//-------------------------------------------------
// Flow Min / Max Writes (Registers 22 & 23, FC16)
//-------------------------------------------------

bool writeFlowMinMax(uint16_t minFlow, uint16_t maxFlow)
{
    node.clearTransmitBuffer();
    node.setTransmitBuffer(0, minFlow);
    node.setTransmitBuffer(1, maxFlow);

    uint8_t result = node.writeMultipleRegisters(REG_FLOW_MIN, 2);

    Serial.printf("Modbus FC16 Write Min/Max: Reg22(Min)=%u, Reg23(Max)=%u -> Result: 0x%02X\n",
                  minFlow, maxFlow, result);

    if (result == node.ku8MBSuccess)
    {
        flowData.flowRateRangeHigh = minFlow;
        flowData.flowRateRangeLow  = maxFlow;
        flowData.flowRateRange     = ((uint32_t)minFlow << 16) | maxFlow;
        return true;
    }

    // Fallback: Individual FC16 writes
    node.clearTransmitBuffer();
    node.setTransmitBuffer(0, minFlow);
    uint8_t r1 = node.writeMultipleRegisters(REG_FLOW_MIN, 1);
    delay(50);

    node.clearTransmitBuffer();
    node.setTransmitBuffer(0, maxFlow);
    uint8_t r2 = node.writeMultipleRegisters(REG_FLOW_MAX, 1);
    delay(50);

    if (r1 == node.ku8MBSuccess) flowData.flowRateRangeHigh = minFlow;
    if (r2 == node.ku8MBSuccess) flowData.flowRateRangeLow  = maxFlow;
    flowData.flowRateRange = ((uint32_t)flowData.flowRateRangeHigh << 16) | flowData.flowRateRangeLow;

    return (r1 == node.ku8MBSuccess && r2 == node.ku8MBSuccess);
}

bool writeFlowMin(uint16_t minFlow)
{
    node.clearTransmitBuffer();
    node.setTransmitBuffer(0, minFlow);
    uint8_t result = node.writeMultipleRegisters(REG_FLOW_MIN, 1);
    Serial.printf("Modbus FC16 Write Reg22(Min)=%u -> Result: 0x%02X\n", minFlow, result);
    if (result == node.ku8MBSuccess)
    {
        flowData.flowRateRangeHigh = minFlow;
        flowData.flowRateRange     = ((uint32_t)flowData.flowRateRangeHigh << 16) | flowData.flowRateRangeLow;
        return true;
    }
    return false;
}

bool writeFlowMax(uint16_t maxFlow)
{
    node.clearTransmitBuffer();
    node.setTransmitBuffer(0, maxFlow);
    uint8_t result = node.writeMultipleRegisters(REG_FLOW_MAX, 1);
    Serial.printf("Modbus FC16 Write Reg23(Max)=%u -> Result: 0x%02X\n", maxFlow, result);
    if (result == node.ku8MBSuccess)
    {
        flowData.flowRateRangeLow = maxFlow;
        flowData.flowRateRange    = ((uint32_t)flowData.flowRateRangeHigh << 16) | flowData.flowRateRangeLow;
        return true;
    }
    return false;
}

bool writeFlowRateRange(uint32_t range)
{
    uint16_t high = (range >> 16) & 0xFFFF;
    uint16_t low  = range & 0xFFFF;
    return writeFlowMinMax(high, low);
}

//-------------------------------------------------
// Write Functions (Strictly Function Code 16 / 0x10)
//-------------------------------------------------

bool writeConfiguration(uint16_t flowUnit, uint16_t volumeUnit, uint16_t damping)
{
    // Write all 3 consecutive registers (24, 25, 26) using FC16 (0x10)
    node.clearTransmitBuffer();
    node.setTransmitBuffer(0, flowUnit);
    node.setTransmitBuffer(1, volumeUnit);
    node.setTransmitBuffer(2, damping);

    uint8_t result = node.writeMultipleRegisters(REG_FLOW_UNIT, 3);

    Serial.print("Modbus FC16 Batch Write Result: 0x");
    Serial.println(result, HEX);

    if (result == node.ku8MBSuccess)
    {
        return true;
    }

    // Fallback: Write one by one using FC16 (0x10) with 50ms EEPROM commit delay
    Serial.println("Batch write failed, trying individual FC16 writes...");

    node.clearTransmitBuffer();
    node.setTransmitBuffer(0, flowUnit);
    uint8_t res1 = node.writeMultipleRegisters(REG_FLOW_UNIT, 1);
    delay(50);

    node.clearTransmitBuffer();
    node.setTransmitBuffer(0, volumeUnit);
    uint8_t res2 = node.writeMultipleRegisters(REG_VOLUME_UNIT, 1);
    delay(50);

    node.clearTransmitBuffer();
    node.setTransmitBuffer(0, damping);
    uint8_t res3 = node.writeMultipleRegisters(REG_DAMPING, 1);
    delay(50);

    return (res1 == node.ku8MBSuccess && res2 == node.ku8MBSuccess && res3 == node.ku8MBSuccess);
}

// Totalizer Reset Function (Register 96, 4-bytes DW)
bool resetModbusTotalizer()
{
    node.clearTransmitBuffer();
    node.setTransmitBuffer(0, 0x0000);
    node.setTransmitBuffer(1, 0x0000);

    uint8_t res = node.writeMultipleRegisters(REG_TOTALIZER_RESET, 2);
    Serial.print("Totalizer reset result: 0x");
    Serial.println(res, HEX);
    return (res == node.ku8MBSuccess);
}

//-------------------------------------------------
// High-Speed Polling Routine (MODBUS Protocol V1.3.1)
//-------------------------------------------------

void updateFlowmeterData()
{
    // -------------------------------------------------------------
    // 1. Read Flow Rate, Velocity, Ratio & Alarms (Registers 98..107)
    // -------------------------------------------------------------
    // Request 10 registers in one batch:
    //   98..99:  Flow Rate (SF)
    //   100..101: Velocity (SF, m/s)
    //   102..103: Flow Ratio (SF, %)
    //   104:      EPD Value (W, %)
    //   105:      Flow Rate Unit (W, RO)
    //   106:      EPD Alarm (W, 0=normal, >0=alarm)
    //   107:      Excitation Current Alarm (W, 0=normal, >0=alarm)
    uint8_t result = node.readHoldingRegisters(REG_FLOW_RATE, 10);

    if (result == node.ku8MBSuccess)
    {
        flowData.flowRate        = decodeFloat(node.getResponseBuffer(0), node.getResponseBuffer(1));
        flowData.velocity        = decodeFloat(node.getResponseBuffer(2), node.getResponseBuffer(3));
        flowData.flowRatio       = decodeFloat(node.getResponseBuffer(4), node.getResponseBuffer(5));
        flowData.epdValue        = node.getResponseBuffer(6);
        flowData.flowUnit        = node.getResponseBuffer(7);
        flowData.epdAlarm        = node.getResponseBuffer(8);
        flowData.excitationAlarm = node.getResponseBuffer(9);
    }
    else
    {
        // Fallback: Read only 4 registers (98..101: Flow Rate and Velocity)
        result = node.readHoldingRegisters(REG_FLOW_RATE, 4);
        if (result == node.ku8MBSuccess)
        {
            flowData.flowRate = decodeFloat(node.getResponseBuffer(0), node.getResponseBuffer(1));
            flowData.velocity = decodeFloat(node.getResponseBuffer(2), node.getResponseBuffer(3));
        }
        else
        {
            static unsigned long lastErrPrint = 0;
            if (millis() - lastErrPrint > 3000)
            {
                lastErrPrint = millis();
                Serial.print("⚠️ Live telemetry read failed, Modbus Code: 0x");
                Serial.print(result, HEX);
                if (result == 0xE2) Serial.println(" (ku8MBResponseTimedOut - Flowmeter did not reply. Check A/B wiring, 5V power, and Slave ID)");
                else if (result == 0xE3) Serial.println(" (ku8MBInvalidCRC - Check Baudrate/Noise)");
                else if (result == 0xE0) Serial.println(" (ku8MBInvalidSlaveID)");
                else Serial.println();
            }
            return;
        }
    }

    delay(5);

    // -------------------------------------------------------------
    // 2. Read Totalizers: Forward, Reverse, Net (Registers 90..95)
    // -------------------------------------------------------------
    // Request 6 registers in one batch:
    //   90..91: Forward Totalizer (SF, m3)
    //   92..93: Reverse Totalizer (SF, m3)
    //   94..95: Net Flow Total Data (SF, m3)
    result = node.readHoldingRegisters(REG_TOTALIZER, 6);

    if (result == node.ku8MBSuccess)
    {
        flowData.totalizer        = decodeFloat(node.getResponseBuffer(0), node.getResponseBuffer(1));
        flowData.reverseTotalizer = decodeFloat(node.getResponseBuffer(2), node.getResponseBuffer(3));
        flowData.netTotalizer     = decodeFloat(node.getResponseBuffer(4), node.getResponseBuffer(5));
    }
    else
    {
        // Fallback: Read only 2 registers (90..91: Forward Totalizer)
        result = node.readHoldingRegisters(REG_TOTALIZER, 2);
        if (result == node.ku8MBSuccess)
        {
            flowData.totalizer = decodeFloat(node.getResponseBuffer(0), node.getResponseBuffer(1));
            flowData.netTotalizer = flowData.totalizer;
        }
    }

    // -------------------------------------------------------------
    // 3. Periodically sync unit and damping registers (every 5 seconds)
    // -------------------------------------------------------------
    static unsigned long lastConfigRead = 0;
    if (millis() - lastConfigRead >= 5000 || flowData.flowUnit == 0)
    {
        lastConfigRead = millis();
        readConfigRegisters();
    }
}
