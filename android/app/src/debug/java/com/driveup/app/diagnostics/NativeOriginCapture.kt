package com.driveup.app.diagnostics

import android.os.Handler
import android.os.Looper
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONObject
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Explicit origin input only. Shares the guidance location source; never logs/persists fixes. */
class NativeOriginCapture(private val locations: LiveRouteLocationSource,private val now: ()->Long) {
    private val capture=RerouteFixCapture(locations,now)
    private val handler=Handler(Looper.getMainLooper())
    private var request: String?=null
    val idle: Boolean get()=!capture.collecting && !capture.ownsSubscription
    val cleanupPending: Boolean get()=!capture.collecting && capture.ownsSubscription
    fun precise()=try {locations.precise()} catch(_: RuntimeException) {false}
    fun enabled()=try {locations.enabled()} catch(_: RuntimeException) {false}
    private fun approximate()=try {locations.approximate()} catch(_: RuntimeException) {false}
    fun permissionState(): String = when {
        precise() -> "PRECISE"
        approximate() -> "APPROXIMATE"
        else -> "DENIED"
    }
    private val ticker=object: Runnable {
        override fun run() {capture.tick();if(capture.collecting) handler.postDelayed(this,1000)}
    }
    fun diagnostics(): JSONObject = JSONObject().put("received_count",capture.receivedCount)
        .put("accepted_count",capture.acceptedCount).put("last_rejection",capture.lastRejection?.name ?: JSONObject.NULL)
    suspend fun current(requestId: String): JSONObject = captureCurrent(requestId, requiredFixes=1)
    private suspend fun captureCurrent(requestId: String, requiredFixes: Int): JSONObject {
        require(requestId.matches(Regex("[a-zA-Z0-9-]{1,80}")))
        if(cleanupPending) pause()
        check(idle) {"이전 위치 요청을 먼저 중지해 주세요."}
        check(precise()) {"정확한 위치 권한이 필요합니다."}
        check(enabled()) {"GPS 위치 사용을 켜 주세요."}
        return suspendCancellableCoroutine {continuation ->
            request=requestId
            continuation.invokeOnCancellation {handler.post {cancel(requestId)}}
            try {
                capture.start(requiredFixes=requiredFixes) {fix ->
                    handler.removeCallbacks(ticker)
                    val current=request==requestId
                    if(current) request=null
                    val age=if(fix!=null) now()-fix.capturedMs else -1L
                    if(continuation.isActive) {
                        if(current && fix!=null && !cleanupPending && age in 0L..5000L) {
                            continuation.resume(JSONObject().put("request_id",requestId).put("source","LIVE")
                                .put("latitude",fix.latitude).put("longitude",fix.longitude)
                                .put("accuracy_m",fix.accuracyM.toDouble()).put("age_ms",age)
                                .put("captured_at_ms",System.currentTimeMillis()-age).put("mocked",false)
                                .put("heading_deg",fix.bearingDegrees?.takeIf { (fix.speedMps ?: 0f) >= 1f && it.isFinite() && it >= 0f && it < 360f }
                                    ?.toDouble() ?: JSONObject.NULL))
                        } else continuation.resumeWithException(IllegalStateException("현재 위치를 확인하지 못했거나 요청이 중지됐어요. 위치 설정을 확인한 뒤 다시 시도해 주세요."))
                    }
                }
                if(capture.collecting) handler.postDelayed(ticker,1000)
            } catch(error: RuntimeException) {
                if(request==requestId) pause()
                if(continuation.isActive) continuation.resumeWithException(error)
            }
        }
    }
    suspend fun evidence(requestId: String): org.json.JSONArray {
        captureCurrent(requestId, requiredFixes=1)
        val time=now();val epoch=System.currentTimeMillis()
        val fixes=capture.acceptedFixes
        require(fixes.size==1 && fixes.all { time-it.capturedMs in 0L..5000L && it.accuracyM>0 && it.accuracyM<=20 })
        return org.json.JSONArray().also { result -> fixes.forEach { fix -> result.put(JSONObject()
            .put("latitude",fix.latitude).put("longitude",fix.longitude).put("accuracy_m",fix.accuracyM.toDouble())
            .put("observed_at_ms",epoch-(time-fix.capturedMs))) } }
    }
    fun cancel(requestId: String) {if(request==requestId) pause()}
    fun pause() {request=null;handler.removeCallbacks(ticker);capture.stop()}
}
