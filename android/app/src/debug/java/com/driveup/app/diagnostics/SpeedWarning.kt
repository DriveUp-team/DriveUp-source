package com.driveup.app.diagnostics

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.SystemClock
import com.driveup.app.R

internal class SustainedOverspeed {
    private var previousLimit: Int? = null
    private var since = -1L
    private var lastSample = -1L
    private var lastAlert = -1L

    fun reset() {
        since = -1L
        previousLimit = null
    }

    fun due(limit: Int, fix: CapturedFix): Boolean {
        if (fix.capturedMs <= lastSample) return false
        val gap = fix.capturedMs - lastSample
        lastSample = fix.capturedMs
        val speed = fix.speedMps
        val uncertainty = fix.speedAccuracyMps ?: (3f / 3.6f)
        if (limit !in 10..130 || fix.mocked || fix.accuracyM <= 0 || !ProbeGate.fresh(0L, fix.accuracyM) ||
            uncertainty !in 0f..3f || speed == null || !speed.isFinite() || (speed - uncertainty) * 3.6 <= limit) {
            reset()
            return false
        }
        if (previousLimit != limit || since < 0 || gap > 2500) since = fix.capturedMs
        previousLimit = limit
        return fix.capturedMs - since >= 2000 && (lastAlert < 0 || fix.capturedMs - lastAlert >= 12000)
    }

    fun alerted(at: Long) { lastAlert = at }
    fun current(limit: Int, now: Long): Boolean =
        previousLimit == limit && since >= 0 && now - lastSample in 0..2500
    fun sustained(limit: Int, now: Long): Boolean =
        current(limit, now) && lastSample - since >= 2000
}

/** Two quiet beats, then an optional spoken reminder if the same speed limit still applies. */
internal class SpeedWarning(private val context: Context, private val voice: ReplayVoiceGate) {
    private val overspeed = SustainedOverspeed()
    private var player: MediaPlayer? = null
    private var playingLimit: Int? = null
    private var spokenLimit: Int? = null
    private var spokenAt = -1L
    private var reserveSpeech = false

    init { voice.silenceSpeedChime = ::stopChime }

    fun reset() {
        overspeed.reset()
        stopChime()
    }

    private fun stopChime() {
        val playing = player
        player = null
        playingLimit = null
        playing?.release()
    }

    private fun spokenReminder(limit: Int): Boolean {
        val now = SystemClock.elapsedRealtime()
        if (reserveSpeech || !overspeed.current(limit, now) ||
            (limit == spokenLimit && now - spokenAt < 60_000)) return false
        if (!voice.speakSpeedWarning(limit)) return false
        spokenAt = now
        spokenLimit = limit
        return true
    }

    fun update(observation: Pair<Int, CapturedFix>?, maneuverImminent: Boolean = false) {
        reserveSpeech = maneuverImminent
        val (limit, fix) = observation ?: run { reset(); return }
        if (voice.muted) { reset(); return }
        val due = overspeed.due(limit, fix)
        if (playingLimit != null && (limit != playingLimit || !overspeed.current(limit, SystemClock.elapsedRealtime()) || voice.speaking))
            stopChime()
        if (!due || voice.speaking || player != null) return
        val started = runCatching {
            val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
            val sound = requireNotNull(MediaPlayer.create(context, R.raw.driveup_speed_alert, attributes, AudioManager.AUDIO_SESSION_ID_GENERATE))
            player = sound
            playingLimit = limit
            sound.setOnCompletionListener { completed ->
                if (player === completed) { stopChime(); spokenReminder(limit) }
            }
            sound.setOnErrorListener { failed, _, _ ->
                if (player === failed) { stopChime(); spokenReminder(limit) }
                true
            }
            sound.setVolume(.45f, .45f)
            sound.start()
        }.isSuccess
        if (!started) stopChime()
        if (started || spokenReminder(limit)) overspeed.alerted(fix.capturedMs)
    }
}
