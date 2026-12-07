package com.driveup.app.diagnostics

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.location.LocationRequest
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.os.SystemClock

/** Live framework subscription; no persisted fixes or last-known-location fallback. */
@Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
class AndroidLiveRouteLocationSource(private val context: Context) : LiveRouteLocationSource {
    private val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    private var listener: LocationListener? = null
    private var accepting = false
    override fun precise() = context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    override fun approximate() = context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    private fun provider(): String? = LiveLocationProviderPolicy.select(
        Build.VERSION.SDK_INT,
        fusedEnabled = Build.VERSION.SDK_INT >= 31 && manager.hasProvider(LocationManager.FUSED_PROVIDER) &&
            manager.isProviderEnabled(LocationManager.FUSED_PROVIDER),
        gpsEnabled = manager.isProviderEnabled(LocationManager.GPS_PROVIDER),
    )
    override fun enabled() = provider() != null
    override fun subscribe(onFix: (CapturedFix) -> Unit, onUnavailable: () -> Unit) {
        check(listener == null)
        if (context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED)
            throw SecurityException("Precise location permission required")
        val selected = checkNotNull(provider()) { "Live location provider unavailable" }
        val callback = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                if (!accepting || listener !== this) return
                val mock = if (Build.VERSION.SDK_INT >= 31) location.isMock else location.isFromMockProvider
                onFix(CapturedFix(location.latitude, location.longitude, location.elapsedRealtimeNanos / 1_000_000,
                    if (location.hasAccuracy()) location.accuracy else Float.NaN,
                    if (location.hasSpeed()) location.speed else null,
                    if (location.hasBearing()) location.bearing else null, mock,
                    if (Build.VERSION.SDK_INT >= 26 && location.hasSpeedAccuracy()) location.speedAccuracyMetersPerSecond else null))
            }
            override fun onProviderDisabled(provider: String) {
                if (accepting && listener === this && provider == selected) onUnavailable()
            }
            override fun onProviderEnabled(provider: String) = Unit
            @Deprecated("Android callback") override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
        }
        listener = callback
        accepting = true
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                val request = LocationRequest.Builder(1000L)
                    .setQuality(LocationRequest.QUALITY_HIGH_ACCURACY)
                    .setMinUpdateIntervalMillis(1000L)
                    .setMinUpdateDistanceMeters(0f)
                    .setMaxUpdateDelayMillis(0L)
                    .build()
                manager.requestLocationUpdates(selected, request, context.mainExecutor, callback)
            } else manager.requestLocationUpdates(selected, 1000L, 0f, callback, Looper.getMainLooper())
        } catch (error: RuntimeException) {
            // Retain ownership if removal fails so the caller can retry cleanup before subscribing again.
            try { unsubscribe() } catch (_: RuntimeException) { }
            throw error
        }
    }
    override fun unsubscribe() {
        accepting = false
        listener?.let { manager.removeUpdates(it) }
        listener = null
    }
}

class AndroidRouteLocation(context: Context, voice: ReplayVoice? = null) {
    private val session = LiveRouteGuidanceSession(AndroidLiveRouteLocationSource(context),voice) { SystemClock.elapsedRealtime() }
    val probe get() = session.guidance.probe
    val upcoming get() = session.guidance.upcoming
    val mappingStatus get() = session.guidance.status
    val status get() = session.status
    val speechEnabled get() = session.speechEnabled
    val voiceEvents get() = session.guidance.voiceEvents
    fun precise() = session.precise()
    fun start(bundle: SavedReplaySelection, withSpeech: Boolean = false) = session.start(bundle,withSpeech)
    fun tick() = session.tick()
    fun stop() = session.stop()
}
