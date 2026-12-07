package com.driveup.app.diagnostics

import org.junit.Assert.*
import org.junit.Test

class SustainedOverspeedTest {
    private fun fix(ms: Long, speed: Float = 16f, uncertainty: Float = 0.5f) =
        CapturedFix(0.0, 0.0, ms, 3f, speed, 0f, false, uncertainty)

    @Test fun requiresFreshConsecutiveSamplesAndSpacesRepeatedSpeech() {
        val gate = SustainedOverspeed()
        assertFalse(gate.due(50, fix(1000)))
        assertFalse(gate.due(50, fix(2000)))
        assertTrue(gate.due(50, fix(3000)))
        gate.alerted(3000)
        for (ms in 4000L..14000L step 1000L) assertFalse(gate.due(50, fix(ms)))
        assertTrue(gate.due(50, fix(15000)))
    }

    @Test fun uncertainOrInterruptedMeasurementDoesNotWarnOnOldLimit() {
        val gate = SustainedOverspeed()
        assertFalse(gate.due(50, fix(1000)))
        assertFalse(gate.due(50, fix(2000, uncertainty = 4f)))
        assertFalse(gate.due(50, fix(3000)))
        assertFalse(gate.due(40, fix(4000)))
        assertFalse(gate.due(40, fix(4000)))
        assertFalse(gate.due(40, fix(7000)))
        gate.reset()
        assertFalse(gate.due(40, fix(8000)))
    }
    @Test fun delayedSpokenReminderRequiresRecentEvidenceForSameRoadLimit() {
        val gate = SustainedOverspeed()
        for(t in 1..3) gate.due(50,fix(t*1000L))
        assertTrue(gate.current(50,4360))
        assertFalse(gate.current(30,4360))
        assertFalse(gate.current(50,6000))
        gate.due(50, fix(4500,speed=8f))
        assertFalse(gate.current(50,4600))
    }
}
