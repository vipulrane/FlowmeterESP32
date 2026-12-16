package com.aggavant.flowmeter;

import org.junit.jupiter.api.Test;

import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TenantScopeTest {
    @Test
    void missingDeviceRestrictionMeansCompanyScope() {
        assertTrue(TenantScope.allowsDevice(null, "meter-1"));
    }

    @Test
    void emptyDeviceRestrictionGrantsNoDevices() {
        assertFalse(TenantScope.allowsDevice(Set.of(), "meter-1"));
    }

    @Test
    void explicitDeviceRestrictionDoesNotAllowAnotherDevice() {
        assertTrue(TenantScope.allowsDevice(Set.of("meter-1"), "meter-1"));
        assertFalse(TenantScope.allowsDevice(Set.of("meter-1"), "meter-2"));
    }
}
