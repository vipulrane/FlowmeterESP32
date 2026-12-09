/**
 * @file WebServerManager.h
 * @brief HTTP routing layer for the local flowmeter dashboard, REST API, and Wi-Fi setup portal.
 */
#ifndef WEB_SERVER_MANAGER_H
#define WEB_SERVER_MANAGER_H

/** Registers HTTP routes (`/`, `/wifi`, `/api/data`, `/api/settings`, etc.) and starts port 80. */
void startWebServer();

/** Processes incoming HTTP client requests in the main loop. */
void handleWebServer();

#endif