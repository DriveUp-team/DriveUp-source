package com.driveup.app.diagnostics

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class GuidancePreviewSessionTest {
    private class Location : GuidanceLocation {
        var starts=0; var stops=0
        override var lastFix: CapturedFix?=null
        override var match=ProgressMatch("WAITING","test")
        override var upcoming: UpcomingGuide?=null
        override val status="test location"
        override fun start(bundle: SavedReplaySelection) { starts++ }
        override fun stop() { stops++; lastFix=null; upcoming=null; match=ProgressMatch("STOPPED","test") }
        override fun tick() = Unit
    }
    private class Speech : ReplaySpeechEngine {
        var calls=0; var stops=0; var shutdowns=0
        override fun speak(text: String, utteranceId: String): Boolean { calls++; return true }
        override fun stop() { stops++ }
        override fun shutdown() { shutdowns++ }
    }
    private val raw = """
      {"schema":1,"route_source":"REAL","location_source":"REPLAY","search_id":"s","route_id":"r","route_version":1,"observed_date":"test",
       "raw_route":{"result_code":0,"summary":{"distance":600,"duration":60},"sections":[{"distance":600,
       "roads":[{"vertexes":[127,37,127,37.0027,127,37.0054]}],
       "guides":[{"type":100,"guidance":"출발","x":127,"y":37,"distance":0,"road_index":0},
       {"type":1,"guidance":"좌회전","x":127,"y":37.0027,"distance":300,"road_index":0},
       {"type":101,"guidance":"목적지","x":127,"y":37.0054,"distance":300,"road_index":-1}]}]}}
    """.trimIndent()
    private class Rig {
        var now=0L
        val location=Location(); val speech=Speech(); val voice=ReplayVoiceGate()
        val session=GuidancePreviewSession(voice,
            { val generation=voice.beginInitialization(); voice.initialized(generation,speech,true) },
            voice::close,location) { now }
    }
    private fun payload(initial: JSONObject) = JSONObject().put("token",initial.getString("token"))
    private fun assertDisplayInvariant(frame: JSONObject) {
        if (frame.getString("state") == "RUNNING") {
            assertFalse(frame.isNull("position")); assertFalse(frame.isNull("progress"))
            assertTrue(frame.getString("location_source") in setOf("LIVE","REPLAY"))
        } else {
            assertTrue(frame.isNull("position")); assertTrue(frame.isNull("next_guide"))
        }
    }
    @Test fun loadDoesNotStartGpsVoiceOrAReplayAndKeepsVerifiedGeometry() {
        val r=Rig(); val initial=r.session.load(raw)
        assertEquals("READY",initial.getString("state")); assertEquals("r",initial.getString("route_id"))
        assertEquals(3,initial.getJSONArray("geometry").length())
        assertTrue(initial.isNull("position")); assertTrue(initial.isNull("next_guide")); assertTrue(initial.isNull("eta_sec"))
        assertEquals(0,r.location.starts); assertEquals(0,r.speech.calls)
    }
    @Test fun replayScreenAndVoiceShareTheSameGuideAndPauseReleasesResources() {
        val r=Rig(); val p=payload(r.session.load(raw))
        val started = r.session.command("replay",p)
        assertEquals("UNCERTAIN",started.getString("state")); assertDisplayInvariant(started)
        var current=JSONObject()
        repeat(18) { r.now+=1000; current=r.session.command("status",p); assertDisplayInvariant(current) }
        assertEquals("REPLAY",current.getString("location_source"))
        assertEquals("RUNNING",current.getString("state"))
        assertEquals("좌회전",current.getJSONObject("next_guide").getString("text"))
        assertTrue(r.speech.calls > 0); assertEquals(0,r.location.starts)
        r.session.pause()
        current=r.session.command("status",p)
        assertDisplayInvariant(current)
        assertEquals("PAUSED",current.getString("state")); assertTrue(current.isNull("next_guide")); assertTrue(current.isNull("position"))
        assertTrue(r.speech.shutdowns > 0)
        val calls=r.speech.calls; r.now+=10000; r.session.command("status",p); assertEquals(calls,r.speech.calls)
    }
    @Test fun actualFixesReachTheScreenWithoutBorrowingReplaySpeechAndUncertainInputIsHidden() {
        val r=Rig(); val p=payload(r.session.load(raw))
        r.session.command("live",p)
        r.location.lastFix=CapturedFix(37.0001,127.0,1000,2f,2f,0f,false)
        r.location.match=ProgressMatch("MATCHED","test",11.0)
        r.location.upcoming=UpcomingGuide("guide-1",1,"좌회전",289.0)
        var current=r.session.command("status",p)
        assertEquals("LIVE",current.getString("location_source")); assertEquals("RUNNING",current.getString("state"))
        assertEquals(37.0001,current.getJSONObject("position").getDouble("latitude"),0.0)
        assertEquals(0,r.speech.calls)
        r.location.match=ProgressMatch("UNCERTAIN","poor fix")
        current=r.session.command("status",p)
        assertTrue(current.isNull("position")); assertTrue(current.isNull("next_guide")); assertTrue(current.isNull("remaining_geometry_m"))
    }
    @Test fun replacedOrClosedSelectionRejectsOldCommandsAndCompletionDoesNotClaimArrival() {
        val r=Rig(); val old=payload(r.session.load(raw))
        val p=payload(r.session.load(raw))
        assertThrows(IllegalStateException::class.java) { r.session.command("replay",old) }
        assertEquals(0,r.location.starts)
        r.session.command("replay",p)
        var current=JSONObject()
        repeat(70) { r.now+=1000; current=r.session.command("status",p) }
        assertEquals("ENDED",current.getString("state"))
        assertTrue(current.isNull("next_guide")); assertTrue(current.getString("detail").contains("보상 확정 아님"))
        r.session.command("close",p)
        assertTrue(r.session.command("close",p).getBoolean("closed"))
        assertNull(r.session.routeId)
        assertThrows(IllegalStateException::class.java) { r.session.command("live",p) }
        r.session.load(raw)
        assertThrows(IllegalStateException::class.java) { r.session.command("close",p) }
        assertEquals("r",r.session.routeId)
    }
    @Test fun missingAnchorsCannotBecomeAReadySelection() {
        val r=Rig()
        assertThrows(IllegalStateException::class.java) { r.session.load(raw.replace("\"road_index\":0","\"road_index\":999")) }
        assertNull(r.session.routeId)
    }
}
