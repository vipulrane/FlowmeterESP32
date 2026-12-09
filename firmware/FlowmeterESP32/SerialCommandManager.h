/**
 * @file SerialCommandManager.h
 * @brief USB Serial provisioning parser (115200 baud) for factory tools and handheld barcode scanners.
 */
#ifndef SERIAL_COMMAND_MANAGER_H
#define SERIAL_COMMAND_MANAGER_H

#include <Arduino.h>

/** Initializes the serial command receiver (assumes Serial is already started at 115200 baud). */
void initSerialCommands();

/** Non-blocking line reader that dispatches `SET:*`, `GET:CONFIG`, barcode, and JSON commands. */
void handleSerialCommands();

#endif
