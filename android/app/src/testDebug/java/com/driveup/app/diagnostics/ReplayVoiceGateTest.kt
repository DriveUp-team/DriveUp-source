package com.driveup.app.diagnostics

import java.io.File
import org.junit.Assert.*
import org.junit.Test

class ReplayVoiceGateTest {
    private class Engine : ReplaySpeechEngine {
        val texts = mutableListOf<String>()
        val ids = mutableListOf<String>()
        var stops = 0; var shutdowns = 0; var accept = true
        var failStop=false;var failShutdown=false
        override fun speak(text: String, utteranceId: String): Boolean { texts.add(text); ids.add(utteranceId); return accept }
        override fun stop() { stops++;if(failStop) error("synthetic failure") }
        override fun shutdown() { shutdowns++;if(failShutdown) error("synthetic failure") }
    }
    private val token = ReplayToken(1, "s", "r", 1)
    private fun ready(gate: ReplayVoiceGate, engine: Engine): Long {
        val request = gate.beginInitialization(); gate.pending(request, engine)
        gate.initialized(request, engine, true); gate.activate(token); return request
    }
    @Test fun neverQueuesBeforeInitializationOrOnLateSuccess() {
        val gate = ReplayVoiceGate(); val engine = Engine()
        val request = gate.beginInitialization(); gate.pending(request, engine); gate.activate(token)
        assertFalse(gate.speak(token, "g", "NEAR", "우회전")); assertTrue(engine.texts.isEmpty())
        gate.initialized(request, engine, true)
        assertTrue(engine.texts.isEmpty())
        assertTrue(gate.speak(token, "g", "NEAR", "우회전"))
        assertFalse(gate.speak(token, "g", "NEAR", "우회전")); assertEquals(1, engine.texts.size)
    }
    @Test fun koreanUnsupportedAndInitializationFailureCloseEngine() {
        val gate = ReplayVoiceGate(); val engine = Engine()
        val request = gate.beginInitialization(); gate.pending(request, engine); gate.initialized(request, engine, false)
        assertFalse(gate.ready); assertEquals(1, engine.shutdowns)
        assertFalse(gate.speak(token, "g", "NEAR", "좌회전"))
    }
    @Test fun speedWarningUsesTheCurrentLimitAndYieldsToTurnSpeech() {
        val gate = ReplayVoiceGate(); val engine = Engine(); ready(gate, engine)
        var silenced = 0
        gate.silenceSpeedChime = { silenced++ }
        assertTrue(gate.speak(token, "g", "NEAR", "우회전"))
        assertEquals(1, silenced)
        assertFalse(gate.speakSpeedWarning(50))
        gate.event(engine.ids.last(), done = true)
        assertTrue(gate.speakSpeedWarning(50))
        assertEquals(1, silenced)
        assertTrue(engine.texts.last().contains("시속 50킬로미터"))
        assertTrue(gate.speak(token, "g2", "NEAR", "좌회전"))
        assertEquals("좌회전",engine.texts.last())
        gate.mute(true)
        assertEquals(3, silenced)
        assertFalse(gate.speakSpeedWarning(30))
        gate.close()
        assertEquals(4, silenced)
    }
    @Test fun inProgressManeuverFinishesThenOnlyLatestValidStageIsReadAtItsCurrentDistance() {
        val gate = ReplayVoiceGate(); val engine = Engine(); ready(gate, engine)
        val stops = engine.stops
        assertTrue(gate.speak(token, "a", "PREPARE", "첫 안내"))
        val first = engine.ids.single()
        assertTrue(gate.speak(token, "a", "NEAR", "지난 지점"))
        gate.discardPending(token)
        assertTrue(gate.speak(token, "b", "PREPARE", "먼 거리"))
        var distance = 48
        assertTrue(gate.speakLatest(token, "b", "NEAR") { "좌회전 ${distance}m" })
        distance = 22
        gate.mute(false)
        gate.event(first) // onStart is not a completion.
        assertEquals(listOf("첫 안내"), engine.texts)
        assertEquals(stops, engine.stops)
        gate.event(first, done = true)
        gate.event(first, failed = true) // late duplicate from the previous sentence
        assertEquals(listOf("첫 안내", "좌회전 22m"), engine.texts)
        assertTrue(gate.speaking)
        assertFalse(gate.speakSpeedWarning(50))
        gate.event(engine.ids.last(), done = true)
        assertFalse(gate.speaking)
        assertEquals(stops, engine.stops)
    }
    @Test fun completionCannotStartWithdrawnMutedStoppedOrReplacedRouteCues() {
        for (boundary in listOf("passed", "mute", "cancel", "replace", "close")) {
            val gate = ReplayVoiceGate(); val engine = Engine(); ready(gate, engine)
            gate.speak(token, "a", "PREPARE", "첫 안내")
            val active = engine.ids.single()
            gate.speak(token, "a", "NEAR", "지난 안내")
            when (boundary) {
                "passed" -> gate.discardPending(token)
                "mute" -> gate.mute(true)
                "cancel" -> gate.cancel()
                "replace" -> gate.activate(token.copy(epoch = 2, version = 2))
                "close" -> gate.close()
            }
            assertEquals(boundary, boundary == "passed", gate.speaking)
            gate.event(active, done = true)
            assertEquals(boundary, listOf("첫 안내"), engine.texts)
        }
    }
    @Test fun closeWhileInitializingDisposesPendingEngineAndLateResultCannotRevive() {
        val gate = ReplayVoiceGate(); val engine = Engine()
        val request = gate.beginInitialization(); gate.pending(request, engine); gate.close()
        assertEquals(1, engine.shutdowns)
        gate.initialized(request, engine, true); assertFalse(gate.ready)
        assertTrue(engine.texts.isEmpty())
    }
    @Test fun versionChangesAndCancelIgnoreOldCallbacks() {
        val gate = ReplayVoiceGate(); val engine = Engine(); ready(gate, engine)
        gate.speak(token, "g", "NEAR", "우회전"); val old = engine.ids.last()
        val next = token.copy(epoch = 2, version = 2); gate.activate(next)
        assertFalse(gate.speak(token, "g", "NEAR", "옛 안내"))
        gate.speak(next, "g", "NEAR", "새 안내"); val before = gate.status
        gate.event(old, failed = true); assertEquals(before, gate.status)
        gate.cancel(); val cancelled = gate.status
        gate.event(engine.ids.last(), done = true); assertEquals(cancelled, gate.status)
        assertTrue(engine.stops >= 2)
    }
    @Test fun stopShutdownAndMuteNeverReplayMissedGuides() {
        val gate = ReplayVoiceGate(); val engine = Engine(); ready(gate, engine)
        gate.mute(true); assertTrue(gate.speak(token, "g", "NEAR", "음소거")); assertTrue(engine.texts.isEmpty())
        gate.mute(false); assertTrue(engine.texts.isEmpty())
        assertFalse(gate.speak(token, "g", "NEAR", "지나간 안내"))
        gate.speak(token, "g2", "NEAR", "새 안내"); val id = engine.ids.last(); gate.close()
        val stopped = gate.status; gate.event(id, failed = true); assertEquals(stopped, gate.status)
        assertEquals(1, engine.shutdowns); assertFalse(gate.ready)
    }
    @Test fun engineRequestFailureIsVisibleAndNotAutomaticallyRetried() {
        val gate = ReplayVoiceGate(); val engine = Engine(); ready(gate, engine); engine.accept = false
        assertFalse(gate.speak(token, "g", "NEAR", "안내")); assertEquals("음성 안내를 재생하지 못했어요.", gate.status)
        assertFalse(gate.speak(token, "g", "NEAR", "안내")); assertEquals(1, engine.texts.size)
    }
    @Test fun actualStoredGuideTextReachesEngineAndStopCancelsIt() {
        val path = System.getProperty("driveup.privateGuidance")
        org.junit.Assume.assumeTrue(path != null && File(path).exists())
        var time = 1000L
        val gate = ReplayVoiceGate(); val engine = Engine()
        val request = gate.beginInitialization(); gate.pending(request, engine)
        val driver = SavedReplayDriver(gate) { ++time }
        driver.load(driver.beginLoad(), File(path!!).readText()); driver.start()
        val bundle = driver.selection!!
        assertFalse(driver.step(0)); assertEquals(0, driver.voiceEvents)
        gate.initialized(request, engine, true)
        assertTrue(engine.texts.isEmpty())
        bundle.guides.indices.forEach { assertTrue(driver.step(it)); assertFalse(driver.step(it)) }
        assertTrue(engine.texts == bundle.guides.map { it.text })
        driver.stop(); gate.close(); assertFalse(driver.subscribed); assertEquals(1, engine.shutdowns)
    }
    @Test fun shutdownFailureIsRetainedAndBlocksInitializationUntilRetrySucceeds() {
        val gate=ReplayVoiceGate();val engine=Engine();ready(gate,engine)
        gate.speak(token,"g","NEAR","합성 안내");val old=engine.ids.last()
        engine.failShutdown=true;gate.close()
        assertTrue(gate.cleanupPending);assertFalse(gate.ready)
        try {gate.beginInitialization();fail()} catch (_: IllegalStateException) { }
        gate.mute(true);assertFalse(gate.ready)
        gate.event(old,done=true);assertTrue(gate.cleanupPending)
        engine.failShutdown=false;gate.close();assertFalse(gate.cleanupPending)
        gate.mute(false);assertFalse(gate.ready);assertFalse(gate.speak(token,"new","NEAR","옛 안내"))
    }
    @Test fun failedStopStillAttemptsShutdownAndNeverSpeaksTheNextInstruction() {
        val gate=ReplayVoiceGate();val engine=Engine();ready(gate,engine)
        assertTrue(gate.speakSpeedWarning(50))
        engine.failStop=true;engine.failShutdown=true
        assertFalse(gate.speak(token,"g","NEAR","합성 안내"))
        assertTrue(engine.shutdowns>0);assertTrue(gate.cleanupPending);assertEquals(1,engine.texts.size)
        engine.failShutdown=false;gate.close();assertFalse(gate.cleanupPending)
    }
    @Test fun lateInitializationFailureDoesNotLoseItsCleanupHandle() {
        val gate=ReplayVoiceGate();val engine=Engine()
        val old=gate.beginInitialization();gate.pending(old,engine);gate.close()
        engine.failShutdown=true;gate.initialized(old,engine,true)
        assertTrue(gate.cleanupPending);assertFalse(gate.ready)
        engine.failShutdown=false;gate.close();assertFalse(gate.cleanupPending)
    }
}
