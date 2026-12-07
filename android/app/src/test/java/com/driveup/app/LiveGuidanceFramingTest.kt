package com.driveup.app

import org.junit.Assert.*
import org.junit.Test

class LiveGuidanceFramingTest {
    @Test fun portraitAnchorShowsMoreRoadAheadAndKeepsFooterVisible() {
        val padding = liveGuidancePadding(1170, 2532, 3f, listOf(
            NativeMapOverlay(12f, 12f, 366f, 170f),
            NativeMapOverlay(0f, 714f, 390f, 130f)
        ))
        val markerY = (2532 + padding.top - padding.bottom) / 2f / 3f
        assertEquals(390, padding.bottom)
        assertTrue(markerY in 590f..610f)
    }

    @Test fun expandedFooterDoesNotCoverTheMarker() {
        val padding = liveGuidancePadding(320, 560, 1f, listOf(
            NativeMapOverlay(12f, 12f, 296f, 160f),
            NativeMapOverlay(0f, 318f, 320f, 242f)
        ))
        val markerY = (560 + padding.top - padding.bottom) / 2f
        assertTrue(markerY in 275f..295f)
        assertTrue(padding.top + padding.bottom < 560)
    }

    @Test fun wideSidePanelsDoNotShiftTheCameraVertically() {
        val sidePanels = listOf(
            NativeMapOverlay(12f, 12f, 300f, 190f),
            NativeMapOverlay(552f, 264f, 280f, 114f)
        )
        assertEquals(liveGuidancePadding(844, 390, 1f, emptyList()),
            liveGuidancePadding(844, 390, 1f, sidePanels))
    }
}
