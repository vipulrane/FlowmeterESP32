/**
 * @file WebServerInstance.h
 * @brief Shared HTTP WebServer (port 80) declaration used across web, API, and Wi-Fi modules.
 */
#ifndef WEB_SERVER_INSTANCE_H
#define WEB_SERVER_INSTANCE_H

#include <WebServer.h>

/** Global HTTP server instance shared by WebServerManager, ApiManager, and WifiManager. */
extern WebServer server;

#endif