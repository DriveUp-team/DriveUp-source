package com.driveup.app.diagnostics

/** Diagnostic callback lifetime only; not a navigation or arrival controller. */
class ProbeGate {
    var generation = 0L; private set
    var active = false; private set
    private var spoken = false
    fun start(): Long {
        generation++; active = true; spoken = false
        return generation
    }
    fun stop() { generation++; active = false; spoken = false }
    fun accepts(token: Long) = active && token == generation
    fun claimSpeech(token: Long): Boolean {
        if (!accepts(token) || spoken) return false
        spoken = true
        return true
    }
    fun speechFailed(token: Long) { if (accepts(token)) spoken = false }
    companion object {
        fun fresh(ageMillis: Long, accuracyMeters: Float): Boolean =
            ageMillis in 0..5000 && accuracyMeters.isFinite() && accuracyMeters in 0f..30f
    }
}
