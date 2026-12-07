package com.driveup.app.diagnostics

import com.driveup.app.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class EmbeddedGuidanceControllerTest {
    private class Locations : LiveRouteLocationSource {
        var allowed=false;var subscriptions=0;var removals=0;var failRemove=false
        var gps=true
        lateinit var fix: (CapturedFix)->Unit
        lateinit var unavailable: ()->Unit
        override fun precise()=allowed
        override fun enabled()=gps
        override fun subscribe(onFix: (CapturedFix)->Unit,onUnavailable: ()->Unit) { subscriptions++;fix=onFix;unavailable=onUnavailable }
        override fun unsubscribe() { removals++;if(failRemove) error("synthetic failure") }
    }
    private class Voice : ReplayVoice {
        override val ready=true
        var token: ReplayToken?=null
        val texts=mutableListOf<String>()
        var cancellations=0
        var activations=0
        override fun activate(token: ReplayToken) { this.token=token;activations++ }
        override fun speak(token: ReplayToken,guideId: String,stage: String,text: String): Boolean { assertEquals(this.token,token);texts.add(text);return true }
        override fun cancel() { cancellations++ }
    }
    private class Rig {
        var now=0L;var preparations=0;var closes=0;var muted=false;var failClose=false;var voiceCleanup=false
        val locations=Locations();val voice=Voice()
        val c=EmbeddedGuidanceController(locations,voice,{preparations++},{closes++;if(failClose) error("synthetic failure")},{muted=it},
            {JSONObject().put("ready",true).put("muted",muted).put("status","synthetic").put("cleanup_pending",voiceCleanup)}) { now }
    }
    private val points=listOf(MapPoint(37.0,127.0),MapPoint(37.0027,127.0),MapPoint(37.0054,127.0))
    private fun bundle(version: Int=1)=JSONObject("""{"schema":1,"search_id":"s","route_id":"r","route_version":$version,
        "route_source":"REAL","location_source":"REPLAY","observed_date":"synthetic",
        "raw_route":{"result_code":0,"summary":{"distance":600,"duration":60},"sections":[{"distance":600,
        "roads":[{"vertexes":[127,37,127,37.0027,127,37.0054]}],"guides":[
        {"type":100,"guidance":"합성 출발","x":127,"y":37,"distance":0,"road_index":0},
        {"type":1,"guidance":"합성 좌회전","x":127,"y":37.0027,"distance":300,"road_index":0},
        {"type":101,"guidance":"합성 목적지","x":127,"y":37.0054,"distance":300,"road_index":-1}]}]}}""")
    private fun map(owner: String="view")=NativeRouteState(owner,1,"REAL",routes=listOf(MapCandidate("r",points)),selectedRouteId="r")
    private fun start(r: Rig,mode: String="REPLAY")=r.c.command("view","start",JSONObject().put("source",mode))
    private fun state(r: Rig)=r.c.command("view","status",JSONObject())
    @Test fun liveGuidanceStartsOnChosenIntercityRouteAfterThreeFreshFixes() {
        val member = bundle().put("location_source","LIVE")
            .put("navigation_attempt_id","11111111-1111-1111-1111-111111111111").put("stored_route_version",1)
        val raw = member.getJSONObject("raw_route")
        val section = raw.getJSONArray("sections").getJSONObject(0)
        raw.getJSONObject("summary").put("distance",335000)
        section.put("distance",335000)
        section.getJSONArray("roads").getJSONObject(0)
            .put("vertexes",org.json.JSONArray("[127,37,127,35,128.24,35]"))
        section.getJSONArray("guides").getJSONObject(1).put("y",35).put("distance",222000)
        section.getJSONArray("guides").getJSONObject(2).put("x",128.24).put("y",35).put("distance",113000)
        val rig = Rig()
        rig.locations.allowed = true
        assertEquals("r",rig.c.load("view", member).getString("route_id"))
        rig.c.requireMemberMatch()
        rig.c.command("view","start",JSONObject().put("source","LIVE").put("muted",true))
        repeat(3) {
            rig.now += 1000
            rig.locations.fix(CapturedFix(37.0,127.0,rig.now,2f,0f,null,false))
            state(rig)
        }
        rig.c.approveMemberMatch(1)
        assertEquals("RUNNING",state(rig).getString("state"))
    }

    @Test fun mutedDrivingShowsSustainedOverspeedOnlyOnAnAccurateMatchedRoad() {
        val r = Rig()
        r.locations.allowed = true
        val member = bundle().put("location_source","LIVE").put("navigation_attempt_id","11111111-1111-1111-1111-111111111111")
            .put("stored_route_version",1)
            .put("speed_limits",org.json.JSONArray("""[{"start":0,"end":1,"kmh":50}]"""))
        r.c.load("view", member)
        r.c.requireMemberMatch()
        r.c.command("view", "start", JSONObject().put("source","LIVE").put("muted",true))
        fun drive(speed: Float = 17f, precision: Float = .5f): JSONObject {
            r.now += 1000
            r.locations.fix(CapturedFix(37.0004 + .00015 * (r.now / 1000),127.0,r.now,4f,speed,0f,false,precision))
            return state(r)
        }
        repeat(3) { drive() }
        r.c.approveMemberMatch(1)
        assertEquals("RUNNING", state(r).getString("state"))
        assertFalse(drive().getBoolean("overspeed"))
        assertFalse(drive().getBoolean("overspeed"))
        val over = drive()
        assertTrue(r.muted)
        assertEquals(50, over.getInt("speed_limit_kmh"))
        assertTrue(over.getBoolean("overspeed"))
        assertFalse(drive(precision = 6f).getBoolean("overspeed"))
        repeat(3) { drive() }
        r.now += 2600
        assertFalse(r.c.observe().getBoolean("overspeed"))
        assertFalse(drive(speed = 10f).getBoolean("overspeed"))
    }
    @Test fun speedometerKeepsZeroIndependentOfRoadLimitAndDropsAWeakOrExpiredFix() {
        val r = Rig()
        r.locations.allowed = true
        r.c.load("view", bundle())
        start(r, "LIVE")
        fun sample(speed: Float?, accuracy: Float = 4f): JSONObject {
            r.now += 500
            r.locations.fix(CapturedFix(37.0,127.0,r.now,accuracy,speed,null,false,0.3f))
            return state(r)
        }
        assertEquals(36,sample(10f).getInt("current_speed_kmh"))
        val stopped = sample(0f)
        assertEquals(0,stopped.getInt("current_speed_kmh"))
        assertTrue(stopped.isNull("speed_limit_kmh"))
        assertTrue(sample(8f,100f).isNull("current_speed_kmh"))
        assertTrue(sample(null).isNull("current_speed_kmh"))
        assertEquals(18,sample(5f).getInt("current_speed_kmh"))
        r.now += 4000
        assertTrue(state(r).isNull("current_speed_kmh"))
        assertTrue(r.c.observe().isNull("speed_valid_until_ms"))
    }
    @Test fun authenticatedLiveBundleLoadsButUnownedLiveInputIsRejected() {
        val r=Rig();val member=bundle(2).put("location_source","LIVE").put("navigation_attempt_id","11111111-1111-1111-1111-111111111111").put("stored_route_version",1)
        assertEquals(2,r.c.load("view",member).getInt("route_version"));assertEquals(0,r.locations.subscriptions)
        member.remove("navigation_attempt_id")
        assertThrows(IllegalArgumentException::class.java) {r.c.load("view",member)}
    }
    @Test fun memberStartHoldsSpeechUntilServerConfirmsSameVersion() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());r.c.requireMemberMatch();start(r,"LIVE")
        repeat(3) {r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false));state(r)}
        assertEquals("STARTING",state(r).getString("state"));assertEquals(0,r.preparations)
        assertNull(r.c.mapPosition())
        val mapFix = requireNotNull(r.c.displayPosition())
        assertEquals("LIVE", mapFix.source)
        assertNull(mapFix.progress)
        assertTrue(state(r).isNull("next"))
        val fix=r.c.memberMatchFix()!!;assertEquals(1.0,fix.getDouble("accuracy_m"),0.0)
        assertThrows(IllegalArgumentException::class.java) {r.c.approveMemberMatch(2)}
        r.c.approveMemberMatch(1);assertEquals("RUNNING",state(r).getString("state"));assertEquals(1,r.preparations)
        assertNull(r.c.mapPosition()!!.heading)
        r.c.pause();assertNull(r.c.memberMatchFix());assertNull(r.c.mapPosition())
    }
    @Test fun movingMemberJoinsPastTheOriginNearTheEdgeOfTheAcceptedRoad() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());r.c.requireMemberMatch();start(r,"LIVE")
        repeat(3) {
            r.now+=1000
            // 22 m east of the saved road and already 120+ m beyond the selected origin.
            r.locations.fix(CapturedFix(37.0011+it*0.00015,127.00025,r.now,8f,16f,0f,false))
            state(r)
        }
        assertNotNull(r.c.memberMatchFix())
        r.c.approveMemberMatch(1)
        assertEquals("RUNNING",state(r).getString("state"))
        assertTrue(state(r).getDouble("remaining_geometry_m") < 480)
    }
    @Test fun startingOnAnAdjacentStreetAutomaticallyRequestsRerouteFromLatestPosition() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());r.c.requireMemberMatch();start(r,"LIVE")
        repeat(3) {
            r.now+=1000
            r.locations.fix(CapturedFix(37.001+it*0.0001,127.0004,r.now,5f,11f,0f,false))
            state(r)
        }
        assertEquals("REROUTE_REQUIRED",state(r).getString("state"))
        assertEquals(37.0012,r.c.beginReroute("view","reroute").getJSONObject("fix").getDouble("latitude"),1e-8)
        assertTrue(r.voice.texts.isEmpty())
    }
    @Test fun noStartFixShowsGpsRecoveryAndAutomaticallyStartsAfterSignalReturns() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());r.c.requireMemberMatch();start(r,"LIVE")
        repeat(16) {r.now+=1000;state(r)}
        assertEquals("LOCATION_UNCERTAIN",state(r).getString("state"))
        assertEquals("WAIT",state(r).getString("location_recovery"));assertNull(r.c.memberMatchFix())
        repeat(3) {r.now+=1000;r.locations.fix(CapturedFix(37.002,127.0,r.now,5f,0f,null,false));state(r)}
        assertEquals("STARTING",state(r).getString("state"));assertNotNull(r.c.memberMatchFix())
        r.c.approveMemberMatch(1)
        assertEquals("RUNNING",state(r).getString("state"));assertEquals(1,r.locations.subscriptions)
    }
    @Test fun transientMatchFailureRecoversWithoutRestartingGuidanceOrOpeningAnotherGpsSubscription() {
        val r=Rig(); r.locations.allowed=true; r.c.load("view",bundle()); r.c.requireMemberMatch(); start(r,"LIVE")
        repeat(3) {r.now+=1000; r.locations.fix(CapturedFix(37.002,127.0,r.now,5f,0f,null,false)); state(r)}
        for (delay in listOf(2000L,4000L,8000L,15000L,15000L)) {
            assertEquals(delay,r.c.failMemberMatch(transient = true))
            r.now += delay
            r.locations.fix(CapturedFix(37.002,127.0,r.now,5f,0f,null,false))
            state(r)
        }
        assertEquals(1,r.locations.subscriptions); assertTrue(r.voice.texts.isEmpty())
        repeat(3) {r.now+=1000; r.locations.fix(CapturedFix(37.002,127.0,r.now,5f,0f,null,false)); state(r)}
        r.c.approveMemberMatch(1)
        assertEquals("RUNNING",state(r).getString("state"))
        assertEquals(1,r.locations.subscriptions)
    }
    @Test fun persistentMemberServerFailureStopsSpinnerAndAllowsSameVersionRetry() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());r.c.requireMemberMatch();start(r,"LIVE")
        repeat(3) {r.now+=1000;r.locations.fix(CapturedFix(37.002,127.0,r.now,5f,0f,null,false));state(r)}
        repeat(3) {r.c.failMemberMatch()}
        assertEquals("FAILED",state(r).getString("state"));assertTrue(r.voice.texts.isEmpty())
        assertEquals("STARTING",start(r,"LIVE").getString("state"))
        repeat(3) {r.now+=1000;r.locations.fix(CapturedFix(37.002,127.0,r.now,5f,0f,null,false));state(r)}
        r.c.approveMemberMatch(1)
        assertEquals("RUNNING",state(r).getString("state"))
    }
    @Test fun loadDoesNotStartGpsSpeechOrExposeRawProviderResponse() {
        val r=Rig();val prepared=r.c.load("view",bundle())
        assertEquals("READY",prepared.getString("state"));assertEquals(0,r.preparations);assertEquals(0,r.locations.subscriptions)
        assertEquals(3,prepared.getJSONArray("geometry").length());assertFalse(prepared.has("raw_route"));assertFalse(prepared.has("guides"))
    }
    @Test fun mapMustUseSameOwnerAndExactSavedRoute() {
        val r=Rig();r.c.load("view",bundle())
        assertTrue(r.c.matchesMap("view",map()))
        assertFalse(r.c.matchesMap("view",map("other")))
        assertFalse(r.c.matchesMap("view",map().copy(routes=listOf(MapCandidate("r",points.reversed())))))
        assertFalse(r.c.matchesMap("view",map().copy(source="MOCK")))
        r.c.load("next",bundle(2));assertFalse(r.c.matchesMap("view",map()))
    }
    @Test fun replayUsesNativeProgressForUiAndTheSameSavedSpeech() {
        val r=Rig();r.c.load("view",bundle());start(r)
        repeat(35) { r.now+=1000;state(r);r.c.tick() }
        assertEquals(0,r.locations.subscriptions)
        assertEquals(2,r.voice.texts.size);assertTrue(r.voice.texts.all { it.contains("합성 좌회전") })
        assertEquals("REPLAY",state(r).getString("source"));assertTrue(state(r).isNull("remaining_geometry_m").not())
    }
    @Test fun viewSilenceStopsReplayAndDoesNotResumeOnStatusRead() {
        val r=Rig();r.c.load("view",bundle());start(r)
        r.now=6000;r.c.tick();assertFalse(r.c.active)
        assertEquals("STOPPED",state(r).getString("state"));assertTrue(state(r).isNull("next"))
        r.now+=1000;r.c.tick();assertFalse(r.c.active)
    }
    @Test fun serviceLeaseKeepsLiveGuidanceWithoutUiButNeverDisablesLocationChecks() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE")
        r.c.renewServiceLease("view")
        repeat(12) {
            r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false))
            r.c.tick();assertTrue(r.c.active);r.c.renewServiceLease("view")
        }
        assertEquals("RUNNING",r.c.observe().getString("state"))
        assertEquals(1,r.locations.subscriptions)
        r.locations.gps=false;r.now+=1000;r.c.tick()
        assertFalse(r.c.active);assertEquals(1,r.locations.removals)
        assertEquals("GPS_DISABLED",r.c.observe().getString("location_issue"))
    }
    @Test fun expiredServiceLeaseCannotBeResurrectedByItsLatePulse() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE");r.c.renewServiceLease("view")
        r.now=2501;r.c.tick();assertFalse(r.c.active)
        try {r.c.renewServiceLease("view");fail()} catch (_: IllegalArgumentException) {}
        assertEquals(1,r.locations.removals)
    }
    @Test fun serviceHeartbeatDoesNotMakeAnOldLocationFresh() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE");r.c.renewServiceLease("view")
        repeat(3) {r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false));r.c.tick();r.c.renewServiceLease("view")}
        repeat(6) {r.now+=1000;r.c.tick();if(r.c.active) r.c.renewServiceLease("view")}
        assertFalse(r.c.active);assertEquals("POSITION_EXPIRED",r.c.observe().getString("location_issue"))
        assertEquals(1,r.locations.removals)
    }
    @Test fun expiredServiceLeaseInvalidatesAnOutstandingRerouteResponse() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE")
        repeat(3) {r.now+=1000;r.locations.fix(CapturedFix(37.0,127.001,r.now,1f,0f,null,false));state(r)}
        assertTrue(r.c.rerouteRequired);r.c.renewServiceLease("view")
        r.c.beginReroute("view","pending")
        r.now+=3000;r.c.tick()
        val response=JSONObject().put("owner","view").put("request_id","pending").put("base_search_id","s")
            .put("base_route_id","r").put("base_route_version",1).put("bundle",bundle().put("search_id","new"))
        assertThrows(IllegalArgumentException::class.java) {r.c.completeReroute("view","pending",response)}
        assertEquals(1,r.c.observe().getInt("route_version"));assertFalse(r.c.active)
    }
    @Test fun serviceLeaseIsNotTransferredAcrossOwnerRouteOrReplay() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE");r.c.renewServiceLease("view")
        try {r.c.renewServiceLease("other");fail()} catch (_: IllegalArgumentException) {}
        r.c.load("view",bundle(2));start(r);r.now=6000;r.c.tick()
        assertFalse(r.c.active)
        try {r.c.renewServiceLease("view");fail()} catch (_: IllegalArgumentException) {}
        assertEquals(1,r.locations.removals)
    }
    @Test fun livePermissionRequiresAnotherExplicitStart() {
        val r=Rig();r.c.load("view",bundle())
        assertEquals("PERMISSION_REQUIRED",start(r,"LIVE").getString("state"));assertEquals(0,r.preparations)
        r.locations.allowed=true;r.c.tick();assertEquals(0,r.locations.subscriptions)
        start(r,"LIVE");assertEquals(1,r.locations.subscriptions)
        r.c.pause();assertEquals(1,r.locations.removals);assertFalse(r.c.active)
    }
    @Test fun oldOwnerCannotStopOrReadNewSelection() {
        val r=Rig();r.c.load("view",bundle());r.c.load("new-view",bundle(2))
        try { r.c.command("view","close",JSONObject());fail() } catch (_: IllegalArgumentException) { }
        assertEquals(2,r.c.command("new-view","status",JSONObject()).getInt("route_version"))
    }
    @Test fun pauseCloseAndMuteShareNativeStateWithoutRewardState() {
        val r=Rig();r.c.load("view",bundle());start(r)
        assertTrue(r.c.command("view","mute",JSONObject().put("muted",true)).getJSONObject("voice").getBoolean("muted"))
        r.c.pause();assertTrue(state(r).isNull("next"));assertFalse(r.c.active)
        assertTrue(r.c.command("view","close",JSONObject()).getBoolean("closed"))
        try { state(r);fail() } catch (_: IllegalArgumentException) { }
    }
    @Test fun sourceSwitchStopsLiveBeforeStartingReplay() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE");start(r)
        assertEquals(1,r.locations.subscriptions);assertEquals(1,r.locations.removals)
        assertEquals("REPLAY",state(r).getString("source"))
    }
    @Test fun acceptedReplayMarkerIsPrivateAndDisappearsAfterPauseOrVersionChange() {
        val r=Rig();r.c.load("view",bundle());start(r)
        assertNull(r.c.mapPosition())
        repeat(4) { r.now+=1000;state(r);r.c.tick() }
        val position=r.c.mapPosition()!!
        assertEquals("REPLAY",position.source);assertTrue(r.c.matchesPosition(position))
        assertFalse(r.c.matchesPosition(position.copy(version=2)))
        assertFalse(r.c.matchesPosition(position.copy(capturedMs=0)))
        assertFalse(state(r).has("latitude"));assertFalse(state(r).has("geometry"))
        r.c.pause();assertNull(r.c.mapPosition());assertTrue(state(r).isNull("remaining_saved_sec"))
        r.c.load("new",bundle(2));assertFalse(r.c.matchesPosition(position))
    }
    @Test fun aPausedTimerCannotExposeAnExpiredFix() {
        val r=Rig();r.c.load("view",bundle());start(r)
        repeat(4) { r.now+=1000;state(r) }
        assertNotNull(r.c.mapPosition())
        r.now+=6000;assertNull(r.c.mapPosition())
        assertEquals("STOPPED",state(r).getString("state"));assertTrue(state(r).isNull("remaining_saved_sec"))
    }
    @Test fun liveMarkerIsClearedAsSoonAsLocationQualityFails() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE")
        repeat(3) { r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false)) }
        assertEquals("RUNNING",state(r).getString("state"))
        val position = requireNotNull(r.c.mapPosition())
        assertEquals("LIVE", position.source)
        assertNull(position.heading)
        assertEquals(0.0, requireNotNull(position.routeHeading), 0.001)
        r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,100f,0f,null,false))
        assertNull(r.c.mapPosition());assertTrue(state(r).isNull("remaining_saved_sec"))
    }
    @Test fun threeFarFixesStopGpsVoiceAndBlockRestartUntilNewSelection() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE")
        repeat(3) { r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false));state(r) }
        assertNotNull(r.c.mapPosition())
        val oldCallback=r.locations.fix;val spoken=r.voice.texts.size;val cancellations=r.voice.cancellations;val closes=r.closes
        repeat(2) { r.now+=1000;oldCallback(CapturedFix(37.0,127.001,r.now,1f,0f,null,false));assertEquals("LOCATION_UNCERTAIN",state(r).getString("state")) }
        r.now+=1000;oldCallback(CapturedFix(37.0,127.001,r.now,1f,0f,null,false))
        assertEquals("REROUTE_REQUIRED",state(r).getString("state"))
        assertFalse(r.c.active);assertEquals(1,r.locations.removals);assertNull(r.c.mapPosition())
        assertTrue(r.voice.cancellations>cancellations);assertTrue(r.closes>closes)
        assertTrue(state(r).isNull("next"));assertTrue(state(r).isNull("remaining_saved_sec"))
        r.c.command("view","stop",JSONObject());start(r);start(r,"LIVE")
        assertEquals("REROUTE_REQUIRED",state(r).getString("state"));assertEquals(1,r.locations.subscriptions)
        r.now+=1000;oldCallback(CapturedFix(37.0,127.0,r.now,1f,0f,null,false))
        assertEquals(spoken,r.voice.texts.size)
        r.c.load("new-view",bundle(2))
        assertEquals("READY",r.c.command("new-view","status",JSONObject()).getString("state"))
        r.c.command("new-view","start",JSONObject().put("source","LIVE"))
        oldCallback(CapturedFix(37.0,127.0,r.now+1000,1f,0f,null,false))
        assertNull(r.c.mapPosition());assertEquals(2,r.locations.subscriptions)
    }
    private fun deviated(destination: MapPoint?=null): Rig {
        val raw=bundle()
        destination?.let {raw.put("request_snapshot",JSONObject().put("destination",JSONObject().put("latitude",it.latitude).put("longitude",it.longitude)))}
        val r=Rig();r.locations.allowed=true;r.c.load("view",raw);start(r,"LIVE")
        repeat(3) { r.now+=1000;r.locations.fix(CapturedFix(37.0,127.001,r.now,1f,0f,null,false));state(r) }
        return r
    }
    private fun response(input: JSONObject)=JSONObject().put("owner","view").put("request_id",input.getString("request_id"))
        .put("base_search_id","s").put("base_route_id","r").put("base_route_version",1)
        .put("bundle",bundle().put("search_id","new-search"))
    @Test fun confirmedTripGuidesOnLocallyMatchedReplacementWhileServerRetries() {
        val r = Rig()
        val trip = "11111111-1111-1111-1111-111111111111"
        r.locations.allowed = true
        r.c.load("view", bundle().put("navigation_attempt_id", trip))
        r.c.requireMemberMatch()
        start(r, "LIVE")
        fun fix(longitude: Double, accuracy: Float = 3f): JSONObject {
            r.now += 1000
            r.locations.fix(CapturedFix(37.0, longitude, r.now, accuracy, 0f, null, false))
            return state(r)
        }
        repeat(3) { fix(127.0) }
        r.c.approveMemberMatch(1)
        assertEquals("RUNNING", state(r).getString("state"))
        repeat(5) { fix(127.001) }
        assertEquals("REROUTE_REQUIRED", state(r).getString("state"))
        var submitted: JSONObject? = null
        r.c.refreshReroute("view", "lost", state(r)) { submitted = it }
        repeat(3) { fix(127.001) }
        assertNotNull(submitted)
        r.c.failReroute("view", "lost")
        fix(127.0011)
        assertNotNull(r.c.displayPosition())
        assertTrue(state(r).isNull("next"))

        repeat(10) { fix(127.001) }
        r.c.refreshReroute("view", "retry", state(r)) { submitted = it }
        repeat(3) { fix(127.001) }
        val replacement = response(requireNotNull(submitted))
        replacement.getJSONObject("bundle").put("navigation_attempt_id", trip)
        r.c.completeReroute("view", "retry", replacement)
        start(r, "LIVE")
        repeat(3) { fix(127.0) }
        val subscriptions = r.locations.subscriptions
        for ((index, delay) in listOf(2000L, 4000L, 8000L, 15000L).withIndex()) {
            assertNotNull(r.c.memberMatchFix())
            assertEquals(delay, r.c.failMemberMatch(transient = index % 2 == 0))
            val snapshot = fix(127.0)
            assertEquals(2L, snapshot.getLong("route_version"))
            assertEquals("RUNNING", snapshot.getString("state"))
            assertFalse(snapshot.isNull("next"))
            assertEquals(subscriptions, r.locations.subscriptions)
        }
        assertTrue(fix(127.0, 100f).isNull("next"))
        repeat(3) { fix(127.0) }
        r.c.approveMemberMatch(2)
        assertNull(r.c.memberMatchFix())
        assertEquals("RUNNING", state(r).getString("state"))
        r.c.load("view", bundle().put("navigation_attempt_id", "22222222-2222-2222-2222-222222222222"))
        start(r, "LIVE")
        repeat(3) { fix(127.0) }
        assertEquals("STARTING", state(r).getString("state"))
    }
    @Test fun movingMemberRetainsOnlyVehiclePoseAcrossRerouteAndClearsItForANewTrip() {
        val r = deviated()
        r.c.requireMemberMatch()
        r.c.presentation(false)
        var submitted: JSONObject? = null
        var submissions = 0
        r.c.refreshReroute("view", "request", state(r)) { submissions++; submitted = it }
        repeat(4) { step ->
            r.now += 500
            val fix = CapturedFix(37.001 + step * 0.0001,127.001,r.now,3f,12f,0f,false)
            r.locations.fix(fix)
            val position = requireNotNull(r.c.displayPosition())
            assertEquals(fix.latitude, position.point.latitude, 1e-9)
            assertFalse(position.lastKnown)
            assertNull(position.progress)
            assertEquals(43, state(r).getInt("current_speed_kmh"))
            assertTrue(state(r).isNull("next"))
        }
        assertEquals(1, submissions)
        val last = requireNotNull(r.c.displayPosition())
        r.c.completeReroute("view","request",response(requireNotNull(submitted)))
        val replacement = requireNotNull(r.c.displayPosition())
        assertEquals(last.point, replacement.point)
        assertEquals(2L, replacement.version)
        assertNull(replacement.progress)
        assertNull(replacement.routeHeading)
        assertTrue(replacement.lastKnown)
        assertFalse(r.c.matchesPosition(last))
        start(r,"LIVE")
        assertEquals(replacement, r.c.displayPosition())
        r.locations.allowed = false
        assertNull(r.c.displayPosition())
        r.c.load("different-trip",bundle())
        assertNull(r.c.displayPosition())
    }
    @Test fun rerouteUsesNativeFixAndSeparatesStoredFromNavigationVersion() {
        val r=deviated();val body=r.c.beginReroute("view","request")
        assertTrue(body.has("origin"));assertFalse(state(r).has("origin"))
        val oldCallback=r.locations.fix
        val next=r.c.completeReroute("view","request",response(body))
        assertEquals(2,next.getInt("route_version"));assertEquals("new-search",next.getString("search_id"))
        assertEquals("READY",next.getString("state"));assertEquals(1,r.locations.subscriptions)
        assertFalse(r.c.active);assertTrue(next.isNull("next"))
        try {
            r.c.command("view","start",JSONObject().put("source","LIVE").put("route_version",1).put("search_id","s").put("route_id","r"));fail()
        } catch (_: IllegalArgumentException) { }
        assertEquals(1,r.locations.subscriptions)
        oldCallback(CapturedFix(37.0,127.0,r.now+1000,1f,0f,null,false));assertNull(r.c.mapPosition())
        start(r,"LIVE")
        repeat(3) { r.now+=1000;r.locations.fix(CapturedFix(37.0,127.001,r.now,1f,0f,null,false));state(r) }
        val second=r.c.beginReroute("view","second-request")
        assertEquals(2,second.getInt("route_version"));assertEquals(1,second.getInt("stored_route_version"))
    }
    @Test fun stopBackgroundAndWrongBaseDiscardLateReroute() {
        val r=deviated();val body=r.c.beginReroute("view","request")
        try {r.c.completeReroute("view","request",response(body).put("base_route_version",2));fail()} catch (_: IllegalArgumentException) { }
        assertEquals("REROUTE_REQUIRED",state(r).getString("state"))
        r.c.pause()
        try {r.c.completeReroute("view","request",response(body));fail()} catch (_: IllegalArgumentException) { }
        assertEquals(1,state(r).getInt("route_version"));assertFalse(r.c.active)
    }
    @Test fun expiredFixAndDuplicateRequestsCannotStartReroute() {
        val r=deviated();r.c.beginReroute("view","request")
        try {r.c.beginReroute("view","other");fail()} catch (_: IllegalArgumentException) { }
        val stale=deviated();stale.now+=6000
        try {stale.c.beginReroute("view","request");fail()} catch (_: IllegalArgumentException) { }
    }
    @Test fun invalidReplacementKeepsOldBundleStopped() {
        val r=deviated();val input=r.c.beginReroute("view","request");val invalid=response(input)
        invalid.getJSONObject("bundle").getJSONObject("raw_route").getJSONArray("sections").getJSONObject(0).remove("guides")
        try { r.c.completeReroute("view","request",invalid);fail() } catch (_: RuntimeException) { }
        assertEquals(1,state(r).getInt("route_version"));assertEquals("REROUTE_REQUIRED",state(r).getString("state"))
        assertFalse(r.c.active);assertEquals(1,r.locations.subscriptions)
    }
    private fun walkToEnd(r: Rig) {
        repeat(3) { r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false));state(r) }
        repeat(30) { i -> r.now+=1000;r.locations.fix(CapturedFix(37.0+0.0054*(i+1)/30,127.0,r.now,1f,0f,null,false));state(r) }
    }
    @Test fun liveArrivalAtDestinationReleasesGpsSpeaksAndRetainsOneFreshFix() {
        val r=Rig();r.locations.allowed=true
        val raw=bundle().put("request_snapshot",JSONObject().put("destination",JSONObject().put("latitude",37.0054).put("longitude",127.0)))
        r.c.load("view",raw);start(r,"LIVE");val callback=r.locations.fix
        walkToEnd(r)
        assertEquals("ARRIVAL_ESTIMATED",state(r).getString("state"))
        assertEquals(1,r.c.recentArrivalEvidence()!!.length())
        assertEquals(1,r.voice.texts.count { it == ARRIVAL_MESSAGE })
        assertEquals("ARRIVAL_ESTIMATE",state(r).getString("completion_kind"))
        assertFalse(r.c.active);assertEquals(1,r.locations.removals);assertNull(r.c.mapPosition());assertTrue(r.closes>0)
        assertTrue(state(r).isNull("next"));assertTrue(state(r).isNull("remaining_saved_sec"))
        val spoken=r.voice.texts.size
        r.c.pause();start(r,"LIVE");r.now+=1000;callback(CapturedFix(37.0054,127.0,r.now,1f,0f,null,false))
        assertEquals("ARRIVAL_ESTIMATED",state(r).getString("state"));assertEquals(1,r.locations.subscriptions)
        assertEquals(spoken,r.voice.texts.size)
    }
    @Test fun unmutedOrMutedMemberArrivalWorksOffTheRoadEndAndSavesExactlyOnce() {
        for (silent in listOf(false,true)) {
            val r=Rig();r.locations.allowed=true;r.muted=silent
            val raw=bundle().put("request_snapshot",JSONObject().put("destination",JSONObject()
                .put("latitude",37.002).put("longitude",127.0009)))
            r.c.load("view",raw);r.c.requireMemberMatch()
            var saves=0
            r.c.onMemberArrival = { version,fixes -> assertEquals(1L,version);assertEquals(1,fixes.length());saves++ }
            start(r,"LIVE")
            repeat(3) {r.now+=1000;r.locations.fix(CapturedFix(37.002,127.0,r.now,3f,0f,null,false));state(r)}
            r.c.approveMemberMatch(1)
            assertEquals("RUNNING",state(r).getString("state"))
            val staleCallback=r.locations.fix
            r.now+=500;staleCallback(CapturedFix(37.002,127.0002,r.now,5f,10f,null,false))
            assertEquals("ARRIVAL_ESTIMATED",state(r).getString("state"))
            r.now+=500;staleCallback(CapturedFix(37.002,127.0002,r.now,5f,0f,null,false))
            assertEquals(1,saves)
            assertEquals(if(silent) 0 else 1,r.voice.texts.count { it==ARRIVAL_MESSAGE })
        }
    }
    @Test fun geometryEndWithoutOriginalDestinationCannotFinishLiveGuidance() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE");walkToEnd(r)
        repeat(4) {r.now+=1000;r.locations.fix(CapturedFix(37.0054,127.0,r.now,1f,0f,null,false));state(r)}
        assertEquals("RUNNING",state(r).getString("state"));assertTrue(state(r).isNull("completion_kind"))
        r.c.pause();assertEquals("ABORTED",state(r).getString("completion_kind"))
    }
    @Test fun replayEndIsTerminalAndNeverLiveArrivalOrRewardCompletion() {
        val r=Rig();r.c.load("view",bundle());start(r)
        repeat(70) {r.now+=1000;state(r)}
        assertEquals("REPLAY_FINISHED",state(r).getString("state"));assertEquals("REPLAY",state(r).getString("completion_kind"))
        assertFalse(r.c.active);assertNull(r.c.mapPosition());assertEquals(0,r.locations.subscriptions)
        r.c.pause();start(r);assertEquals("REPLAY_FINISHED",state(r).getString("state"));assertFalse(r.c.active)
        r.c.load("next",bundle(2));assertEquals("READY",r.c.command("next","status",JSONObject()).getString("state"))
    }
    @Test fun rerouteCannotReplaceOriginalDestinationOrDropItsContext() {
        val r=deviated(MapPoint(37.0054,127.0));val input=r.c.beginReroute("view","request")
        for(goal in listOf(null,MapPoint(38.0,127.0))) {
            val candidate=response(input)
            goal?.let {candidate.getJSONObject("bundle").put("request_snapshot",JSONObject().put("destination",JSONObject().put("latitude",it.latitude).put("longitude",it.longitude)))}
            try {r.c.completeReroute("view","request",candidate);fail()} catch (_: IllegalArgumentException) { }
            assertEquals(1,state(r).getInt("route_version"));assertFalse(r.c.active)
        }
        val valid=response(input)
        valid.getJSONObject("bundle").put("request_snapshot",JSONObject().put("destination",JSONObject().put("latitude",37.0054).put("longitude",127.0)))
        assertEquals(2,r.c.completeReroute("view","request",valid).getInt("route_version"))
    }
    @Test fun failedGpsCleanupIsVisibleAndRetryDoesNotStartAnotherSubscription() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE");val old=r.locations.fix
        r.locations.failRemove=true;r.c.pause()
        assertTrue(state(r).getBoolean("cleanup_pending"));assertFalse(r.c.active)
        start(r,"LIVE");start(r);assertEquals(1,r.locations.subscriptions)
        old(CapturedFix(37.0,127.0,1000,1f,0f,null,false));assertNull(r.c.mapPosition());assertTrue(state(r).isNull("next"))
        try {r.c.load("new",bundle(2));fail()} catch (_: IllegalStateException) { }
        assertTrue(state(r).getBoolean("cleanup_pending"))
        r.locations.failRemove=false
        val cleaned=r.c.command("view","cleanup",JSONObject())
        assertFalse(cleaned.getBoolean("cleanup_pending"));assertEquals("ABORTED",cleaned.getString("completion_kind"))
        assertEquals(1,r.locations.subscriptions);assertFalse(r.c.active)
        start(r,"LIVE");assertEquals(2,r.locations.subscriptions)
    }
    @Test fun failedVoiceCloseDoesNotSkipGpsRemovalOrLoseRetryContextOnClose() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE")
        repeat(3) { r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false));state(r) }
        r.failClose=true
        val result=r.c.command("view","close",JSONObject())
        assertFalse(result.getBoolean("closed"));assertTrue(result.getBoolean("cleanup_pending"))
        assertEquals(1,r.locations.removals);assertFalse(r.c.active)
        start(r);assertEquals(1,r.preparations)
        r.failClose=false;r.c.command("view","cleanup",JSONObject())
        assertFalse(state(r).getBoolean("cleanup_pending"));assertEquals(1,r.locations.subscriptions)
        assertTrue(r.c.command("view","close",JSONObject()).getBoolean("closed"))
    }
    @Test fun terminalReasonSurvivesCleanupFailureAndSuccessfulRetry() {
        val r=Rig();r.c.load("view",bundle());start(r)
        r.failClose=true;repeat(70) {r.now+=1000;state(r)}
        assertEquals("REPLAY_FINISHED",state(r).getString("state"));assertTrue(state(r).getBoolean("cleanup_pending"))
        r.failClose=false;r.c.command("view","cleanup",JSONObject())
        assertEquals("REPLAY",state(r).getString("completion_kind"));assertFalse(state(r).getBoolean("cleanup_pending"))
        start(r);assertFalse(r.c.active)
    }
    @Test fun asynchronousVoiceCleanupFailureStopsActiveGuidanceAndBlocksReroute() {
        val r=deviated();r.voiceCleanup=true
        try {r.c.beginReroute("view","request");fail()} catch (_: IllegalArgumentException) { }
        r.voiceCleanup=false;r.c.load("view",bundle());start(r)
        r.voiceCleanup=true;r.c.tick()
        assertFalse(r.c.active);assertTrue(state(r).getBoolean("cleanup_pending"));assertNull(r.c.mapPosition())
    }
    @Test fun oldCleanupRequestCannotTouchANewerPreparedVersion() {
        val r=Rig();r.c.load("view",bundle(2));val before=r.closes
        try {r.c.command("view","cleanup",JSONObject().put("route_version",1).put("search_id","s").put("route_id","r"));fail()} catch (_: IllegalArgumentException) { }
        assertEquals(before,r.closes);assertEquals("READY",state(r).getString("state"))
    }
    private fun retryPayload()=JSONObject().put("search_id","s").put("route_id","r").put("route_version",1)
    @Test fun liveStartupWaitsForThreeCurrentFixesBeforePreparingVoiceOrMarker() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle())
        assertEquals("STARTING",start(r,"LIVE").getString("state"))
        repeat(2) {
            r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false))
            val pending=state(r)
            assertEquals("STARTING",pending.getString("state"));assertTrue(pending.isNull("next"))
            assertTrue(pending.isNull("remaining_saved_sec"));assertNull(r.c.mapPosition());assertEquals(0,r.preparations)
        }
        r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false))
        assertEquals("RUNNING",state(r).getString("state"));assertEquals(1,r.preparations);assertNotNull(r.c.mapPosition())
        start(r,"LIVE");assertEquals(1,r.locations.subscriptions);assertEquals(1,r.preparations)
    }
    @Test fun startupTimeoutReleasesGpsWithoutInitializingSpeech() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE")
        repeat(15) {r.now+=1000;state(r)}
        val failed=state(r)
        assertEquals("FAILED",failed.getString("state"));assertEquals("RESTART",failed.getString("location_recovery"))
        assertEquals(0,r.preparations);assertEquals(1,r.locations.removals);assertFalse(r.c.active)
    }
    @Test fun temporaryQualityLossHidesGuidanceAndRearmsWithoutANewSubscriptionOrVoiceEngine() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE")
        repeat(3) {r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false));state(r)}
        val previousPosition = requireNotNull(r.c.displayPosition())
        val before=r.voice.texts.size
        r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,100f,0f,null,false))
        val held=state(r)
        assertEquals("LOCATION_UNCERTAIN",held.getString("state"));assertEquals("WAIT",held.getString("location_recovery"))
        assertTrue(held.isNull("next"));assertTrue(held.isNull("remaining_geometry_m"));assertTrue(held.isNull("remaining_saved_sec"));assertNull(r.c.mapPosition())
        // With no reliable fix, retain the last vehicle pose and clear route-specific guidance.
        assertEquals(previousPosition.copy(progress = null, routeHeading = null, upcomingTurn = null, lastKnown = true), r.c.displayPosition())
        repeat(3) {r.now+=500;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false));state(r)}
        assertEquals("RUNNING",state(r).getString("state"));assertNotNull(r.c.mapPosition())
        assertFalse(requireNotNull(r.c.displayPosition()).lastKnown)
        assertEquals(1,r.preparations);assertEquals(1,r.locations.subscriptions);assertEquals(2,r.voice.activations);assertEquals(before,r.voice.texts.size)
    }
    @Test fun expiredPositionRequiresManualRestartAndRejectsLateCallbacks() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE")
        repeat(3) {r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false));state(r)}
        val old=r.locations.fix
        repeat(6) {r.now+=1000;state(r)}
        assertEquals("POSITION_EXPIRED",state(r).getString("location_issue"));assertFalse(r.c.active);assertEquals(1,r.locations.removals)
        old(CapturedFix(37.0,127.0,r.now,1f,0f,null,false))
        assertNull(r.c.mapPosition());assertEquals(1,r.locations.subscriptions)
    }
    @Test fun weakGpsDuringRematchingKeepsTheLastVisibleVehiclePointWithoutJumpingBack() {
        val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE")
        repeat(3) {r.now+=1000;r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false));state(r)}
        val matched = requireNotNull(r.c.displayPosition())
        r.now+=1000
        r.locations.fix(CapturedFix(37.0001,127.0,r.now,4f,10f,180f,false))
        assertEquals("LOCATION_UNCERTAIN", state(r).getString("state"))
        val observed = requireNotNull(r.c.displayPosition())
        assertNotEquals(matched.point, observed.point)
        assertNull(observed.progress)
        assertEquals(observed, r.c.displayPosition())
        r.now+=1000
        r.locations.fix(CapturedFix(37.0003,127.0,r.now,100f,0f,null,false));state(r)
        assertEquals(observed.copy(lastKnown = true), r.c.displayPosition())
        assertNull(r.c.mapPosition())
    }
    @Test fun gpsPermissionAndProviderLossHaveDistinctRecoveryWithoutAutomaticRestart() {
        for(issue in listOf("GPS_DISABLED","PERMISSION_REQUIRED","SOURCE_UNAVAILABLE")) {
            val r=Rig();r.locations.allowed=true;r.c.load("view",bundle());start(r,"LIVE")
            when(issue) {"GPS_DISABLED"->r.locations.gps=false;"PERMISSION_REQUIRED"->r.locations.allowed=false;else->r.locations.unavailable()}
            val stopped=state(r)
            assertEquals(issue,stopped.getString("location_issue"));assertFalse(r.c.active);assertEquals(1,r.locations.removals)
            r.locations.allowed=true;r.locations.gps=true;state(r)
            assertEquals(1,r.locations.subscriptions);assertNull(r.c.mapPosition())
        }
    }
    @Test fun staleVersionStopCannotPauseCurrentVersion() {
        val r=Rig();r.c.load("view",bundle(2));start(r)
        val closes=r.closes
        try {r.c.command("view","stop",retryPayload());fail()} catch(_: IllegalArgumentException) { }
        assertTrue(r.c.active);assertEquals(closes,r.closes);assertEquals("RUNNING",state(r).getString("state"))
    }
    @Test fun retryWaitsThenCapturesNewNativeFixesWithoutResumingOldGuidance() {
        val r=deviated();r.c.beginReroute("view","first");r.c.pause()
        var body: JSONObject?=null
        try {r.c.refreshReroute("view","retry",retryPayload()) {body=it};fail()} catch (_: IllegalArgumentException) { }
        r.now+=10000;r.c.refreshReroute("view","retry",retryPayload()) {body=it}
        assertEquals("REROUTE_LOCATING",state(r).getString("state"));assertTrue(r.c.needsTick);assertFalse(r.c.active)
        repeat(3) {r.now+=1000;r.locations.fix(CapturedFix(37.0001,127.002,r.now,1f,0f,null,false));state(r)}
        assertNotNull(body);assertEquals(127.002,body!!.getJSONObject("origin").getDouble("longitude"),0.0)
        assertEquals(1,body!!.getInt("route_version"));assertFalse(state(r).has("origin"))
        assertEquals(2,r.locations.subscriptions);assertEquals(2,r.locations.removals);assertFalse(r.c.needsTick)
        assertTrue(state(r).isNull("next"));assertNull(r.c.mapPosition())
    }
    @Test fun stoppedRefreshAndOldCallbacksCannotGenerateANewRequest() {
        val r=deviated();var completions=0;var body: JSONObject?=null
        r.c.refreshReroute("view","retry",retryPayload()) {completions++;body=it}
        val old=r.locations.fix;r.c.pause()
        repeat(3) {r.now+=1000;old(CapturedFix(37.0,127.001,r.now,1f,0f,null,false))}
        assertEquals(1,completions);assertNull(body);assertFalse(r.c.needsTick)
        r.c.load("new",bundle(2));assertEquals("READY",r.c.command("new","status",JSONObject()).getString("state"))
    }
    @Test fun failedFreshRemovalBlocksHttpBodyUntilExplicitCleanup() {
        val r=deviated();var body: JSONObject?=null
        r.c.refreshReroute("view","retry",retryPayload()) {body=it};r.locations.failRemove=true
        repeat(3) {r.now+=1000;r.locations.fix(CapturedFix(37.0,127.001,r.now,1f,0f,null,false));state(r)}
        assertNull(body);assertTrue(state(r).getBoolean("cleanup_pending"));assertFalse(r.c.needsTick)
        r.locations.failRemove=false;r.c.command("view","cleanup",JSONObject())
        assertFalse(state(r).getBoolean("cleanup_pending"));assertEquals(2,r.locations.subscriptions)
    }
    @Test fun freshCaptureTimesOutAndRejectsTheWrongBaseWithoutSubscribing() {
        val r=deviated()
        try {r.c.refreshReroute("view","wrong",retryPayload().put("route_version",2)) {};fail()} catch (_: IllegalArgumentException) { }
        assertEquals(1,r.locations.subscriptions)
        var completed=false;r.c.refreshReroute("view","retry",retryPayload()) {assertNull(it);completed=true}
        repeat(15) {r.now+=1000;state(r)}
        assertTrue(completed);assertFalse(r.c.needsTick);assertEquals("REROUTE_REQUIRED",state(r).getString("state"))
    }
    @Test fun clientSilenceStopsFreshCaptureAndRevokedPermissionBlocksOldOrigin() {
        val r=deviated();var done=false
        r.c.refreshReroute("view","retry",retryPayload()) {assertNull(it);done=true}
        r.now+=6000;r.c.tick()
        assertTrue(done);assertFalse(r.c.needsTick);assertEquals(2,r.locations.removals)
        val revoked=deviated();revoked.locations.allowed=false
        try {revoked.c.beginReroute("view","request");fail()} catch (_: IllegalArgumentException) { }
        assertEquals(1,revoked.locations.subscriptions)
    }
}
