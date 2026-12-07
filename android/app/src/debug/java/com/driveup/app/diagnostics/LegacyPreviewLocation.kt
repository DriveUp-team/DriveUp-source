package com.driveup.app.diagnostics

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Looper
import android.os.SystemClock

/** Foreground diagnostic subscription; no persisted or transmitted raw fixes. */
@Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
class LegacyPreviewLocation(private val context: Context) : GuidanceLocation {
    val probe = RouteProgressProbe()
    private val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    private var listener: LocationListener? = null
    private var plan: GuideProgressPlan? = null
    var mappingStatus = "안내 대응 준비 전"; private set
    override val upcoming: UpcomingGuide? get() = plan?.next(probe.token, probe.result)
    override var status = "실제 GPS 시험 시작 전"; private set
    override val match: ProgressMatch get() = probe.result
    override var lastFix: CapturedFix? = null; private set
    fun precise() = context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    override fun start(bundle: SavedReplaySelection) {
        stop()
        if (!precise()) { status="정확한 위치 권한 필요 · 수신 안 함"; return }
        try {
            if (!manager.isProviderEnabled(LocationManager.GPS_PROVIDER)) { status="GPS 공급자 비활성"; return }
            val token = probe.start(bundle)
            plan = try { GuideProgressPlan.create(bundle,token) } catch (_: Exception) { null }
            mappingStatus = if (plan == null) "안내 대응 실패 · 위치 진단만 가능" else "전체 안내의 원본 링크·정확한 경로 점 대응 확인"
            val callback = object : LocationListener {
                override fun onLocationChanged(location: Location) {
                    if (probe.token != token) return
                    if (!precise()) { stop(); status="위치 권한 철회 · 수신 중지"; return }
                    val mock = if (android.os.Build.VERSION.SDK_INT >= 31) location.isMock else location.isFromMockProvider
                    val fix = CapturedFix(location.latitude,location.longitude,location.elapsedRealtimeNanos/1_000_000,
                        if(location.hasAccuracy()) location.accuracy else Float.NaN,
                        if(location.hasSpeed()) location.speed else null, if(location.hasBearing()) location.bearing else null,mock)
                    if (probe.accept(token, fix, SystemClock.elapsedRealtime(),true)) lastFix = fix
                    else if (probe.result.state != "MATCHED") lastFix = null
                }
                override fun onProviderDisabled(provider: String) { if (probe.token==token) { stop(); status="GPS 비활성 · 수신 중지" } }
                override fun onProviderEnabled(provider: String) = Unit
                @Deprecated("Android callback") override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
            }
            listener=callback
            manager.requestLocationUpdates(LocationManager.GPS_PROVIDER,1000L,0f,callback,Looper.getMainLooper())
            status="저장 REAL 경로 + LIVE 위치 · 매칭 진단 / 자동 음성·보상 없음"
        } catch (_: SecurityException) { stop(); status="위치 권한 확인 실패 · 수신 중지" }
        catch (_: IllegalArgumentException) { stop(); status="경로 또는 위치 공급자 준비 실패" }
    }
    override fun tick() {
        if (listener != null && !precise()) { stop(); status="위치 권한 철회 · 수신 중지" }
        else probe.tick(SystemClock.elapsedRealtime())
        if (probe.result.state != "MATCHED") lastFix = null
    }
    override fun stop() {
        lastFix = null
        probe.stop(); plan = null; mappingStatus = "안내 대응 중지"
        listener?.let { try { manager.removeUpdates(it) } catch (_: SecurityException) { } }
        listener=null; status="실제 GPS 중지 · 화면 재개 후 자동 수집 없음"
    }
}
