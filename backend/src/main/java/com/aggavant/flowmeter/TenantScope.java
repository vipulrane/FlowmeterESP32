package com.aggavant.flowmeter;

import java.util.Set;

final class TenantScope {
    private TenantScope() { }

    static boolean allowsDevice(Set<String> assignedDeviceIds, String deviceId) {
        return assignedDeviceIds == null || assignedDeviceIds.contains(deviceId);
    }
}
