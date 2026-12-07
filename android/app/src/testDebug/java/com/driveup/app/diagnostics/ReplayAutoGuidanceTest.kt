package com.driveup.app.diagnostics

import java.io.File
import org.junit.Assert.*
import org.junit.Test

class ReplayAutoGuidanceTest {
    private class Voice : ReplayVoice {
        override var ready=true
        var active: ReplayToken?=null
        val stages=mutableListOf<Pair<String,String>>()
        var cancellations=0
        override fun activate(token: ReplayToken) { active=token }
        override fun cancel() { cancellations++ }
        override fun speak(token: ReplayToken,guideId: String,stage: String,text: String): Boolean {
            assertEquals(active,token); assertTrue(text.startsWith("경로 미리보기.")); stages.add(guideId to stage); return true
        }
    }
    private fun bundle(version: Long=1): SavedReplaySelection {
        val points=listOf(SavedGeometryPoint(127.0,37.0),SavedGeometryPoint(127.0,37.0027),SavedGeometryPoint(127.0,37.0054))
        return SavedReplaySelection("s","r",version,"2026-10-29",points,listOf(
            SavedGuide("start",0,100,"출발",127.0,37.0,0.0,0),
            SavedGuide("turn",1,1,"좌회전",127.0,37.0027,300.0,1),
            SavedGuide("end",2,101,"목적지",127.0,37.0054,600.0,2)),600.0,60.0)
    }
    private fun fix(time: Long,meters: Double,accuracy: Float=1f,mocked: Boolean=true) =
        CapturedFix(37.0+meters/(6371008.8*Math.PI/180),127.0,time,accuracy,0f,null,mocked)
    private fun acquire(g: ReplayAutoGuidance,t: ReplayToken) {
        assertFalse(g.receive(t,fix(1000,0.0),1000)); assertFalse(g.receive(t,fix(2000,0.0),2000)); assertTrue(g.receive(t,fix(3000,1.0),3000))
    }
    @Test fun approachingGuideAutomaticallyRequestsEachStageOnce() {
        val voice=Voice(); val g=ReplayAutoGuidance(voice); val t=g.start(bundle()); acquire(g,t)
        var now=3000L
        for(m in listOf(30.0,60.0,90.0,120.0,150.0,180.0,210.0,240.0,270.0,280.0)) { now+=1000; g.receive(t,fix(now,m),now) }
        assertEquals(listOf("turn" to "PREPARE","turn" to "NEAR"),voice.stages)
        now+=1000; g.receive(t,fix(now,310.0),now)
        assertEquals("end",g.upcoming!!.guideId); assertEquals(2,voice.stages.size)
    }
    @Test fun lowQualityAndExpiredInputCancelAndHideUpcoming() {
        val voice=Voice(); val g=ReplayAutoGuidance(voice); val t=g.start(bundle()); acquire(g,t)
        val before=voice.cancellations
        g.receive(t,fix(4000,5.0,100f),4000); assertNull(g.upcoming); assertTrue(voice.cancellations>before)
        (5..7).forEach { g.receive(t,fix(it*1000L,5.0),it*1000L) }
        assertNotNull(g.upcoming); g.tick(14000); assertNull(g.upcoming)
    }
    @Test fun liveInputsAndLateTokensCannotDriveAutomaticReplay() {
        val voice=Voice(); val g=ReplayAutoGuidance(voice); val old=g.start(bundle()); acquire(g,old)
        assertFalse(g.receive(old,fix(4000,5.0,mocked=false),4000)); assertNull(g.upcoming)
        val next=g.start(bundle(2)); assertFalse(g.receive(old,fix(5000,10.0),5000)); assertEquals(next,g.token)
        acquire(g,next); g.stop(); assertFalse(g.subscriptionActive)
        assertFalse(g.receive(next,fix(6000,10.0),6000)); assertNull(g.upcoming)
    }
    @Test fun initializationDoesNotCauseMissedStageToPlayLater() {
        val voice=Voice(); voice.ready=false
        val b=bundle().let { it.copy(geometry=listOf(it.geometry[0],SavedGeometryPoint(127.0,37.001),it.geometry[2]),
            guides=listOf(it.guides[0],it.guides[1].copy(latitude=37.001),it.guides[2])) }
        val g=ReplayAutoGuidance(voice); val t=g.start(b); acquire(g,t)
        assertTrue(voice.stages.isEmpty()); voice.ready=true
        g.receive(t,fix(4000,5.0),4000); assertTrue(voice.stages.isEmpty())
        g.receive(t,fix(5000,30.0),5000); g.receive(t,fix(6000,65.0),6000)
        assertEquals(listOf("turn" to "NEAR"),voice.stages)
    }
    @Test fun presentationPauseKeepsConsumedStagesAndNeverReplaysThemOnResume() {
        val voice=Voice();val g=ReplayAutoGuidance(voice);val token=g.start(bundle());acquire(g,token)
        g.presentation(false)
        var time=3000L
        for(m in listOf(30.0,60.0,90.0,120.0,150.0,180.0)) {time+=1000;g.receive(token,fix(time,m),time)}
        assertTrue(voice.stages.isEmpty())
        g.presentation(true);time+=1000;g.receive(token,fix(time,185.0),time)
        assertTrue(voice.stages.isEmpty())
        for(m in listOf(210.0,240.0,270.0,280.0)) {time+=1000;g.receive(token,fix(time,m),time)}
        assertEquals(listOf("turn" to "NEAR"),voice.stages)
        g.presentation(false);g.presentation(true);time+=1000;g.receive(token,fix(time,285.0),time)
        assertEquals(1,voice.stages.size)
    }
    @Test fun backwardAndOutOfOrderFixesNeverReadPassedInstruction() {
        val voice=Voice(); val g=ReplayAutoGuidance(voice); val t=g.start(bundle()); acquire(g,t)
        for(i in 1..11)g.receive(t,fix(3000+i*1000L,i*30.0),3000+i*1000L)
        val count=voice.stages.size; val next=g.upcoming
        assertFalse(g.receive(t,fix(1000,5.0),15000)); assertEquals(next,g.upcoming)
        assertFalse(g.receive(t,fix(15000,20.0),15000)); assertNull(g.upcoming); assertEquals(count,voice.stages.size)
    }
    @Test fun timerPlayerSynthesizesPositionsAndStopsWithoutRestart() {
        var now=0L; val voice=Voice(); val g=ReplayAutoGuidance(voice); val player=ReplayAutoPlayer(g) { now }
        player.start(bundle())
        repeat(70) { now+=1000; player.tick() }
        assertFalse(player.running); assertFalse(g.subscriptionActive)
        assertEquals(listOf("turn" to "PREPARE","turn" to "NEAR"),voice.stages)
        val count=voice.stages.size; now+=1000; player.tick(); assertEquals(count,voice.stages.size)
        player.start(bundle()); now+=6000; player.tick(); assertFalse(player.running)
        player.start(bundle()); now-=1000; player.tick(); assertFalse(player.running)
    }
    @Test fun shortSegmentsSkipPrepareAndNeverReadSkippedTurnsLate() {
        val v=Voice(); val original=bundle()
        val scale=6371008.8*Math.PI/180
        val points=listOf(0.0,10.0,20.0,600.0).map { SavedGeometryPoint(127.0,37.0+it/scale) }
        val b=original.copy(geometry=points,guides=listOf(original.guides[0],
            original.guides[1].copy(latitude=points[1].latitude,geometryIndex=1),
            original.guides[1].copy(id="turn2",sourceIndex=2,latitude=points[2].latitude,geometryIndex=2),
            original.guides[2].copy(sourceIndex=3,latitude=points[3].latitude,geometryIndex=3)))
        val g=ReplayAutoGuidance(v); val t=g.start(b); acquire(g,t)
        assertEquals(listOf("turn" to "NEAR"),v.stages)
        g.receive(t,fix(4000,30.0),4000)
        assertEquals("end",g.upcoming!!.guideId)
        assertEquals(listOf("turn" to "NEAR"),v.stages)
    }
    @Test fun nearStageMissedDuringInitializationIsNotRetriedOnReady() {
        val v=Voice(); v.ready=false; val original=bundle()
        val y=37.0+30.0/(6371008.8*Math.PI/180)
        val b=original.copy(geometry=listOf(original.geometry[0],SavedGeometryPoint(127.0,y),original.geometry[2]),
            guides=listOf(original.guides[0],original.guides[1].copy(latitude=y),original.guides[2]))
        val g=ReplayAutoGuidance(v); val t=g.start(b); acquire(g,t)
        v.ready=true; g.receive(t,fix(4000,5.0),4000)
        assertTrue(v.stages.isEmpty())
    }
    @Test fun muteAndEngineFailureDoNotQueueRetries() {
        class Engine : ReplaySpeechEngine {
            var calls=0
            override fun speak(text: String,utteranceId: String): Boolean { calls++; return false }
            override fun stop() = Unit
            override fun shutdown() = Unit
        }
        val engine=Engine(); val gate=ReplayVoiceGate(); val request=gate.beginInitialization()
        gate.initialized(request,engine,true); gate.mute(true)
        val g=ReplayAutoGuidance(gate); val t=g.start(bundle()); acquire(g,t)
        for(i in 1..5)g.receive(t,fix(3000+i*1000L,i*30.0),3000+i*1000L)
        assertEquals(0,engine.calls)
        gate.mute(false); g.receive(t,fix(9000,170.0),9000); assertEquals(0,engine.calls)
        for(i in 1..4)g.receive(t,fix(9000+i*1000L,170.0+i*30),9000+i*1000L)
        assertEquals(1,engine.calls)
        g.receive(t,fix(14000,295.0),14000); assertEquals(1,engine.calls)
        g.stop(); gate.close()
    }
    @Test fun actualSavedGeometryFeedsMatcherAndStagesWithoutGpsOrRawLogging() {
        val path=System.getProperty("driveup.privateGuidance")
        org.junit.Assume.assumeTrue(path!=null && File(path).exists())
        val b=SavedReplaySelection.parse(File(path!!).readText())
        var now=0L; val voice=Voice(); val g=ReplayAutoGuidance(voice); val player=ReplayAutoPlayer(g) { now }
        player.start(b); assertTrue(player.running)
        repeat(120) { now+=1000; player.tick() }
        assertTrue(voice.stages.isNotEmpty())
        assertEquals(voice.stages.distinct().size,voice.stages.size)
        player.stop(); assertFalse(g.subscriptionActive); assertNull(g.upcoming)
    }
}
