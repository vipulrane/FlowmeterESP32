/**
 * @file ModbusManager.h
 * @brief RS-485 Modbus RTU master driver for reading telemetry and writing flowmeter parameters.
 *
 * Uses half-duplex DE/RE transceiver control over UART2 to communicate with the
 * electromagnetic flowmeter converter.
 */
#ifndef MODBUS_MANAGER_H
#define MODBUS_MANAGER_H

#include <Arduino.h>

/** Configures RS-485 DE/RE GPIO pins, UART2 baud rate, and ModbusMaster callbacks. */
void initModbus();

/** Reads meter configuration registers (22-26: range, units, damping) into `fmData`. */
void readConfigRegisters();

/** Writes flow unit (Reg 24), volume unit (Reg 25), and damping (Reg 26) via Modbus FC16. */
bool writeConfiguration(uint16_t flowUnit, uint16_t volumeUnit, uint16_t damping);

/** Writes a 32-bit flow rate range value starting at `REG_FLOW_RATE_RANGE` (Reg 22-23). */
bool writeFlowRateRange(uint32_t range);

/** Writes minimum flow cutoff/range (`REG_FLOW_MIN`, Reg 22) via Modbus FC16. */
bool writeFlowMin(uint16_t minFlow);

/** Writes maximum flow rate range (`REG_FLOW_MAX`, Reg 23) via Modbus FC16. */
bool writeFlowMax(uint16_t maxFlow);

/** Atomically writes both Min Flow (Reg 22) and Max Flow (Reg 23) in one FC16 transaction. */
bool writeFlowMinMax(uint16_t minFlow, uint16_t maxFlow);

/** Polls live flow, velocity, totalizers, alarms, and configuration registers into `fmData`. */
void updateFlowmeterData();

/** Issues the Modbus totalizer reset command (`REG_TOTALIZER_RESET`, Reg 96). */
bool resetModbusTotalizer();

#endif
