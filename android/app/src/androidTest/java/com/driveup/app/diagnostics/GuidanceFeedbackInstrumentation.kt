package com.driveup.app.diagnostics

import android.app.Activity
import android.app.Instrumentation
import android.os.Bundle
import android.os.SystemClock
import com.driveup.app.MapPoint
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Runs the APK's MediaPlayer with synthetic speed samples and observes the subsequent speech request. */
internal class GuidanceFeedbackInstrumentation(private val runner: Instrumentation) {
    /** Cross a turn while the device's Korean voice is still reading its instruction. */
    fun crossSegment() {
        val result = Bundle()
        val initialized = CountDownLatch(1)
        val finished = CountDownLatch(1)
        lateinit var speaker: AndroidReplayVoice
        lateinit var guidance: SavedRouteAutoGuidance
        lateinit var token: ReplayToken
        var ready = false
        var completed = false
        var success = false
        val positions = listOf(0, 45, 260).map { metres ->
            SavedGeometryPoint(127.0, 37.0 + Math.toDegrees(metres / 6371008.8))
        }
        val guides = listOf("출발", "시청 방면으로 우회전한 뒤 오른쪽 도로를 따라 계속 이동하세요.", "목적지")
            .mapIndexed { i, text -> SavedGuide("point-$i", i, listOf(100, 1, 101)[i], text,
                positions[i].longitude, positions[i].latitude, listOf(0.0, 45.0, 260.0)[i], i) }
        var timestamp = SystemClock.elapsedRealtime() - 5500
        fun feed(metres: Double) {
            timestamp += 1000
            val fix = CapturedFix(37.0 + Math.toDegrees(metres / 6371008.8), 127.0, timestamp, 1f, 12f, 0f, false)
            guidance.receive(token, fix, timestamp)
        }
        try {
            runner.runOnMainSync {
                speaker = AndroidReplayVoice(runner.targetContext, { enabled ->
                    ready = enabled
                    initialized.countDown()
                }, {
                    completed = speaker.gate.status == "음성 안내 켜짐"
                    finished.countDown()
                })
                guidance = SavedRouteAutoGuidance(speaker.gate, ProbeSource.LIVE)
                speaker.initialize()
            }
            check(initialized.await(12, TimeUnit.SECONDS) && ready) { "no-korean-voice" }
            var started = false
            runner.runOnMainSync {
                token = guidance.start(SavedReplaySelection("sample", "route", 1, "2026-12-02", positions, guides, 260.0, 25.0))
                listOf(0.0, 0.0, 4.0, 18.0).forEach(::feed)
                started = guidance.upcoming?.guideId == "point-1" && speaker.gate.speaking
            }
            check(started) { "guide-did-not-start" }
            SystemClock.sleep(400)
            var retained = false
            runner.runOnMainSync {
                feed(36.0)
                feed(58.0)
                retained = guidance.upcoming?.guideId == "point-2" && speaker.gate.speaking && guidance.voiceEvents == 1
            }
            check(retained) { "guide-interrupted-at-boundary" }
            check(finished.await(18, TimeUnit.SECONDS) && completed) { "sentence-did-not-finish" }
            result.putString("turn_instruction", "Korean sentence completed after passing the turn")
            success = true
        } catch (error: Exception) {
            result.putString("failure", error.message ?: error.javaClass.simpleName)
        } finally {
            runner.runOnMainSync { guidance.stop(); speaker.close() }
        }
        runner.finish(if (success) Activity.RESULT_OK else Activity.RESULT_CANCELED, result)
    }

    fun run() {
        val result = Bundle()
        val voice = ReplayVoiceGate()
        val spoken = CountDownLatch(1)
        var message = ""
        var startedAt = 0L
        var spokenAt = 0L
        var success = false
        lateinit var warning: SpeedWarning
        try {
            val goal = MapPoint(37.0, 127.0)
            val arrival = RouteArrivalGate()
            val token = MatchToken(1, "sample", "sample", 1)
            val now = SystemClock.elapsedRealtime()
            fun approach(meters: Double, timestamp: Long) = CapturedFix(
                goal.latitude + Math.toDegrees(meters / 6371000.0), goal.longitude,
                timestamp, 4f, 5f, 180f, false)
            arrival.start(token, goal)
            check(!arrival.observe(token, approach(20.1, now - 20), now)) { "outside-arrival-radius" }
            check(arrival.observe(token, approach(19.9, now - 10), now)) { "inside-arrival-radius" }
            check(!arrival.observe(token, approach(0.0, now), now)) { "repeat-arrival" }
            result.putString("arrival_threshold", "20.1m outside; 19.9m arrived once")
            runner.runOnMainSync {
                val engine = object : ReplaySpeechEngine {
                    override fun speak(text: String, utteranceId: String): Boolean {
                        message = text
                        spokenAt = SystemClock.elapsedRealtime()
                        spoken.countDown()
                        return true
                    }
                    override fun stop() {}
                    override fun shutdown() {}
                }
                val generation = voice.beginInitialization()
                voice.initialized(generation, engine, true)
                voice.activate(ReplayToken(1, "sample", "sample", 1))
                warning = SpeedWarning(runner.targetContext, voice)
                startedAt = SystemClock.elapsedRealtime()
                for (offset in listOf(-2000L, -1000L, 0L)) {
                    warning.update(50 to CapturedFix(37.0, 127.0, startedAt + offset, 3f, 16f, 0f, false, .5f))
                }
            }
            check(spoken.await(4, TimeUnit.SECONDS)) { "no-speed-reminder" }
            check(spokenAt - startedAt in 1250..2499) { "unexpected-chime-duration" }
            check(message.contains("50") && message.contains("속도를 줄여")) { "wrong-reminder" }
            result.putLong("chime_to_speech_ms", spokenAt - startedAt)
            result.putString("speed_warning", "PASS")
            val synthesis = CountDownLatch(1)
            lateinit var speaker: AndroidReplayVoice
            var completed = false
            val route = ReplayToken(1, "sample", "sample", 1)
            runner.runOnMainSync {
                speaker = AndroidReplayVoice(runner.targetContext, { ready ->
                    if (ready) {
                        speaker.gate.activate(route)
                        if (!speaker.gate.speak(route, "destination", "ARRIVAL", ARRIVAL_MESSAGE)) synthesis.countDown()
                    } else synthesis.countDown()
                }, {
                    completed = speaker.gate.status == "음성 안내 켜짐"
                    synthesis.countDown()
                })
                speaker.initialize()
            }
            try {
                check(synthesis.await(18, TimeUnit.SECONDS) && completed) { "destination-tts-incomplete" }
                result.putString("destination_tts", "Korean utterance completed")
            } finally {
                runner.runOnMainSync { speaker.close() }
            }
            success = true
        } catch (error: Exception) {
            result.putString("failure", error.message ?: error.javaClass.simpleName)
        } finally {
            runner.runOnMainSync { voice.close() }
        }
        runner.finish(if (success) Activity.RESULT_OK else Activity.RESULT_CANCELED, result)
    }
}
