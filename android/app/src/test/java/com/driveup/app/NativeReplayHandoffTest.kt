package com.driveup.app

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NativeReplayHandoffTest {
    private fun bundle(version: Int = 1) = JSONObject().put("search_id", "s").put("route_id", "r")
        .put("route_version", version).put("route_source", "REAL").put("location_source", "REPLAY")
    @Test fun staleResponsesAndConsumedTicketsCannotOpen() {
        val gate = NativeReplayHandoff()
        val old = gate.begin(); val latest = gate.begin()
        assertFalse(gate.prepare(old, "old", "s", "r", 1, bundle()))
        assertTrue(gate.prepare(latest, "latest", "s", "r", 1, bundle()))
        assertNull(gate.consume("old")); assertNotNull(gate.consume("latest")); assertNull(gate.consume("latest"))
        val next = gate.begin(); gate.invalidate()
        assertFalse(gate.prepare(next, "late", "s", "r", 1, bundle()))
    }
    @Test fun routeAndVersionMustMatchRequestedSelection() {
        val gate = NativeReplayHandoff()
        try { gate.prepare(gate.begin(), "t", "s", "other", 1, bundle()); fail() } catch (_: IllegalArgumentException) { }
        try { gate.prepare(gate.begin(), "t", "s", "r", 1, bundle(2)); fail() } catch (_: IllegalArgumentException) { }
        assertNull(gate.consume("t"))
    }
}
