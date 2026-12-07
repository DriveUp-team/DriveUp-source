package com.driveup.app.diagnostics

import org.junit.Assert.*
import org.junit.Test

/** Synthetic callbacks exercise the LIVE adapter contract; these are not physical GPS tests. */
class LiveRouteGuidanceSessionTest {
    private class Locations : LiveRouteLocationSource {
        var allowed=true; var subscriptions=0; var removals=0; var active=0
        var failSubscribe=false; var failRemove=false
        lateinit var fix: (CapturedFix)->Unit
        lateinit var unavailable: ()->Unit
        override fun precise()=allowed
        override fun subscribe(onFix: (CapturedFix)->Unit,onUnavailable: ()->Unit) {
            subscriptions++;active++;fix=onFix;unavailable=onUnavailable
            if(failSubscribe) throw IllegalStateException()
        }
        override fun unsubscribe() {
            removals++
            if(failRemove) throw IllegalStateException()
            active=0
        }
    }
    private class Voice : ReplayVoice {
        override var ready=true
        var active: ReplayToken?=null; var cancellations=0
        val stages=mutableListOf<Pair<String,String>>()
        override fun activate(token: ReplayToken) { active=token }
        override fun cancel() { cancellations++ }
        override fun speak(token: ReplayToken,guideId: String,stage: String,text: String): Boolean {
            assertEquals(active,token)
            assertTrue(text.startsWith("약 ") || text.startsWith("잠시 후, ") || stage == "SAFETY" && text.contains("사고 다발 구간"))
            assertFalse(text.contains("시험"))
            stages.add(guideId to stage);return true
        }
    }
    private val scale=6371008.8*Math.PI/180
    private fun bundle(version: Long=1): SavedReplaySelection {
        val ys=listOf(0.0,300.0,600.0).map { 37.0+it/scale }
        return SavedReplaySelection("s","r",version,"synthetic",ys.map { SavedGeometryPoint(127.0,it) },listOf(
            SavedGuide("start",0,100,"합성 출발",127.0,ys[0],0.0,0),
            SavedGuide("turn",1,1,"합성 좌회전",127.0,ys[1],300.0,1),
            SavedGuide("end",2,101,"합성 도착",127.0,ys[2],600.0,2)),600.0,60.0)
    }
    private class Rig(val locations: Locations=Locations(), val voice: Voice=Voice()) {
        var now=0L
        val session=LiveRouteGuidanceSession(locations,voice) { now }
    }
    private fun send(r: Rig, meters: Double, mocked: Boolean=false, accuracy: Float=1f, speed: Float=10f, bearing: Float=0f) {
        r.now+=1000
        r.locations.fix(CapturedFix(37.0+meters/scale,127.0,r.now,accuracy,speed,bearing,mocked))
    }
    private fun acquire(r: Rig) { send(r,0.0);send(r,0.0);send(r,1.0) }
    private fun approach(r: Rig) { for(i in 1..9) send(r,i*30.0) }

    @Test fun liveFixesDriveSavedInstructionAndEachStageOnlyOnce() {
        val r=Rig();r.session.start(bundle(),true);acquire(r);approach(r)
        val stops = r.voice.cancellations
        send(r,280.0)
        assertEquals(listOf("turn" to "PREPARE","turn" to "NEAR"),r.voice.stages)
        assertEquals(1,r.locations.active);assertTrue(r.session.ownsSubscription)
        send(r,310.0);assertEquals("end",r.session.guidance.upcoming!!.guideId)
        assertEquals(stops, r.voice.cancellations)
        assertEquals(2,r.voice.stages.size) // No arrival announcement or reward.
    }
    @Test fun historicalHotspotsSpeakOnceWithoutReplacingTurnGuidance() {
        val rig = Rig()
        rig.session.start(bundle().copy(accidentHotspotDistancesM = listOf(435, 460)), true)
        acquire(rig)
        for (metres in 20..440 step 20) send(rig, metres.toDouble())
        assertEquals(listOf("turn" to "PREPARE", "turn" to "NEAR"),
            rig.voice.stages.filterNot { it.second == "SAFETY" })
        assertEquals(listOf("hotspot-435" to "SAFETY"), rig.voice.stages.filter { it.second == "SAFETY" })
    }

    @Test fun ambiguousCrossingHoldsNewSpeechAndKeepsAnAudibleManeuverOnlyWhileLastMatchIsFresh() {
        fun crossing(): Rig {
            // The last east-west segment revisits the first northbound stretch at 100 m.
            val xy = listOf(0 to 0, 0 to 100, 0 to 120, 15 to 120, 15 to 100, -30 to 100)
            val points = xy.map { (x, y) -> SavedGeometryPoint(
                127.0 + x / (scale * kotlin.math.cos(Math.toRadians(37.0))), 37.0 + y / scale) }
            val guides = listOf(0, 1, 2, 5).mapIndexed { order, index ->
                SavedGuide("g$order", order, if (order == 0) 100 else if (order == 3) 101 else 1,
                    "다음 좌회전", points[index].longitude, points[index].latitude, order * 100.0, index)
            }
            val rig = Rig()
            rig.session.guidance.probe.continuousLive = true
            rig.session.start(bundle().copy(geometry = points, guides = guides), true)
            acquire(rig)
            for (m in listOf(25.0, 50.0, 80.0)) send(rig, m)
            assertTrue(rig.voice.stages.isNotEmpty())
            return rig
        }
        val recovered = crossing()
        val before = recovered.voice.cancellations
        val lines = recovered.voice.stages.size
        recovered.now += 1000 // Both passes around this small block are still reachable after this gap.
        send(recovered, 100.0, speed = 0f)
        assertTrue(recovered.session.guidance.probe.result.ambiguousRoad)
        recovered.session.tick()
        assertNull(recovered.session.guidance.upcoming)
        assertEquals(lines, recovered.voice.stages.size)
        for (m in listOf(108.0, 109.0, 110.0)) send(recovered, m)
        assertNotNull(recovered.session.guidance.upcoming)
        assertEquals(before, recovered.voice.cancellations)

        val lost = crossing()
        val stops = lost.voice.cancellations
        lost.now += 1000
        send(lost, 100.0, speed = 0f)
        lost.now += 5000
        lost.session.tick()
        assertTrue(lost.voice.cancellations > stops)
        assertFalse(lost.session.speechEnabled)
    }
    @Test fun mockFixesNeverAcquireLiveGuidance() {
        val r=Rig();r.session.start(bundle(),true)
        repeat(5) { send(r,0.0,mocked=true) }
        assertNull(r.session.guidance.upcoming);assertTrue(r.voice.stages.isEmpty())
    }
    @Test fun lowAccuracyAndWrongHeadingCancelAndHideUpcoming() {
        val r=Rig();r.session.start(bundle(),true);acquire(r)
        val before=r.voice.cancellations
        send(r,5.0,accuracy=100f)
        assertNull(r.session.guidance.upcoming);assertTrue(r.voice.cancellations>before)
        repeat(3) { send(r,5.0) };assertNotNull(r.session.guidance.upcoming)
        send(r,10.0,bearing=180f)
        assertNull(r.session.guidance.upcoming)
    }
    @Test fun staleFixAfterSilenceRequiresManualRestart() {
        val r=Rig();r.session.start(bundle(),true);acquire(r)
        r.now+=6000;r.session.tick();assertNull(r.session.guidance.upcoming)
        repeat(4) { send(r,5.0) };assertNull(r.session.guidance.upcoming)
        r.session.start(bundle(),true);acquire(r);assertNotNull(r.session.guidance.upcoming)
    }
    @Test fun revokedPermissionStopsSubscriptionAndLateCallbacks() {
        val r=Rig();r.session.start(bundle(),true);acquire(r)
        val queued=r.locations.fix
        r.locations.allowed=false;r.session.tick()
        assertEquals(0,r.locations.active);assertNull(r.session.guidance.token)
        queued(CapturedFix(37.0,127.0,r.now,1f,0f,null,false))
        assertNull(r.session.guidance.upcoming);assertTrue(r.voice.stages.isEmpty())
        r.locations.allowed=true;r.session.tick();assertEquals(1,r.locations.subscriptions)
    }
    @Test fun deniedPermissionAndInvalidAnchorsNeverSubscribe() {
        val r=Rig();r.locations.allowed=false;r.session.start(bundle(),true)
        assertEquals(0,r.locations.subscriptions)
        r.locations.allowed=true
        val invalid=bundle().let { it.copy(guides=it.guides.map { g -> g.copy(geometryIndex=null) }) }
        r.session.start(invalid,true)
        assertEquals(0,r.locations.subscriptions);assertNull(r.session.guidance.token)
    }
    @Test fun repeatedStartRemovesOldSubscriptionAndRejectsOldVersion() {
        val r=Rig();r.session.start(bundle(),true);acquire(r)
        val queued=r.locations.fix;val old=r.session.guidance.token!!
        r.session.start(bundle(2),true)
        queued(CapturedFix(37.0,127.0,r.now+1000,1f,0f,null,false))
        assertNull(r.session.guidance.upcoming)
        assertFalse(r.session.guidance.receive(old,CapturedFix(37.0,127.0,r.now,1f,0f,null,false),r.now))
        assertEquals(1,r.locations.active);assertEquals(1,r.locations.removals)
        assertEquals(2L,r.session.guidance.token!!.version)
    }
    @Test fun stopAndProviderLossReleaseAndCannotAutoResume() {
        val r=Rig();r.session.start(bundle(),true);acquire(r)
        val unavailable=r.locations.unavailable
        r.session.stop();r.session.stop();r.session.tick();unavailable()
        assertEquals(1,r.locations.removals);assertEquals(0,r.locations.active)
        assertNull(r.session.guidance.upcoming);assertNull(r.session.guidance.token)
        r.session.start(bundle(),true);r.locations.unavailable()
        assertEquals(0,r.locations.active);assertFalse(r.session.speechEnabled)
    }
    @Test fun partiallyFailedRegistrationIsRemoved() {
        val r=Rig();r.locations.failSubscribe=true;r.session.start(bundle(),true)
        assertEquals(1,r.locations.removals);assertEquals(0,r.locations.active)
        assertFalse(r.session.ownsSubscription);assertNull(r.session.guidance.token)
    }
    @Test fun failedRemovalBlocksASecondRegistrationUntilCleanupSucceeds() {
        val r=Rig();r.session.start(bundle(),true);r.locations.failRemove=true
        r.session.stop();r.session.start(bundle(2),true)
        assertEquals(1,r.locations.subscriptions);assertTrue(r.session.ownsSubscription)
        assertNull(r.session.guidance.token);assertNull(r.session.guidance.upcoming)
        r.locations.failRemove=false;r.session.start(bundle(2),true)
        assertEquals(2,r.locations.subscriptions);assertEquals(1,r.locations.active)
    }
    @Test fun matcherOnlyModeDoesNotActivateOrSpeak() {
        val r=Rig();r.session.start(bundle());acquire(r);approach(r)
        assertNotNull(r.session.guidance.upcoming);assertNull(r.voice.active);assertTrue(r.voice.stages.isEmpty())
    }
    @Test fun initializationDoesNotQueueMissedPrepareStage() {
        val r=Rig();r.voice.ready=false;r.session.start(bundle(),true);acquire(r)
        for(i in 1..6) send(r,i*30.0)
        r.voice.ready=true;send(r,190.0);assertTrue(r.voice.stages.isEmpty())
        for(m in listOf(220.0,250.0,280.0)) send(r,m)
        assertEquals(listOf("turn" to "NEAR"),r.voice.stages)
    }
    @Test fun outOfOrderFixCannotReviveAnInstruction() {
        val r=Rig();r.session.start(bundle(),true);acquire(r);approach(r)
        val next=r.session.guidance.upcoming;val count=r.voice.stages.size
        r.locations.fix(CapturedFix(37.0,127.0,1000,1f,10f,0f,false))
        assertEquals(next,r.session.guidance.upcoming);assertEquals(count,r.voice.stages.size)
    }
    @Test fun frozenGuidesCannotChangeDuringAnActiveSubscription() {
        val r=Rig();val original=bundle();val guides=original.guides.toMutableList()
        r.session.start(original.copy(guides=guides),true)
        guides[1]=guides[1].copy(id="changed",text="changed")
        acquire(r);approach(r)
        assertEquals(listOf("turn" to "PREPARE","turn" to "NEAR"),r.voice.stages)
    }
    @Test fun permissionRevokedInCallbackStopsBeforeAcceptingTheFix() {
        val r=Rig();r.session.start(bundle(),true);acquire(r)
        r.locations.allowed=false;send(r,30.0)
        assertEquals(0,r.locations.active);assertNull(r.session.guidance.token)
        assertTrue(r.voice.stages.isEmpty())
    }
    @Test fun liveStagesRespectTheRealVoiceGateMuteFailureAndStop() {
        class Engine : ReplaySpeechEngine {
            var calls=0;var stops=0;var shutdowns=0
            override fun speak(text: String,utteranceId: String): Boolean { calls++;return false }
            override fun stop() { stops++ }
            override fun shutdown() { shutdowns++ }
        }
        val locations=Locations();val engine=Engine();val gate=ReplayVoiceGate()
        gate.initialized(gate.beginInitialization(),engine,true);gate.mute(true)
        var now=0L;val session=LiveRouteGuidanceSession(locations,gate) { now }
        session.start(bundle(),true)
        fun fix(meters: Double) {
            now+=1000;locations.fix(CapturedFix(37.0+meters/scale,127.0,now,1f,10f,0f,false))
        }
        fix(0.0);fix(0.0);fix(1.0)
        for(i in 1..6) fix(i*30.0)
        assertEquals(0,engine.calls)
        gate.mute(false);fix(190.0);assertEquals(0,engine.calls)
        for(meters in listOf(220.0,250.0,280.0,290.0)) fix(meters)
        assertEquals(1,engine.calls)
        val before=engine.stops;session.stop();assertTrue(engine.stops>before)
        fix(295.0);assertEquals(1,engine.calls)
        gate.close();assertEquals(1,engine.shutdowns)
    }
}
