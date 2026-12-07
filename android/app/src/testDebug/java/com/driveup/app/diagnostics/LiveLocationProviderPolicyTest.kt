package com.driveup.app.diagnostics

import org.junit.Assert.*
import org.junit.Test

class LiveLocationProviderPolicyTest {
    @Test fun api31AndLaterPreferEnabledFrameworkFusedEvenWithoutGnss() {
        for (api in listOf(31, 36)) {
            assertEquals("fused", LiveLocationProviderPolicy.select(api, true, true))
            assertEquals("fused", LiveLocationProviderPolicy.select(api, true, false))
        }
    }
    @Test fun missingOrDisabledFusedFallsBackOnlyToEnabledGps() {
        assertEquals("gps", LiveLocationProviderPolicy.select(36, false, true))
        assertNull(LiveLocationProviderPolicy.select(36, false, false))
    }
    @Test fun olderAndroidNeverUsesUnexposedFusedProvider() {
        for (fused in listOf(false, true)) {
            assertEquals("gps", LiveLocationProviderPolicy.select(30, fused, true))
            assertNull(LiveLocationProviderPolicy.select(30, fused, false))
        }
    }
}
