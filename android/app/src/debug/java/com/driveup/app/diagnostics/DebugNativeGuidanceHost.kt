package com.driveup.app.diagnostics

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.driveup.app.NativeGuidanceHost
import com.driveup.app.NativeRouteState
import com.driveup.app.GuidanceMapPosition
import com.driveup.app.logNavigationReconnect
import java.net.SocketTimeoutException
import org.json.JSONObject
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.*
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Reflection entry point for the appassets screen. Construction never initializes TTS/GPS. */
class DebugNativeGuidanceHost private constructor(private val controller: EmbeddedGuidanceController,private val origin: NativeOriginCapture?=null,private val context: Context?=null, private val speedWarning: SpeedWarning?=null) : NativeGuidanceHost {
    private data class Parts(val controller: EmbeddedGuidanceController,val origin: NativeOriginCapture,val context: Context, val speedWarning: SpeedWarning)
    private constructor(parts: Parts): this(parts.controller,parts.origin,parts.context,parts.speedWarning)
    constructor(context: Context): this(createParts(context))
    companion object {
        private fun createParts(context: Context): Parts {
            val voice=AndroidReplayVoice(context.applicationContext)
            val locations=AndroidLiveRouteLocationSource(context.applicationContext)
            val controller=EmbeddedGuidanceController(locations,voice.gate,voice::initialize,voice::close,
                voice::mute,{JSONObject().put("ready",voice.gate.ready).put("muted",voice.gate.muted).put("status",voice.gate.status).put("cleanup_pending",voice.gate.cleanupPending)}) {SystemClock.elapsedRealtime()}
            controller.announceArrival = voice::announceArrival
            return Parts(controller,NativeOriginCapture(locations) {SystemClock.elapsedRealtime()},context.applicationContext,
                SpeedWarning(context.applicationContext, voice.gate))
        }
        /** Only the isolated offline probe can replace effects; ordinary debug cannot. */
        fun forOfflineProbe(controller: EmbeddedGuidanceController): DebugNativeGuidanceHost {
            check(com.driveup.app.BuildConfig.OFFLINE_GUIDANCE_PROBE)
            return DebugNativeGuidanceHost(controller)
        }
    }
    private val handler=Handler(Looper.getMainLooper())
    private var serviceOwner: String?=null
    private var backgroundRequest: (suspend (JSONObject)->JSONObject)?=null
    private val backgroundScope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
    private var rerouteJob: Job?=null
    private var backgroundGeneration=0L
    private var rerouteAttempts=0
    private var uiVisible=true
    private var mapReady=true
    private fun cancelBackgroundWork() {++backgroundGeneration;rerouteJob?.cancel();rerouteJob=null;rerouteAttempts=0}
    override fun configureBackgroundReroute(request: suspend (JSONObject)->JSONObject) {backgroundRequest=request}
    override fun backgroundOwns(owner: String)=serviceOwner==owner
    override fun uiVisibility(visible: Boolean) {uiVisible=visible;if(visible) mapReady=false;updatePresentation()}
    override fun presentationReady(ready: Boolean) {mapReady=ready;updatePresentation()}
    private fun updatePresentation() {controller.presentation(!uiVisible || mapReady)}
    private fun backgroundFields(result: JSONObject): JSONObject = result
        .put("background_supported",context!=null && !com.driveup.app.BuildConfig.REPLAY_MODE && !com.driveup.app.BuildConfig.OFFLINE_GUIDANCE_PROBE)
        .put("background_active",serviceOwner!=null && controller.active)
        .put("background_rerouting",serviceOwner!=null && controller.rerouteRequired && backgroundRequest!=null && rerouteAttempts<=3)
        .also {if(it.optBoolean("background_rerouting")) it.put("detail","경로를 다시 확인하고 있어요. 기존 안내를 보류하며, 실패하면 간격을 두고 최대 3회 시도해요.")}
    override suspend fun startBackground(owner: String,payload: JSONObject): JSONObject {
        controller.requireIdentity(owner,payload)
        require(payload.getString("source")=="LIVE")
        check(backgroundFields(JSONObject()).getBoolean("background_supported"))
        return withTimeout(5000) {BackgroundGuidanceService.start(requireNotNull(context),this@DebugNativeGuidanceHost,owner,payload)}
    }
    internal fun serviceStarted(owner: String,payload: JSONObject): JSONObject {
        require(payload.getString("source")=="LIVE")
        val result=command(owner,"start",payload)
        check(controller.active && result.getString("source")=="LIVE")
        serviceOwner=owner;controller.renewServiceLease(owner)
        return backgroundFields(result)
    }
    internal fun servicePulse(owner: String): Boolean {
        if(serviceOwner!=owner || !controller.owns(owner)) return false
        // Tick before renewing: a stalled service cannot resurrect an expired lease.
        controller.tick()
        if(!controller.active) {
            if (arrivalSave?.isActive == true) return true
            if(!controller.rerouteRequired || controller.cleanupPending || backgroundRequest==null) return false
            if(rerouteJob==null && rerouteAttempts>=3) return false
            controller.renewServiceLease(owner)
            if(rerouteJob==null && controller.observe().optLong("reroute_retry_after_ms",10000)==0L) rerouteInBackground(owner)
            return true
        }
        controller.renewServiceLease(owner)
        return true
    }
    internal fun serviceEnded(stopGuidance: Boolean): Boolean {
        cancelBackgroundWork()
        serviceOwner=null;controller.releaseServiceLease()
        if(stopGuidance) {origin?.pause();handler.removeCallbacks(ticker);controller.pause();positionListener(null)}
        return controller.cleanupPending || origin?.cleanupPending==true
    }
    override fun pauseForUi() {if(serviceOwner==null) pause()}
    private var positionListener: (GuidanceMapPosition?)->Unit = {}
    private var memberMatch: (suspend (Long,JSONObject)->Unit)?=null
    private var matchJob: Job?=null
    private var arrivalSave: Job?=null
    override fun configureMemberSamples(observe: (Long, JSONObject) -> Unit) {
        controller.onMemberSample = observe
    }
    override fun configureMemberArrival(save: suspend (Long,org.json.JSONArray)->Unit) {
        controller.onMemberArrival = { version, fixes ->
            arrivalSave = backgroundScope.launch {
                // The foreground finish flow reconciles an interrupted write against the same member session.
                try { withTimeout(12000) { save(version, fixes) } }
                catch (error: CancellationException) { throw error }
                catch (_: Exception) { }
            }
        }
    }
    private var matchGeneration=0L
    private var retryMatchAt=0L
    private fun cancelMemberMatch() {++matchGeneration;matchJob?.cancel();matchJob=null;retryMatchAt=0L}
    override fun configureMemberMatch(matched: suspend (Long,JSONObject)->Unit) { memberMatch=matched;controller.requireMemberMatch() }
    private fun checkMemberMatch() {
        val transport=memberMatch ?: return
        if(matchJob!=null || SystemClock.elapsedRealtime() < retryMatchAt) return
        val fix=controller.memberMatchFix() ?: return
        val identity=controller.observe();val owner=identity.getString("owner");val version=identity.getLong("route_version");val generation=matchGeneration
        val job=backgroundScope.launch(start=CoroutineStart.LAZY) {
            val started = SystemClock.elapsedRealtime()
            try {
                if (withTimeoutOrNull(8000) { transport(version,fix); true } != true)
                    throw SocketTimeoutException()
                ensureActive();controller.requireIdentity(owner,identity);controller.approveMemberMatch(version)
            }
            catch(e: CancellationException) { throw e }
            catch (error: Exception) {
                if (generation == matchGeneration) {
                    val now = SystemClock.elapsedRealtime()
                    val failure = logNavigationReconnect("matched", error, now - started)
                    retryMatchAt = now + controller.failMemberMatch(failure.retryable)
                }
            }
            finally {if(generation==matchGeneration) matchJob=null}
        }
        // Main.immediate can complete inline when this version is already NAVIGATING.
        matchJob=job
        job.start()
    }
    override suspend fun finishEvidence(owner: String): org.json.JSONArray {
        check(controller.owns(owner))
        val arrived = controller.recentArrivalEvidence()
        pause()
        check(!controller.cleanupPending)
        return arrived ?: requireNotNull(origin).evidence(java.util.UUID.randomUUID().toString())
    }
    private val ticker=object : Runnable {
        override fun run() {
            controller.tick()
            checkMemberMatch()
            speedWarning?.update(controller.speedObservation(), controller.reserveManeuverSpeech())
            positionListener(controller.displayPosition())
            if (controller.needsTick) handler.postDelayed(this, 500)
        }
    }
    override fun load(owner: String,bundle: JSONObject): JSONObject {
        arrivalSave?.cancel();arrivalSave=null;controller.onMemberArrival=null;controller.onMemberSample=null
        speedWarning?.reset()
        cancelMemberMatch();cancelBackgroundWork();backgroundRequest=null
        BackgroundGuidanceService.stop(this)
        origin?.pause();check(origin?.idle!=false) {"위치 수신 정리를 먼저 완료해 주세요."}
        handler.removeCallbacks(ticker);positionListener(null);return backgroundFields(controller.load(owner,bundle))
    }
    override fun command(owner: String,action: String,payload: JSONObject): JSONObject {
        controller.requireIdentity(owner,payload)
        if(action=="sync") {controller.command(owner,"status",payload);return backgroundFields(controller.selection())}
        if(action=="present") return backgroundFields(controller.observe())
        if(action=="start" && serviceOwner!=null) require(payload.getString("source")=="LIVE")
        if(action=="visibility") {pauseForUi();return backgroundFields(controller.command(owner,"status",payload))}
        if(action in setOf("stop","cleanup","close")) {cancelMemberMatch();BackgroundGuidanceService.stop(this)}
        if(action=="start") check(origin?.idle!=false) {"출발지 위치 수신을 먼저 중지해 주세요."}
        if(action in setOf("stop","cleanup","close")) { speedWarning?.reset();origin?.pause() }
        // Keep the owner until BOTH origin and guidance resources have been released.
        // Otherwise a repeated close could mistake a disposed controller for clean origin capture.
        if(action=="close" && origin?.cleanupPending==true) {
            controller.pause();handler.removeCallbacks(ticker);positionListener(null)
            return JSONObject().put("closed",false).put("cleanup_pending",true)
        }
        val result=controller.command(owner,action,payload)
        if(origin?.cleanupPending==true) {
            result.put("cleanup_pending",true)
            if(result.has("closed")) result.put("closed",false)
        }
        positionListener(controller.displayPosition())
        if(action=="start") { handler.removeCallbacks(ticker);if(controller.needsTick) handler.postDelayed(ticker,1000) }
        else if(!controller.needsTick) handler.removeCallbacks(ticker)
        return backgroundFields(result)
    }
    override fun pause() { speedWarning?.reset();cancelMemberMatch();cancelBackgroundWork();BackgroundGuidanceService.stop(this);serviceOwner=null;controller.releaseServiceLease();origin?.pause();handler.removeCallbacks(ticker);controller.pause();positionListener(null) }
    override fun originStatus(): JSONObject {
        val permission=origin?.permissionState() ?: "DENIED"
        return JSONObject().put("supported",origin!=null && !com.driveup.app.BuildConfig.REPLAY_MODE && !com.driveup.app.BuildConfig.OFFLINE_GUIDANCE_PROBE)
            .put("precise_permission",permission=="PRECISE").put("cleanup_pending",controller.cleanupPending || origin?.cleanupPending==true)
            .put("gps_enabled",origin?.enabled()==true).put("permission_state",permission)
            .put("capture",origin?.diagnostics() ?: JSONObject.NULL)
    }
    override suspend fun captureOrigin(requestId: String): JSONObject {
        if(!controller.needsTick && controller.cleanupPending) controller.pause()
        check(originStatus().getBoolean("supported") && controller.canCaptureOrigin)
        // A new origin invalidates any old paused selection before a late old-view close can arrive.
        handler.removeCallbacks(ticker);positionListener(null)
        controller.dispose()
        check(controller.canCaptureOrigin)
        return requireNotNull(origin).current(requestId)
    }
    override fun cancelOrigin(requestId: String) {origin?.cancel(requestId)}
    override fun beginReroute(owner: String,requestId: String): JSONObject {
        check(serviceOwner==null)
        check(origin?.idle!=false)
        return controller.beginReroute(owner,requestId)
    }
    override suspend fun refreshReroute(owner: String,requestId: String,payload: JSONObject): JSONObject = suspendCancellableCoroutine {continuation ->
        check(origin?.idle!=false)
        continuation.invokeOnCancellation {handler.post {controller.cancelRefresh(owner,requestId)}}
        try {
            controller.refreshReroute(owner,requestId,payload) {body ->
                if(!controller.needsTick) handler.removeCallbacks(ticker)
                if(continuation.isActive) {
                    if(body!=null) continuation.resume(body)
                    else continuation.resumeWithException(IllegalStateException("새 위치 확인이 중지되거나 실패했어요."))
                }
            }
            if(controller.needsTick) {handler.removeCallbacks(ticker);handler.postDelayed(ticker,1000)}
        } catch(error: RuntimeException) {if(continuation.isActive) continuation.resumeWithException(error)}
    }
    override fun completeReroute(owner: String,requestId: String,response: JSONObject): JSONObject {
        check(serviceOwner==null)
        val result=controller.completeReroute(owner,requestId,response)
        cancelMemberMatch()
        handler.removeCallbacks(ticker);positionListener(controller.displayPosition())
        return result
    }
    override fun failReroute(owner: String, requestId: String) {
        controller.failReroute(owner, requestId)
    }
    override fun setPositionListener(listener: (GuidanceMapPosition?)->Unit) { positionListener=listener }
    override fun matchesPosition(position: GuidanceMapPosition)=controller.matchesPosition(position)
    override fun ownsMapOwner(owner: String) = controller.owns(owner)
    override fun matchesMap(owner: String,state: NativeRouteState)=controller.matchesMap(owner,state) &&
        (serviceOwner==null || state.guidanceVersion==controller.observe().getLong("route_version"))
    override fun dispose() {
        controller.onMemberSample = null
        arrivalSave?.cancel();arrivalSave=null;controller.onMemberArrival=null
        cancelMemberMatch();memberMatch=null;cancelBackgroundWork();backgroundRequest=null;BackgroundGuidanceService.stop(this);serviceOwner=null;controller.releaseServiceLease();origin?.pause();handler.removeCallbacks(ticker);controller.dispose();positionListener(null)
    }

    /** Bounded retries use fresh native fixes; neither raw fixes nor provider responses reach JS. */
    private fun rerouteInBackground(owner: String) {
        val transport=backgroundRequest ?: return
        val generation=backgroundGeneration
        val identity=controller.observe()
        val requestId=java.util.UUID.randomUUID().toString()
        rerouteAttempts++
        val job=backgroundScope.launch(start=CoroutineStart.LAZY) {
            val startedAt = SystemClock.elapsedRealtime()
            try {
                val completed = withTimeoutOrNull(80000) {
                    val body=refreshReroute(owner,requestId,identity)
                    val response=withTimeoutOrNull(65000) { transport(body) } ?: throw SocketTimeoutException()
                    ensureActive()
                    check(generation==backgroundGeneration && serviceOwner==owner)
                    controller.completeReroute(owner,requestId,response)
                    cancelMemberMatch()
                    // Geometry changes invalidate the foreground presentation before any new speech.
                    mapReady=false;updatePresentation();positionListener(controller.displayPosition())
                    val started=command(owner,"start",JSONObject().put("source","LIVE"))
                    check(controller.active && started.getString("source")=="LIVE")
                    controller.renewServiceLease(owner);rerouteAttempts=0
                    true
                }
                if (completed != true) throw SocketTimeoutException()
            } catch(error: CancellationException) {
                throw error
            } catch(error: Exception) {
                if(generation==backgroundGeneration && serviceOwner==owner) {
                    controller.failReroute(owner, requestId)
                    val failure = logNavigationReconnect("reroute", error, SystemClock.elapsedRealtime() - startedAt)
                    if (failure.retryable) rerouteAttempts--
                }
            } finally {if(generation==backgroundGeneration) rerouteJob=null}
        }
        rerouteJob=job;job.start()
    }
}
