package com.driveup.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.Lifecycle
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONObject
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class OriginLocationException(message: String) : Exception(message)

/** User-requested, foreground, one-shot origin. No coordinate persistence or logging. */
@Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
class NativeOriginLocation(private val activity: ComponentActivity) {
    private val handler = Handler(Looper.getMainLooper())
    private val manager by lazy { activity.getSystemService(Context.LOCATION_SERVICE) as LocationManager }
    private var pending: CancellableContinuation<JSONObject>? = null
    private var requestId: String? = null
    private var listener: LocationListener? = null
    private var permissionPending = false
    private val timeout = Runnable { fail("위치 확인 시간이 초과됐어요. 위치 설정을 확인하거나 출발지를 직접 검색해 주세요.") }
    private val permission = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        permissionPending = false
        if (pending != null) {
            if (!activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) cancel()
            else if (precise()) receive()
            else fail("정확한 위치 권한이 필요해요. 앱의 위치 권한을 확인하거나 출발지를 직접 검색해 주세요.")
        }
    }
    private fun precise() = activity.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    suspend fun current(id: String): JSONObject = suspendCancellableCoroutine { continuation ->
        if (pending != null || permissionPending) {
            continuation.resumeWithException(OriginLocationException("진행 중인 위치 요청이 끝난 뒤 다시 시도해 주세요."))
        } else if (!activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
            continuation.resumeWithException(OriginLocationException("앱 화면을 연 상태에서 위치를 확인해 주세요."))
        } else {
            pending = continuation; requestId = id
            continuation.invokeOnCancellation { handler.post { cancel(id) } }
            if (precise()) receive() else {
                permissionPending = true
                try { permission.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)) }
                catch (_: Exception) { permissionPending = false; fail("위치 권한 요청을 열지 못했어요. 다시 시도해 주세요.") }
            }
        }
    }
    private fun receive() {
        val id = requestId ?: return
        try {
            val provider = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
                .firstOrNull { manager.isProviderEnabled(it) }
            if (provider == null) { fail("기기 위치 기능이 꺼져 있어요. 위치 설정을 켜거나 출발지를 직접 검색해 주세요."); return }
            val callback = object : LocationListener {
                override fun onLocationChanged(location: Location) {
                    if (requestId != id) return
                    val age = SystemClock.elapsedRealtime() - location.elapsedRealtimeNanos / 1_000_000
                    val mocked = if (android.os.Build.VERSION.SDK_INT >= 31) location.isMock else location.isFromMockProvider
                    val accuracy = if (location.hasAccuracy()) location.accuracy else Float.NaN
                    if (!precise() || !OriginLocationPolicy.valid(location.latitude, location.longitude, accuracy, age, mocked)) {
                        fail("정확하고 새로운 실제 위치를 확인하지 못했어요. 다시 시도하거나 출발지를 직접 검색해 주세요."); return
                    }
                    val response = JSONObject().put("latitude", location.latitude).put("longitude", location.longitude)
                        .put("accuracy_m", accuracy.toDouble()).put("age_ms", age).put("source", "LIVE")
                    val continuation = pending
                    clear()
                    if (continuation?.isActive == true) continuation.resume(response)
                }
                override fun onProviderDisabled(provider: String) { if (requestId == id) fail("위치 기능이 꺼져 요청을 중지했어요.") }
                override fun onProviderEnabled(provider: String) = Unit
                @Deprecated("Android callback") override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
            }
            listener = callback
            handler.postDelayed(timeout, 20_000)
            manager.requestLocationUpdates(provider, 0L, 0f, callback, Looper.getMainLooper())
        } catch (_: SecurityException) { fail("위치 권한이 변경돼 요청을 중지했어요.") }
        catch (_: Exception) { fail("기기 위치를 확인하지 못했어요. 출발지를 직접 검색해 주세요.") }
    }
    private fun clear() {
        handler.removeCallbacks(timeout)
        listener?.let { try { manager.removeUpdates(it) } catch (_: Exception) { } }
        listener = null; requestId = null; pending = null
    }
    private fun fail(message: String) {
        val continuation = pending
        clear()
        if (continuation?.isActive == true) continuation.resumeWithException(OriginLocationException(message))
    }
    fun cancel(id: String? = null) {
        if (id != null && id != requestId) return
        fail("위치 요청을 취소했어요.")
    }
}
