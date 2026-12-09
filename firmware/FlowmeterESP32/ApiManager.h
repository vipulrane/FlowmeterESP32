/**
 * @file ApiManager.h
 * @brief Local HTTP REST API handlers for live flowmeter telemetry and configuration.
 *
 * Exposes `/api/data` (GET JSON snapshot) and `/api/settings` (POST Modbus FC16 writes)
 * through the shared WebServer instance when connected in STA/AP mode.
 */
#ifndef API_MANAGER_H
#define API_MANAGER_H

/** Serves live Modbus telemetry, alarm states, and device identity as JSON (`GET /api/data`). */
void handleData();

/** Validates and writes flowmeter range, unit, and damping parameters over Modbus (`POST /api/settings`). */
void handleSettings();

#endif