/**
 * @file Dashboard.h
 * @brief Embedded single-page local web dashboard HTML stored in flash (PROGMEM).
 */
#ifndef DASHBOARD_H
#define DASHBOARD_H

/** Returns a pointer to the static PROGMEM HTML/JS/CSS local dashboard page. */
const char* getDashboardHtml();

#endif