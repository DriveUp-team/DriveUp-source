package com.driveup.app.diagnostics

import com.driveup.app.MapPoint
import org.junit.Assert.*
import org.junit.Test

class RouteArrivalGateTest {
    private val token = MatchToken(1, "synthetic", "route", 1, ProbeSource.LIVE)
    private val goal = MapPoint(0.0, 0.0)
    private fun fix(metres: Double, t: Long = 1000) =
        CapturedFix(Math.toDegrees(metres / 6371000.0), 0.0, t, 20f, 12f, null, false)

    @Test fun aSingleFreshFixAtOrInsideSeventyMetresTriggersOnce() {
        for (distance in listOf(0.0, 69.99, 70.0)) {
            val gate = RouteArrivalGate(); gate.start(token, goal)
            assertTrue(gate.observe(token, fix(distance), 1000))
            assertFalse(gate.observe(token, fix(0.0, 2000), 2000))
        }
    }

    @Test fun stationaryOrMovingOutsideRadiusNeverTriggers() {
        val gate = RouteArrivalGate(); gate.start(token, goal)
        for (i in 1..5) {
            val t = i*1000L
            assertFalse(gate.observe(token, fix(70.01, t).copy(speedMps = if (i < 3) 0f else 15f), t))
        }
        assertTrue(gate.observe(token, fix(69.9, 6000), 6000))
    }

    @Test fun staleMockInaccurateMissingDestinationAndWrongRouteCannotEndGuidance() {
        for (invalid in listOf(fix(0.0).copy(mocked=true),fix(0.0).copy(accuracyM=20.01f),
            fix(0.0).copy(accuracyM=0f),fix(0.0).copy(accuracyM=Float.NaN),
            fix(0.0).copy(latitude=Double.NaN),fix(0.0, -1),fix(0.0, 7000))) {
            val g=RouteArrivalGate();g.start(token,goal);assertFalse(g.observe(token,invalid,1000))
        }
        val g=RouteArrivalGate();g.start(token,goal)
        assertFalse(g.observe(token,fix(0.0),7000))
        assertFalse(g.observe(token.copy(version=2),fix(0.0,7000),7000))
        g.start(token,null);assertFalse(g.observe(token,fix(0.0),1000))
        val replay=token.copy(source=ProbeSource.REPLAY)
        g.start(replay,goal);assertFalse(g.observe(replay,fix(0.0),1000))
    }
}
