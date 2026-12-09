#ifndef REGISTERS_H
#define REGISTERS_H

// ====================================================================
// Electromagnetic Flowmeter MODBUS Communication Protocol V1.3.1
// ====================================================================

// -------- 4.1 Frequently-used Registers List --------

// 4-Byte Single-Precision Floating-Point (IEEE 754, SF - 2 registers each)
#define REG_TOTALIZER             90   // PLC 40091: Totalized Value of Forward Flow (m3)
#define REG_FORWARD_TOTALIZER     90   // Alias for forward totalizer
#define REG_REVERSE_TOTALIZER     92   // PLC 40093: Totalized Value of Reverse Flow (m3)
#define REG_NET_TOTALIZER         94   // PLC 40095: Flow Total Data (forward minus reverse) (m3)

#define REG_TOTALIZER_RESET       96   // PLC 40097: Totalizer Reset (4-byte DW, RW)

#define REG_FLOW_RATE             98   // PLC 40099: Instantaneous Flow Rate (unit in Reg 105/24)
#define REG_VELOCITY             100   // PLC 40101: Flow Velocity (m/s)
#define REG_FLOW_RATIO           102   // PLC 40103: Flow Ratio (%)

// 2-Byte Integer Registers (W - 1 register each, Read Only)
#define REG_EPD_VALUE            104   // PLC 40105: Empty Pipe Detecting Value (%)
#define REG_FLOW_RATE_UNIT_RO    105   // PLC 40106: Flow Rate Unit (0..11)
#define REG_EPD_ALARM            106   // PLC 40107: Empty Pipe Alarm (0=Normal, >0=Alarm)
#define REG_EXCITATION_ALARM     107   // PLC 40108: Excitation Current Alarm (0=Normal, >0=Alarm)

// -------- 4.2 Full Registers List (Configuration & Status) --------
#define REG_SYSTEM_ALARM          12   // PLC 40013: System Alarm (1 byte)
#define REG_FLOW_DIRECTION        13   // PLC 40014: Flow Direction (0=Forward, 1=Reverse)
#define REG_PIPE_DIAMETER         21   // PLC 40022: Pipe Diameter (mm)
#define REG_FLOW_MIN              22   // PLC 40023: Minimum Flow Rate / Lower Limit
#define REG_FLOW_MAX              23   // PLC 40024: Maximum Flow Rate / Upper Limit
#define REG_FLOW_RATE_RANGE       22   // Alias for start of 22-23 range pair
#define REG_FLOW_UNIT             24   // PLC 40025: Flow Rate Unit (0: L/h..11: t/s)
#define REG_VOLUME_UNIT           25   // PLC 40026: Volume Unit (0: 0.001L..9: 1t)
#define REG_DAMPING               26   // PLC 40027: Damping Period (seconds)
#define REG_SENSOR_COEFF          27   // PLC 40028: Sensor Coefficient (W*10000)
#define REG_EXCITATION_FREQ       28   // PLC 40029: Excitation Frequency (Hz)

#endif
