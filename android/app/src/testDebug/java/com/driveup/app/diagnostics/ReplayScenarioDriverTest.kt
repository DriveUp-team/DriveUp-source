package com.driveup.app.diagnostics

import org.junit.Assert.*
import org.junit.Test

class ReplayScenarioDriverTest {
    private var time = 1000L
    private val driver = ReplayScenarioDriver { time }
    private fun act(action: ReplayAction) { time++; driver.dispatch(action) }
    private fun begin() {
        act(ReplayAction.START); act(ReplayAction.LOCATION); act(ReplayAction.GUIDE_ONE)
    }
    @Test fun screenActionsShareRealControllerAndBlockDuplicates() {
        begin(); act(ReplayAction.PREPARE); act(ReplayAction.PREPARE)
        assertEquals(1, driver.voiceEvents)
        assertTrue(driver.history().contains("음성 단계 PREPARE: 차단"))
        act(ReplayAction.NEAR)
        assertEquals(2, driver.voiceEvents)
        assertTrue(driver.summary().contains("실제 GPS/TTS/경로 없음"))
    }
    @Test fun timeAdvanceExpiresLocationEvenWithoutButtonInput() {
        begin(); time += 6001; driver.tick()
        assertEquals(ReplayGuidanceState.LOCATION_UNCERTAIN, driver.controller.state)
        act(ReplayAction.NEAR); assertEquals(0, driver.voiceEvents)
        act(ReplayAction.LOCATION); act(ReplayAction.GUIDE_ONE); act(ReplayAction.NEAR)
        assertEquals(1, driver.voiceEvents)
    }
    @Test fun twoRequestsDeliverOldThenLatestAndRejectLateInput() {
        begin(); act(ReplayAction.REROUTE); act(ReplayAction.REROUTE)
        act(ReplayAction.OLD_RESPONSE)
        assertEquals(ReplayGuidanceState.REROUTING, driver.controller.state)
        assertTrue(driver.history().contains("첫 요청 결과: 차단"))
        act(ReplayAction.LATEST_RESPONSE)
        assertEquals(2L, driver.controller.route!!.version)
        assertEquals(ReplayGuidanceState.READY, driver.controller.state)
        act(ReplayAction.LATE_INPUT)
        assertEquals(ReplayGuidanceState.READY, driver.controller.state)
        assertEquals(0, driver.voiceEvents)
    }
    @Test fun lifecycleCloseUnsubscribesAndNeverAutomaticallyRestarts() {
        begin(); driver.close()
        assertFalse(driver.subscriptionActive)
        assertEquals(driver.subscriptions, driver.removals)
        time += 1000; driver.tick(); act(ReplayAction.LATE_INPUT)
        assertEquals(ReplayGuidanceState.STOPPED, driver.controller.state)
        assertEquals(0, driver.voiceEvents)
        act(ReplayAction.START)
        assertEquals("replay-2", driver.controller.route!!.sessionId)
    }
    @Test fun permissionAndAccuracyAreSimulatedAndRequireFreshInput() {
        begin(); act(ReplayAction.BAD_LOCATION)
        assertEquals(ReplayGuidanceState.LOCATION_UNCERTAIN, driver.controller.state)
        act(ReplayAction.DENY); assertFalse(driver.subscriptionActive)
        act(ReplayAction.ALLOW); assertTrue(driver.subscriptionActive)
        act(ReplayAction.NEAR); assertEquals(0, driver.voiceEvents)
        act(ReplayAction.LOCATION); act(ReplayAction.GUIDE_ONE); act(ReplayAction.NEAR)
        assertEquals(1, driver.voiceEvents)
    }
    @Test fun missingActionsAndFailureDoNotCreateReplacementRoute() {
        act(ReplayAction.LATEST_RESPONSE); act(ReplayAction.NEAR); act(ReplayAction.LATE_INPUT)
        assertEquals(ReplayGuidanceState.IDLE, driver.controller.state)
        begin(); act(ReplayAction.REROUTE); act(ReplayAction.FAILURE)
        assertEquals("synthetic-route", driver.controller.route!!.routeId)
        assertEquals(1L, driver.controller.route!!.version)
        act(ReplayAction.LATE_INPUT); assertEquals(0, driver.voiceEvents)
    }
}
