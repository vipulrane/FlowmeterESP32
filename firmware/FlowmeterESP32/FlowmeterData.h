#include <Arduino.h>

#ifndef FLOWMETER_DATA_H
#define FLOWMETER_DATA_H

// Holds live telemetry and status matching MODBUS Protocol V1.3.1
struct FlowmeterData
{
    float flowRate;          // Instantaneous Flow Rate (Reg 98-99, SF)
    float totalizer;         // Forward Flow Totalizer (Reg 90-91, SF, m3)
    float reverseTotalizer;  // Reverse Flow Totalizer (Reg 92-93, SF, m3)
    float netTotalizer;      // Net Flow Totalizer = Forward - Reverse (Reg 94-95, SF, m3)
    float velocity;          // Flow Velocity (Reg 100-101, SF, m/s)
    float flowRatio;         // Flow Ratio (Reg 102-103, SF, %)

    uint16_t epdValue;        // Empty Pipe Detection percentage (Reg 104, %)
    uint16_t epdAlarm;        // Empty Pipe Alarm: 0 = Normal, >0 = Alarm (Reg 106)
    uint16_t excitationAlarm; // Excitation Current Alarm: 0 = Normal, >0 = Alarm (Reg 107)

    uint16_t flowRateRangeHigh; // Register 22: Minimum Flow Rate / Range High
    uint16_t flowRateRangeLow;  // Register 23: Maximum Flow Rate / Range Low
    uint32_t flowRateRange;     // Combined (Reg 22 << 16) | Reg 23 for compatibility

    uint16_t flowUnit;        // Flow Rate Unit (Reg 24 / 105: 0=L/h .. 11=t/s)
    uint16_t volumeUnit;      // Volume Unit (Reg 25: 0=0.001L .. 9=1t)
    uint16_t damping;         // Damping Filter in seconds (Reg 26)
};

extern FlowmeterData flowData;

#endif
