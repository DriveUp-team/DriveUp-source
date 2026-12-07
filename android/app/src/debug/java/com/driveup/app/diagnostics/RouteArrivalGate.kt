package com.driveup.app.diagnostics

import com.driveup.app.MapPoint
import kotlin.math.*

private const val ARRIVAL_RADIUS_M = 70.0
internal const val ARRIVAL_MESSAGE = "목적지 부근에 도착하여 경로 안내를 종료합니다."

/** A fresh GPS fix at the user's destination, independent of the routed road endpoint. */
class RouteArrivalGate {
    private var token: MatchToken? = null
    private var destination: MapPoint? = null
    private var received = -1L

    fun start(value: MatchToken, goal: MapPoint?) {
        stop()
        token = value
        destination = goal?.takeIf { it.latitude in -90.0..90.0 && it.longitude in -180.0..180.0 }
    }

    fun observe(value: MatchToken?, fix: CapturedFix?, now: Long): Boolean {
        val goal = destination ?: return false
        if (value != token || value?.source != ProbeSource.LIVE || fix == null || fix.capturedMs <= received ||
            fix.capturedMs !in 0..now) return false
        received = fix.capturedMs
        val distance = destinationDistance(fix, goal, now) ?: return false
        if (distance > ARRIVAL_RADIUS_M + 1e-7) return false
        stop()
        return true
    }

    fun stop() { token = null; destination = null; received = -1L }
}

internal fun destinationDistance(fix: CapturedFix?, goal: MapPoint?, now: Long): Double? {
    if (goal == null || fix == null || fix.mocked || fix.accuracyM <= 0 || fix.accuracyM > 20 ||
        !ProbeGate.fresh(now - fix.capturedMs, fix.accuracyM) ||
        fix.latitude !in -90.0..90.0 || fix.longitude !in -180.0..180.0) return null
    val lat = Math.toRadians(fix.latitude)
    val goalLat = Math.toRadians(goal.latitude)
    val a = sin((goalLat-lat)/2).pow(2) + cos(lat)*cos(goalLat)*sin(Math.toRadians(goal.longitude-fix.longitude)/2).pow(2)
    return 6371000.0 * 2 * asin(sqrt(a.coerceIn(0.0,1.0)))
}
