package com.driveup.app

import com.kakao.vectormap.MapAuthException
import com.kakao.vectormap.MapTimeoutException
import com.kakao.vectormap.MapView
import com.kakao.vectormap.RenderViewException
import java.lang.ref.WeakReference
import org.json.JSONObject

/** Debug readback contains fixed categories and display flags, never provider messages or location. */
class NativeMapDiagnostics {
    private var view=WeakReference<MapView>(null)
    private var phase="ABSENT"
    private var errorKind: String?=null
    private var errorCode: Int?=null
    fun attach(next: MapView) {view=WeakReference(next);phase="STARTING";errorKind=null;errorCode=null}
    fun ready(current: MapView) {if(view.get()===current) {phase="READY";errorKind=null;errorCode=null}}
    fun failure(current: MapView,error: Throwable) {
        if(view.get()!==current) return
        phase="FAILED"
        val safe=classify(error);errorKind=safe.first;errorCode=safe.second
    }
    fun destroyed(current: MapView) {if(view.get()===current && phase!="FAILED") phase="DESTROYED"}
    fun missingKey() {view.clear();phase="FAILED";errorKind="KEY_MISSING";errorCode=null}
    fun snapshot(): JSONObject {
        val result=JSONObject().put("phase",phase).put("failed",phase=="FAILED")
            .put("error_kind",errorKind ?: JSONObject.NULL).put("error_code",errorCode ?: JSONObject.NULL)
        val current=view.get() ?: return result.put("attached",false)
        return result.put("view",JSONObject().put("width",current.width).put("height",current.height)
            .put("shown",current.isShown).put("attached",current.isAttachedToWindow).put("visibility",current.visibility)
            .put("window_visibility",current.windowVisibility).put("alpha",current.alpha.toDouble()))
            .put("engine",runCatching {JSONObject().put("started",current.isStarted).put("stopped",current.isStopped)
                .put("resumed",current.isResumed).put("paused",current.isPaused).put("vulkan",current.isVulkan)}.getOrNull() ?: JSONObject.NULL)
            .put("surface",runCatching {current.surfaceView?.let {surface -> JSONObject()
                .put("width",surface.width).put("height",surface.height).put("shown",surface.isShown)
                .put("attached",surface.isAttachedToWindow).put("valid",surface.holder.surface.isValid)}}.getOrNull() ?: JSONObject.NULL)
    }
    companion object {
        internal fun classify(error: Throwable): Pair<String,Int?> = when(error) {
            is MapAuthException -> "AUTH" to error.errorCode
            is MapTimeoutException -> "TIMEOUT" to null
            is RenderViewException -> "RENDER_VIEW" to null
            is LinkageError -> "NATIVE_LIBRARY" to null
            else -> "SDK_ERROR" to null
        }
    }
}
