package com.driveup.app

import org.junit.Assert.assertEquals
import org.junit.Test

class RouteComparisonFramingTest {
    @Test fun reservesRoomForTheScaledPinBelowTheTrafficLegend() {
        assertEquals(LiveGuidancePadding(top = 250, bottom = 450),
            comparisonMapPadding(height = 1200, covered = 450, mapDpScale = 1.4f, density = 3f))
    }

    @Test fun expandedSheetStillLeavesRoomInThePaddedViewport() {
        assertEquals(LiveGuidancePadding(top = 60, bottom = 1020),
            comparisonMapPadding(height = 1200, covered = 1020, mapDpScale = 1.4f, density = 3f))
    }
}
