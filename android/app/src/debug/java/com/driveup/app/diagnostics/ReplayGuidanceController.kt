package com.driveup.app.diagnostics

/** Offline state prototype. No Android LocationManager, TTS, network or rewards. */
data class ReplayRoute(val sessionId: String, val routeId: String, val version: Long, val guideIds: List<String>) {
    init {
        require(sessionId.isNotBlank() && routeId.isNotBlank() && version > 0)
        require(guideIds.all { it.isNotBlank() } && guideIds.distinct().size == guideIds.size)
    }
}
data class ReplayToken(val epoch: Long, val sessionId: String, val routeId: String, val version: Long)
data class ReplayReroute(val base: ReplayToken, val request: Long)
enum class ReplayGuidanceState { IDLE, READY, NAVIGATING, LOCATION_UNCERTAIN, REROUTING, STOPPED }

/** A test sink only: adapters must separately implement real resource cleanup. */
interface ReplayGuidanceSink {
    fun subscribe(token: ReplayToken)
    fun unsubscribe()
    fun cancelVoice()
    fun advanceGuide(token: ReplayToken) {}
    fun speak(token: ReplayToken, guideId: String, stage: String)
}

/** All calls are serialized by the caller (the Android main thread on integration).
 * The caller selects a source-anchored guide. This state gate does not perform GPS matching.
 * The default input contract remains REPLAY; the LIVE diagnostic fixes it at construction.
 */
class ReplayGuidanceController(private val sink: ReplayGuidanceSink, private val expectedSimulated: Boolean = true) {
    var state = ReplayGuidanceState.IDLE; private set
    var route: ReplayRoute? = null; private set
    var token: ReplayToken? = null; private set
    private var epoch = 0L
    private var sequence = 0L
    private var pending: ReplayReroute? = null
    private var allowed = false
    private var subscribed = false
    private var lastLocation: Long? = null
    private var currentGuide: String? = null
    private var guideProgress = -1
    private val spoken = mutableSetOf<Pair<String, String>>()
    private val closedSessions = mutableSetOf<String>()

    fun start(value: ReplayRoute, permissionAllowed: Boolean): ReplayToken {
        require(value.sessionId !in closedSessions) { "Closed replay session requires a new session ID" }
        require(state == ReplayGuidanceState.IDLE || state == ReplayGuidanceState.STOPPED) { "Stop the active session first" }
        route = value.copy(guideIds = value.guideIds.toList())
        token = ReplayToken(++epoch, value.sessionId, value.routeId, value.version)
        allowed = permissionAllowed
        resetProgress()
        state = if (allowed) ReplayGuidanceState.READY else ReplayGuidanceState.LOCATION_UNCERTAIN
        subscribe()
        return token!!
    }

    private fun matches(value: ReplayToken) = value == token && state != ReplayGuidanceState.STOPPED
    private fun subscribe() {
        if (allowed && !subscribed) { subscribed = true; sink.subscribe(token!!) }
    }
    private fun unsubscribe() {
        if (subscribed) { subscribed = false; sink.unsubscribe() }
    }
    private fun resetProgress() {
        lastLocation = null; currentGuide = null; guideProgress = -1; spoken.clear()
    }

    fun permission(value: Boolean) {
        if (state == ReplayGuidanceState.IDLE || state == ReplayGuidanceState.STOPPED) return
        if (allowed == value) return
        allowed = value
        // Rotate token on every permission transition; old queued callbacks cannot revive guidance.
        val r = route!!
        token = ReplayToken(++epoch, r.sessionId, r.routeId, r.version)
        pending = null; lastLocation = null; currentGuide = null
        unsubscribe(); sink.cancelVoice()
        state = if (value) ReplayGuidanceState.READY else ReplayGuidanceState.LOCATION_UNCERTAIN
        subscribe()
    }

    fun location(value: ReplayToken, capturedMs: Long, nowMs: Long, accuracyM: Float, simulated: Boolean): Boolean {
        if (!matches(value) || !allowed || state == ReplayGuidanceState.REROUTING) return false
        if (lastLocation != null && capturedMs <= lastLocation!!) return false
        if (simulated != expectedSimulated || capturedMs < 0 || nowMs < capturedMs || !ProbeGate.fresh(nowMs - capturedMs, accuracyM)) {
            state = ReplayGuidanceState.LOCATION_UNCERTAIN
            currentGuide = null; sink.cancelVoice()
            return false
        }
        lastLocation = capturedMs
        state = ReplayGuidanceState.NAVIGATING
        return true
    }

    /** Must be called as monotonic time advances even if location input stops. */
    fun tick(nowMs: Long) {
        val last = lastLocation ?: return
        if (state == ReplayGuidanceState.NAVIGATING && (nowMs < last || nowMs - last > 5000)) {
            state = ReplayGuidanceState.LOCATION_UNCERTAIN; currentGuide = null; sink.cancelVoice()
        }
    }

    fun selectGuide(value: ReplayToken, guideId: String): Boolean {
        if (!matches(value) || state != ReplayGuidanceState.NAVIGATING) return false
        val index = route!!.guideIds.indexOf(guideId)
        if (index < 0 || index < guideProgress) return false
        if (index > guideProgress) sink.advanceGuide(value)
        guideProgress = index; currentGuide = guideId
        return true
    }

    fun voice(value: ReplayToken, guideId: String, stage: String, nowMs: Long): Boolean {
        if (!matches(value)) return false
        tick(nowMs)
        if (!matches(value) || !allowed || state != ReplayGuidanceState.NAVIGATING || currentGuide != guideId) return false
        if (stage == "ROUTE_CHANGED") {
            if (!spoken.add(guideId to stage)) return false
            sink.speak(value, guideId, stage)
            return true
        }
        if (stage !in setOf("PREPARE", "LANE_PREPARE", "SOURCE_LANE_PREVIEW", "NEAR")) return false
        if (stage != "NEAR" && (guideId to "NEAR") in spoken) return false
        if (!spoken.add(guideId to stage)) return false
        if (stage != "PREPARE") spoken.add(guideId to "PREPARE")
        if (stage == "LANE_PREPARE" || stage == "NEAR") spoken.add(guideId to "SOURCE_LANE_PREVIEW")
        if (stage == "NEAR") spoken.add(guideId to "LANE_PREPARE")
        sink.speak(value, guideId, stage)
        return true
    }

    fun beginReroute(): ReplayReroute? {
        if (!allowed || state !in setOf(ReplayGuidanceState.NAVIGATING, ReplayGuidanceState.REROUTING)) return null
        val request = ReplayReroute(token!!, ++sequence)
        pending = request; state = ReplayGuidanceState.REROUTING
        unsubscribe(); sink.cancelVoice(); currentGuide = null
        return request
    }

    fun applyReroute(request: ReplayReroute, value: ReplayRoute): Boolean {
        if (state != ReplayGuidanceState.REROUTING || pending != request || request.base != token || !allowed) return false
        if (value.sessionId != route!!.sessionId || value.version <= route!!.version) return false
        route = value.copy(guideIds = value.guideIds.toList())
        token = ReplayToken(++epoch, value.sessionId, value.routeId, value.version)
        pending = null; resetProgress(); sink.cancelVoice()
        state = ReplayGuidanceState.READY; subscribe()
        return true
    }

    fun rerouteFailed(request: ReplayReroute): Boolean {
        if (state != ReplayGuidanceState.REROUTING || pending != request || request.base != token) return false
        val r = route!!
        token = ReplayToken(++epoch, r.sessionId, r.routeId, r.version)
        pending = null; lastLocation = null; currentGuide = null
        state = ReplayGuidanceState.READY; subscribe()
        return true
    }

    fun stop() {
        if (state == ReplayGuidanceState.IDLE || state == ReplayGuidanceState.STOPPED) return
        closedSessions.add(route!!.sessionId)
        state = ReplayGuidanceState.STOPPED; ++epoch; token = null; pending = null
        allowed = false; resetProgress(); unsubscribe(); sink.cancelVoice()
    }
}
