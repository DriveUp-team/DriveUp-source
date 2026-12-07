package com.driveup.app

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NativeMapTouchGuardTest {
    private val map = listOf(0f, 0f, 390f, 844f)
    private fun rect(x: Any = 12, y: Any = 12, width: Any = 366, height: Any = 166) =
        JSONObject().put("x", x).put("y", y).put("width", width).put("height", height)
    private fun layout(vararg rectangles: JSONObject) = JSONObject().put("blocked", JSONArray(rectangles.toList()))

    @Test fun cardsStayInWebViewWhileTheOpenMapReceivesGestures() {
        val overlays = NativeMapTouchGuard.overlays(layout(rect(), rect(0, 510, 390, 334)), 390f, 844f)
        assertFalse(NativeMapTouchGuard.mapReceives(330f, 44f, map, overlays)) // Finish button
        assertFalse(NativeMapTouchGuard.mapReceives(100f, 700f, map, overlays)) // Bottom controls
        assertTrue(NativeMapTouchGuard.mapReceives(195f, 350f, map, overlays))
        assertFalse(NativeMapTouchGuard.mapReceives(391f, 350f, map, overlays))
    }

    @Test fun theNewLandscapeMaskReplacesThePortraitControls() {
        val overlays = NativeMapTouchGuard.overlays(layout(rect(12, 12, 320, 165), rect(511, 12, 321, 366)), 844f, 390f)
        val landscape = listOf(0f, 0f, 844f, 390f)
        assertFalse(NativeMapTouchGuard.mapReceives(700f, 250f, landscape, overlays))
        assertTrue(NativeMapTouchGuard.mapReceives(400f, 250f, landscape, overlays))
    }

    @Test fun oldMapLayoutsRemainSupportedWithoutAnOverlayMask() {
        assertTrue(NativeMapTouchGuard.overlays(JSONObject(), 390f, 844f).isEmpty())
        assertTrue(NativeMapTouchGuard.mapReceives(195f, 350f, map, emptyList()))
    }

    @Test fun invalidOrUnboundedMasksAreRejected() {
        for (rectangle in listOf(rect(x = "12"), rect(y = -1), rect(width = 0), rect(width = 10000), rect().put("other", 1))) {
            assertThrows(Exception::class.java) { NativeMapTouchGuard.overlays(layout(rectangle), 390f, 844f) }
        }
        assertThrows(Exception::class.java) { NativeMapTouchGuard.overlays(layout(*Array(9) { rect() }), 390f, 844f) }
        assertThrows(Exception::class.java) { NativeMapTouchGuard.overlays(JSONObject().put("blocked", "invalid"), 390f, 844f) }
        assertFalse(NativeMapTouchGuard.mapReceives(Float.NaN, 350f, map, emptyList()))
    }
}
