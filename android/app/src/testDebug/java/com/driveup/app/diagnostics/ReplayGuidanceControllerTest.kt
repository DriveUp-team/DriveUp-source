package com.driveup.app.diagnostics

import org.junit.Assert.*
import org.junit.Test

class ReplayGuidanceControllerTest {
    private class Sink : ReplayGuidanceSink {
        var subscriptions = 0; var removals = 0; var cancels = 0
        val voices = mutableListOf<Triple<ReplayToken, String, String>>()
        override fun subscribe(token: ReplayToken) { subscriptions++ }
        override fun unsubscribe() { removals++ }
        override fun cancelVoice() { cancels++ }
        override fun speak(token: ReplayToken, guideId: String, stage: String) { voices.add(Triple(token, guideId, stage)) }
    }
    private val sink = Sink()
    private val controller = ReplayGuidanceController(sink)
    private fun route(session: String = "s1", id: String = "r1", version: Long = 1) = ReplayRoute(session, id, version, listOf("g1", "g2"))
    private fun start() = controller.start(route(), true)
    private fun ready(token: ReplayToken, time: Long = 1000) {
        assertTrue(controller.location(token, time, time, 5f, true))
        assertTrue(controller.selectGuide(token, "g1"))
    }

    @Test fun permissionDenialDoesNotSubscribeOrSpeak() {
        val token = controller.start(route(), false)
        assertEquals(0, sink.subscriptions)
        assertFalse(controller.location(token, 1000, 1000, 5f, true))
        assertFalse(controller.voice(token, "g1", "NEAR", 1000))
    }
    @Test fun freshLocationAndSameGuideStageSpeakOnlyOnce() {
        val token = start(); ready(token)
        assertTrue(controller.voice(token, "g1", "PREPARE", 1000))
        assertFalse(controller.voice(token, "g1", "PREPARE", 1001))
        assertTrue(controller.voice(token, "g1", "NEAR", 1002))
        assertEquals(2, sink.voices.size)
    }
    @Test fun expiredLocationWithoutNewInputStopsVoice() {
        val token = start(); ready(token)
        assertTrue(controller.voice(token, "g1", "NEAR", 6000))
        assertFalse(controller.voice(token, "g1", "PREPARE", 6001))
        assertEquals(ReplayGuidanceState.LOCATION_UNCERTAIN, controller.state)
    }
    @Test fun invalidOrLiveInputNeverBecomesReplayGuidance() {
        val token = start()
        for ((time, now, accuracy, replay) in listOf(
            listOf(1000L, 6001L, 5f, true), listOf(1000L, 1000L, Float.NaN, true),
            listOf(1000L, 1000L, 31f, true), listOf(1001L, 1000L, 5f, true),
            listOf(1000L, 1000L, 5f, false))) {
            assertFalse(controller.location(token, time as Long, now as Long, accuracy as Float, replay as Boolean))
        }
        assertEquals(0, sink.voices.size)
    }
    @Test fun outOfOrderLocationDoesNotOverwriteCurrentState() {
        val token = start(); ready(token, 2000)
        assertFalse(controller.location(token, 1000, 2000, 100f, true))
        assertTrue(controller.voice(token, "g1", "NEAR", 2001))
    }
    @Test fun wrongGuideStageAndPassedGuideAreRejected() {
        val token = start(); ready(token)
        assertFalse(controller.selectGuide(token, "unknown"))
        assertFalse(controller.voice(token, "g2", "NEAR", 1001))
        assertFalse(controller.voice(token, "g1", "INVALID", 1001))
        assertTrue(controller.selectGuide(token, "g2"))
        assertTrue(controller.voice(token, "g2", "NEAR", 1001))
        assertFalse(controller.voice(token, "g2", "PREPARE", 1002))
        assertFalse(controller.selectGuide(token, "g1"))
        assertFalse(controller.voice(token, "g1", "NEAR", 1001))
    }
    @Test fun permissionRevocationInvalidatesQueuedCallbacks() {
        val old = start(); ready(old)
        controller.permission(false)
        assertEquals(1, sink.removals)
        controller.permission(true)
        assertFalse(controller.location(old, 1001, 1001, 5f, true))
        assertFalse(controller.voice(old, "g1", "NEAR", Long.MAX_VALUE))
        ready(controller.token!!, 2000)
        assertEquals(ReplayGuidanceState.NAVIGATING, controller.state)
    }
    @Test fun onlyLatestRerouteAppliesAndNeedsNewLocation() {
        val old = start(); ready(old)
        val first = controller.beginReroute()!!
        val latest = controller.beginReroute()!!
        assertFalse(controller.applyReroute(first, route(id="old-result", version=2)))
        assertFalse(controller.location(old, 1001, 1001, 5f, true))
        assertTrue(controller.applyReroute(latest, route(id="new", version=2)))
        assertEquals(ReplayGuidanceState.READY, controller.state)
        assertFalse(controller.voice(old, "g1", "NEAR", Long.MAX_VALUE))
        assertFalse(controller.voice(controller.token!!, "g1", "NEAR", 2000))
        ready(controller.token!!, 2000)
        assertTrue(controller.voice(controller.token!!, "g1", "NEAR", 2000))
    }
    @Test fun rerouteCannotChangeSessionOrRollbackVersion() {
        val token = start(); ready(token)
        val request = controller.beginReroute()!!
        assertFalse(controller.applyReroute(request, route(session="other", version=2)))
        assertFalse(controller.applyReroute(request, route(version=1)))
        assertTrue(controller.applyReroute(request, route(version=2)))
    }
    @Test fun failureKeepsOriginalRouteAndRequiresFreshInput() {
        val token = start(); ready(token)
        val first = controller.beginReroute()!!
        val latest = controller.beginReroute()!!
        assertFalse(controller.rerouteFailed(first))
        assertTrue(controller.rerouteFailed(latest))
        assertEquals("r1", controller.route!!.routeId)
        assertFalse(controller.voice(token, "g1", "NEAR", 1000))
        assertFalse(controller.location(token, 1001, 2000, 5f, true))
        ready(controller.token!!, 2000)
        assertTrue(controller.voice(controller.token!!, "g1", "NEAR", 2000))
    }
    @Test fun stopDiscardsPendingRerouteAndAllCallbacksIdempotently() {
        val token = start(); ready(token)
        val pending = controller.beginReroute()!!
        controller.stop(); val removed = sink.removals; val cancelled = sink.cancels
        controller.stop()
        assertEquals(removed, sink.removals); assertEquals(cancelled, sink.cancels)
        assertFalse(controller.applyReroute(pending, route(version=2)))
        assertFalse(controller.location(token, 2000, 2000, 5f, true))
        assertFalse(controller.voice(token, "g1", "NEAR", 2000))
        controller.permission(true)
        assertEquals(ReplayGuidanceState.STOPPED, controller.state)
    }
    @Test fun oldSessionCannotPolluteNewSession() {
        val old = start(); ready(old); controller.stop()
        val current = controller.start(route(session="s2"), true); ready(current)
        assertFalse(controller.voice(old, "g1", "NEAR", Long.MAX_VALUE))
        assertEquals(ReplayGuidanceState.NAVIGATING, controller.state)
        assertTrue(controller.voice(current, "g1", "NEAR", 1001))
    }
    @Test(expected=IllegalArgumentException::class) fun closedSessionCannotBeReopened() {
        start(); controller.stop(); controller.start(route(), true)
    }
    @Test(expected=IllegalArgumentException::class) fun activeSessionMustStopBeforeReplacement() {
        start(); controller.start(route(session="s2"), true)
    }
    @Test(expected=IllegalArgumentException::class) fun duplicateGuideIdsAreInvalid() {
        ReplayRoute("s", "r", 1, listOf("g", "g"))
    }
}
