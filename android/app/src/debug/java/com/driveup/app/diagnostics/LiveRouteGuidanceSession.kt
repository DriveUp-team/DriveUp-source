package com.driveup.app.diagnostics

/** Serialized main-thread port. subscribe may partially register before throwing. */
interface LiveRouteLocationSource {
    fun precise(): Boolean
    fun approximate(): Boolean = precise()
    fun enabled(): Boolean = true
    fun subscribe(onFix: (CapturedFix) -> Unit, onUnavailable: () -> Unit)
    fun unsubscribe()
}

/** Foreground diagnostic only; no navigation server session, network or reward writes. */
class LiveRouteGuidanceSession(private val locations: LiveRouteLocationSource, voice: ReplayVoice?, private val now: () -> Long) {
    val guidance = SavedRouteAutoGuidance(voice, ProbeSource.LIVE)
    var status = "현재 위치를 기다리고 있어요."; private set
    var ownsSubscription = false; private set
    var latestMapFix: CapturedFix? = null; private set
    var latestSpeedFix: CapturedFix? = null; private set
    var onFix: (CapturedFix) -> Unit = {}
    var speechEnabled = false; private set
    private var generation = 0L
    fun precise(): Boolean = try { locations.precise() } catch (_: RuntimeException) { false }
    fun enabled(): Boolean = try { locations.enabled() } catch (_: RuntimeException) { false }
    fun start(bundle: SavedReplaySelection, withSpeech: Boolean = false, changedRoute: Boolean = false) {
        stop()
        if (ownsSubscription) return // A failed removal must not create a second registration.
        if (!precise()) { status="길안내를 받으려면 정확한 위치를 허용해 주세요."; return }
        if (!enabled()) { status="휴대폰의 위치 기능을 켜 주세요."; return }
        try {
            val token = guidance.start(bundle,withSpeech,changedRoute)
            speechEnabled=withSpeech
            val request=++generation
            val subscribedAt=now()
            var latestSampleAt = -1L
            ownsSubscription=true
            locations.subscribe({ fix ->
                if (request==generation && guidance.token==token) {
                    if (!precise()) terminate("위치 권한 철회 · 수신 중지")
                    else if(fix.capturedMs>=subscribedAt) {
                        val time = now()
                        if (fix.capturedMs > latestSampleAt && fix.capturedMs <= time) {
                            latestSampleAt = fix.capturedMs
                            // A weak new fix invalidates the speed immediately, even when the map still shows a last-known point.
                            latestSpeedFix = fix.takeIf {
                                !it.mocked && it.latitude in -90.0..90.0 && it.longitude in -180.0..180.0 &&
                                    it.accuracyM > 0 && ProbeGate.fresh(time - it.capturedMs, it.accuracyM)
                            }
                        }
                        if (fix.capturedMs > (latestMapFix?.capturedMs ?: -1L) &&
                            !fix.mocked && ProbeGate.fresh(time - fix.capturedMs, fix.accuracyM) &&
                            fix.latitude in -90.0..90.0 && fix.longitude in -180.0..180.0
                        ) latestMapFix = fix
                        guidance.receive(token,fix,time,true)
                        speechEnabled=guidance.speechAllowed
                        onFix(fix)
                    }
                }
            }, {
                if (request==generation) terminate("GPS 비활성 · 수신 중지")
            })
            if (request==generation) status=if(withSpeech) "길안내 중" else "현재 위치를 확인하고 있어요."
        } catch (_: RuntimeException) { terminate("경로 또는 위치 공급자 준비 실패 · 안내 중지") }
    }
    fun tick() {
        if (ownsSubscription && !precise()) terminate("위치 권한 철회 · 수신 중지")
        else if (ownsSubscription && !enabled()) terminate("GPS 비활성 · 수신 중지")
        else guidance.tick(now())
        speechEnabled=guidance.speechAllowed
    }
    fun enableSpeechAfterMatch(): Boolean {
        val token=guidance.token ?: return false
        val fix=guidance.probe.matchedFix ?: return false
        val time=now()
        if(!ownsSubscription || !precise() || !enabled() || time<fix.capturedMs ||
            !ProbeGate.fresh(time-fix.capturedMs,fix.accuracyM) || fix.mocked) return false
        if(!guidance.enableSpeechAfterMatch(token)) return false
        speechEnabled=true
        status="길안내 중"
        return true
    }
    private fun terminate(reason: String) {
        stop()
        if (!ownsSubscription) status=reason
    }
    fun stop() {
        ++generation;speechEnabled=false
        latestMapFix = null
        latestSpeedFix = null
        var failure: RuntimeException?=null
        try { guidance.stop() } catch (error: RuntimeException) { failure=error }
        if (ownsSubscription) {
            try { locations.unsubscribe(); ownsSubscription=false }
            catch (_: RuntimeException) { status="위치 수신을 종료하지 못했어요."; return }
        }
        status="위치 수신이 종료됐어요."
        failure?.let { throw it }
    }
}
