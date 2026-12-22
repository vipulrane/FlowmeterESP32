#ifndef TELEMETRY_SUMMARY_H
#define TELEMETRY_SUMMARY_H


#include <Arduino.h>

struct TelemetrySummary
{
    uint64_t eventTimeMs;
    uint64_t periodStartMs;
    float currentFlowRate;
    float averageFlowRate;
    float minimumFlowRate;
    float maximumFlowRate;
    float totalizer;
    float totalizerDelta;
    float averageVelocity;
    uint16_t flowUnit;
    uint16_t volumeUnit;
    uint16_t epdAlarm;
    uint16_t excitationAlarm;
    uint32_t alarmCount;
    uint32_t sampleCount;
    uint32_t sequence;
    const char *dataQuality;
};

#endif
