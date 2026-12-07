package com.driveup.app

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NativeMapFollowTest {
    @Test fun mapCounterRotatesAndUsesShortestWrap() {
        assertEquals(270.0,Math.toDegrees(replayMapRotation(90.0)),0.0001)
        assertEquals(90.0,Math.toDegrees(replayMapRotation(270.0)),0.0001)
        assertEquals(-2.0,Math.toDegrees(replayMapTurn(1.0,Math.toRadians(1.0))),0.0001)
        assertEquals(2.0,Math.toDegrees(replayMapTurn(359.0,Math.toRadians(359.0))),0.0001)
        for (heading in 0..360) assertTrue(replayMapRotation(heading.toDouble()) in 0.0..(2*Math.PI))
    }
    // Synthetic bridge input; no provider coordinates or device location.
    private fun payload() = JSONObject("""{"owner":"follow-map","routeId":"selected","routeRevision":2,"sequence":1,"position":{"latitude":37.5,"longitude":127},"heading":359,"zoom":18,"headingUp":true,"progress":0.0}""")
    private fun routes() = NativeRouteState(owner="follow-map", revision=2, source="REPLAY", selectedRouteId="selected",
        routes=listOf(MapCandidate("selected", listOf(MapPoint(37.5,127.0),MapPoint(37.51,127.01)))))

    @Test fun acceptsOnlyVisibleSelectedReplayRouteAndCurrentRevision() {
        val p = NativeMapFollow.parse(payload())
        for (wrong in listOf(routes().copy(owner="other"), routes().copy(revision=3),
            routes().copy(selectedRouteId="other"), routes().copy(source="REAL"), routes().copy(routes=emptyList()))) {
            assertFalse(NativeMapFollowGate().accept(p, wrong))
        }
        assertTrue(NativeMapFollowGate().accept(p, routes()))
    }
    @Test fun rejectsDelayedUpdatesAndClearsAtMapExit() {
        val gate = NativeMapFollowGate(); val p = NativeMapFollow.parse(payload())
        assertTrue(gate.accept(p.copy(sequence=3),routes()))
        assertFalse(gate.accept(p.copy(sequence=2),routes()))
        assertFalse(gate.accept(p.copy(sequence=3),routes()))
        assertTrue(gate.accept(p.copy(sequence=4),routes()))
        gate.clear(); assertNull(gate.state)
        assertFalse(gate.accept(p.copy(sequence=5),routes().copy(routes=emptyList())))
    }
    @Test fun realRouteFollowRequiresVerifiedSelectionAndStillChecksOwner() {
        val p = NativeMapFollow.parse(payload())
        val real = routes().copy(source="REAL")
        assertFalse(NativeMapFollowGate().accept(p,real))
        assertTrue(NativeMapFollowGate().accept(p,real,true))
        assertFalse(NativeMapFollowGate().accept(p.copy(owner="old-page"),real,true))
        assertFalse(NativeMapFollowGate().accept(p,real.copy(source="MOCK"),true))
    }
    @Test fun rejectsInvalidCameraAndCoordinates() {
        for (bad in listOf(payload().put("zoom",20), payload().put("heading",361), payload().put("heading","90"),
            payload().put("sequence",1.5), payload().put("headingUp","true"), payload().put("token","unexpected"), payload().put("progress",1.1), payload().put("progress","0.5"),
            payload().put("position",JSONObject("""{"latitude":127,"longitude":37}""")))) {
            assertThrows(Exception::class.java) { NativeMapFollow.parse(bad) }
        }
    }
}
