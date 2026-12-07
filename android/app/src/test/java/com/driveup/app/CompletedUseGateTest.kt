package com.driveup.app

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CompletedUseGateTest {
    private val search = "00000000-1111-2222-3333-444444444444"
    private fun live() = JSONObject().put("token","guide-a").put("search_id",search)
        .put("route_id","selected").put("location_source","LIVE").put("state","RUNNING").put("progress",0.4)
    @Test fun onlyTheSameClosedLiveRouteCanBeReported() {
        val gate=CompletedUseGate()
        assertFalse(gate.availableFor("guide-a"))
        gate.closed(live())
        assertTrue(gate.accepts("guide-a",search,"selected"))
        assertFalse(gate.accepts("guide-b",search,"selected"))
        assertFalse(gate.accepts("guide-a",search,"other"))
        gate.closed(null) // close acknowledgment retry
        assertTrue(gate.availableFor("guide-a"))
        gate.reset()
        assertFalse(gate.availableFor("guide-a"))
    }
    @Test fun mixedReplayUncertainAndTransientSearchesAreNeverEligible() {
        val gate=CompletedUseGate()
        gate.replayRequested()
        gate.closed(live())
        assertFalse(gate.availableFor("guide-a"))
        for (snapshot in listOf(live().put("location_source","REPLAY"),
            live().put("state","PAUSED"),live().put("progress",JSONObject.NULL),
            live().put("search_id","replay-123"))) {
            gate.reset()
            gate.closed(snapshot)
            assertFalse(gate.availableFor("guide-a"))
        }
    }
}
