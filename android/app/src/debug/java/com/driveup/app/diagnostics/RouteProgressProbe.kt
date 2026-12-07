package com.driveup.app.diagnostics

import kotlin.math.*

// The member endpoint verifies the fix against a road segment within 25 metres.
internal const val MEMBER_MATCH_RADIUS_M = 25.0

enum class ProbeSource { LIVE, REPLAY }
data class MatchToken(val epoch: Long, val searchId: String, val routeId: String, val version: Long, val source: ProbeSource = ProbeSource.LIVE)
data class CapturedFix(val latitude: Double, val longitude: Double, val capturedMs: Long,
    val accuracyM: Float, val speedMps: Float?, val bearingDegrees: Float?, val mocked: Boolean,
    val speedAccuracyMps: Float? = null)
data class ProgressMatch(val state: String, val reason: String, val progressM: Double? = null, val heading: Double? = null,
    val ambiguousRoad: Boolean = false)

/** Conservative local-route diagnostic; geometry meters are NOT provider road distance.
 * No turn selection, arrival, voice or reward is inferred by this class.
 */
class RouteProgressProbe {
    private var epoch = 0L
    var token: MatchToken? = null; private set
    var result = ProgressMatch("STOPPED", "수신 전"); private set
    var matchedFix: CapturedFix? = null; private set
    var distanceFromRouteM: Double? = null; private set
    var requiresRestart = false; private set
    var travelingOpposite = false; private set
    private var segments = emptyList<GuidanceSegment>()
    private var received = -1L; private var good = -1L
    private var lastLockedAt = -1L
    private var progress: Double? = null; private var stable = 0
    var continuousLive = false
    fun start(bundle: SavedReplaySelection, source: ProbeSource = ProbeSource.LIVE): MatchToken {
        stop()
        segments = bundle.measuredGeometry.segments
        token = MatchToken(++epoch, bundle.searchId, bundle.routeId, bundle.version, source)
        result = ProgressMatch("WAITING", "${source.name} 위치 대기 · 매칭 진단")
        return token!!
    }
    private fun uncertain(reason: String, restart: Boolean = false, ambiguousRoad: Boolean = false): Boolean {
        requiresRestart = requiresRestart || restart
        stable = 0
        matchedFix = null
        result = ProgressMatch("UNCERTAIN", reason, ambiguousRoad = ambiguousRoad)
        return false
    }
    fun accept(value: MatchToken, fix: CapturedFix, nowMs: Long, precise: Boolean): Boolean {
        if (value != token) return false
        if (requiresRestart) {distanceFromRouteM=null;return false}
        if (fix.capturedMs <= received) return false
        distanceFromRouteM=null
        travelingOpposite=false
        if (fix.capturedMs < 0 || fix.capturedMs > nowMs) return uncertain("위치 시각 오류")
        received = fix.capturedMs
        if (!precise || fix.mocked != (value.source == ProbeSource.REPLAY) || !ProbeGate.fresh(nowMs-fix.capturedMs,fix.accuracyM) ||
            (continuousLive && fix.accuracyM <= 0)) return uncertain("권한·정확도·신선도·모의 위치 검사 미충족")
        if (!fix.latitude.isFinite() || !fix.longitude.isFinite() || fix.latitude !in -90.0..90.0 || fix.longitude !in -180.0..180.0) return uncertain("좌표 형식 오류")
        val candidates = segments.map { it.project(fix.latitude, fix.longitude) }
        val nearest = candidates.minBy { it.distance }
        distanceFromRouteM=nearest.distance
        if (good >= 0 && fix.capturedMs-good > 5000 && !continuousLive)
            return uncertain("위치 공백 · 수동 재시작 필요",true)
        val radius = if (continuousLive) MEMBER_MATCH_RADIUS_M else 20.0
        if (nearest.distance > radius) return uncertain("선택 경로에서 벗어남 · 이탈 확정/재탐색 아님")
        // At an intersection there can be two equally near visits to the same road.
        // Compare course for the moving car before treating those visits as ambiguous.
        val threshold = if (continuousLive)
            min(radius, nearest.distance + fix.accuracyM.toDouble().coerceIn(5.0, 12.0))
        else nearest.distance + max(5.0, 2 * fix.accuracyM.toDouble())
        val nearby = candidates.filter { it.distance <= threshold }
        val course = if (continuousLive && fix.bearingDegrees != null && fix.bearingDegrees in 0f..360f)
            com.driveup.app.locationCourse(fix.speedMps, fix.accuracyM, fix.bearingDegrees) else null
        val aligned = if (course == null) emptyList() else nearby.filter {
            abs(com.driveup.app.shortestHeadingTurn(course, it.bearing)) <= 60
        }
        val directional = aligned.ifEmpty { nearby }
        val previous = progress
        val advanceBound = (fix.capturedMs - good) / 1000.0 * 40 + fix.accuracyM * 2 + 10
        // On ramps the route can return to the same map coordinates hundreds of metres later.
        // Only a recent, confirmed track can rule out a physically unreachable visit to the crossing.
        val eligible = if (continuousLive && previous != null && lastLockedAt >= 0 &&
            fix.capturedMs - lastLockedAt in 1L..5000L && directional.size > 1) {
            directional.filter { it.progress in previous - 10..previous + advanceBound }.ifEmpty { directional }
        } else directional
        val best = eligible.minBy { it.distance }
        if (eligible.any { abs(it.progress-best.progress)>30 }) return uncertain("다른 경로 구간과 매칭 모호", ambiguousRoad = true)
        val speed=fix.speedMps
        if (speed != null && (!speed.isFinite() || speed < 0)) return uncertain("속도 형식 오류")
        if (speed != null && speed >= (if (continuousLive) 2.5 else 1.0)) {
            val heading=fix.bearingDegrees
            if (heading == null || !heading.isFinite() || heading !in 0f..360f) {
                if (!continuousLive) return uncertain("이동 방향 미확인")
            } else {
                val diff=abs((heading-best.bearing+540)%360-180)
                if (diff > (if (continuousLive) 100 else 60)) {
                    travelingOpposite = continuousLive && fix.accuracyM <= 12 &&
                        (progress == null || best.progress < progress!! - 15)
                    return uncertain("진행 방향 불일치")
                }
            }
        }
        if (!continuousLive && previous == null && best.progress > 30) return uncertain("출발 구간 불일치 · 중간 합류 미지원")
        if (previous != null) {
            if (best.progress < previous-10) return uncertain("역방향 진행 의심")
            if (best.progress-previous > advanceBound) return uncertain("불연속 위치 이동")
        }
        progress=max(previous ?: 0.0,best.progress); good=fix.capturedMs; stable++
        matchedFix=if(stable>=3) fix else null
        if (matchedFix != null) lastLockedAt = fix.capturedMs
        result = if(stable>=3) ProgressMatch("MATCHED","연속 위치 매칭 · 도로/차선 확정 아님",progress,best.bearing)
            else ProgressMatch("LOCKING","연속 위치 확인 중")
        return stable>=3
    }
    fun tick(nowMs: Long) {
        if (token != null && good >= 0 && (nowMs < good || nowMs-good>5000))
            uncertain("새 위치 대기", !continuousLive)
    }
    fun stop() {
        ++epoch; token=null; segments=emptyList(); progress=null; stable=0; received=-1; good=-1;lastLockedAt=-1;requiresRestart=false
        travelingOpposite=false;matchedFix=null;distanceFromRouteM=null;result=ProgressMatch("STOPPED","위치 수신 중지 · 수동 재시작 필요")
    }
}
