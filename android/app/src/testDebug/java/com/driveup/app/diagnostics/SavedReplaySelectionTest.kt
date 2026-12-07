package com.driveup.app.diagnostics

import java.io.File
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SavedReplaySelectionTest {
    private fun fixture(): String = """{"schema":1,"search_id":"s","route_id":"r","route_version":1,"route_source":"REAL","location_source":"REPLAY","observed_date":"2026-10-29","raw_route":{"result_code":0,"summary":{"distance":10,"duration":5},"sections":[{"distance":10,"roads":[{"vertexes":[127,37,127.001,37.001]}],"guides":[{"type":100,"guidance":"출발","x":127,"y":37,"distance":0},{"type":101,"guidance":"도착","x":127.001,"y":37.001,"distance":10}]}]}}"""
    @Test fun receiptDoesNotInventProviderObservationTime() {
        val raw=JSONObject(fixture());raw.remove("observed_date")
        raw.put("received_at","2026-11-09T00:00:00+00:00").put("provider_observed_at",JSONObject.NULL)
        val unknown=SavedReplaySelection.parse(raw.toString())
        assertEquals("UNKNOWN",unknown.observedDate)
        assertEquals("2026-11-09T00:00:00+00:00",unknown.receivedAt)
        raw.put("provider_observed_at","2026-11-08T23:59:00+00:00")
        assertEquals("2026-11-08T23:59:00+00:00",SavedReplaySelection.parse(raw.toString()).observedDate)
    }
    @Test fun preservesAllGuidesAndRejectsIncompleteDistances() {
        val bundle = SavedReplaySelection.parse(fixture())
        assertEquals(listOf(0.0, 10.0), bundle.guides.map { it.distanceM })
        assertEquals(listOf(100,101), bundle.guides.map { it.type })
        val broken = JSONObject(fixture())
        broken.getJSONObject("raw_route").getJSONArray("sections").getJSONObject(0).getJSONArray("guides").getJSONObject(1).remove("distance")
        try { SavedReplaySelection.parse(broken.toString()); fail("missing distance accepted") } catch (_: Exception) { }
    }
    @Test fun lifecycleDuplicatesAndLateResponses() {
        var now = 1000L
        val driver = SavedReplayDriver { ++now }
        val old = driver.beginLoad(); val latest = driver.beginLoad()
        assertFalse(driver.load(old, fixture()))
        assertTrue(driver.load(latest, fixture())); driver.start()
        val token = driver.controller.token!!
        assertTrue(driver.step(0)); assertFalse(driver.step(0))
        assertEquals(1, driver.voiceEvents)
        assertTrue(driver.step(1)); assertFalse(driver.step(0))
        driver.stop(); assertFalse(driver.subscribed); assertNull(driver.currentGuide)
        assertFalse(driver.step(1)); assertFalse(driver.load(latest, fixture()))
        assertFalse(driver.controller.voice(token, "guide-1", "NEAR", ++now))
        driver.start(); assertNotEquals(token, driver.controller.token)
        assertEquals(ReplayGuidanceState.READY, driver.controller.state)
        assertEquals("", driver.lastVoice)
    }
    @Test fun differentVersionCannotDriveSavedScreenOrVoice() {
        var now = 1000L
        val driver = SavedReplayDriver { ++now }
        driver.load(driver.beginLoad(), fixture()); driver.start(); driver.step(0)
        val request = driver.controller.beginReroute()!!
        assertTrue(driver.controller.applyReroute(request, ReplayRoute(request.base.sessionId, "r", 2, listOf("guide-0", "guide-1"))))
        assertFalse(driver.step(1)); assertEquals(1, driver.voiceEvents)
    }
    @Test fun actualPrivateSavedCandidateReplaysAllGuides() {
        val path = System.getProperty("driveup.privateGuidance")
        org.junit.Assume.assumeTrue(path != null && File(path).exists())
        val text = File(path!!).readText()
        val bundle = SavedReplaySelection.parse(text)
        val raw = JSONObject(text).getJSONObject("raw_route").getJSONArray("sections")
        var count = 0
        for (i in 0 until raw.length()) count += raw.getJSONObject(i).getJSONArray("guides").length()
        assertEquals(count, bundle.guides.size)
        var now = 1000L
        val driver = SavedReplayDriver { ++now }
        assertTrue(driver.load(driver.beginLoad(), text)); driver.start()
        bundle.guides.indices.forEach { assertTrue(driver.step(it)); assertFalse(driver.step(it)) }
        assertEquals(count, driver.voiceEvents)
        driver.stop(); assertFalse(driver.subscribed)
    }
}
