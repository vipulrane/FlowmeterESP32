#ifndef MODBUS_IO_MANAGER_H
#define MODBUS_IO_MANAGER_H

#include <Arduino.h>

struct ModbusIoStatus
{
    uint16_t channels[8] = {0};
    uint16_t ranges[8] = {0};
    uint8_t ioSlaveId = 0;
    bool channelsValid = false;
    bool rangesValid = false;
};

void initModbusIo();
uint8_t getModbusIoSlaveId();
bool setModbusIoSlaveId(uint8_t slaveId);
bool readAnalogChannels(uint16_t *values);
bool readChannelRanges(uint16_t *ranges);
bool setChannelRange(uint8_t channel, uint16_t range);
bool pollModbusIo(ModbusIoStatus &status);

#endif
