package com.driveup.app.diagnostics

import kotlin.math.*

data class AnchoredGuide(val guide: SavedGuide, val geometryProgressM: Double)
data class UpcomingGuide(val guideId: String, val sourceIndex: Int, val text: String, val geometryRemainingM: Double)

fun UpcomingGuide.turnPoint(bundle: SavedReplaySelection): com.driveup.app.MapPoint? {
    if (geometryRemainingM !in 0.0..350.0) return null
    val guide = bundle.guides.getOrNull(sourceIndex)?.takeIf { it.id == guideId } ?: return null
    if (guide.type !in 1..3 && guide.type !in 5..12 && guide.type !in 14..28 &&
        guide.type !in 30..49 && guide.type !in 70..83 && guide.type != 86) return null
    val point = bundle.geometry.getOrNull(guide.geometryIndex ?: return null) ?: return null
    return com.driveup.app.MapPoint(point.latitude, point.longitude)
}

/** Read-only diagnostic plan. Uses source-linked exact vertices, never nearest junctions.
 * Distances share RouteProgressProbe's segment-by-segment geometry metric, not provider meters.
 */
class GuideProgressPlan private constructor(private val token: MatchToken, val anchors: List<AnchoredGuide>, val geometryLengthM: Double, private val savedDurationSec: Double, private val geometryOffsetsM: DoubleArray) {
    fun laneProgress(value: MatchToken?, match: ProgressMatch, accuracyM: Double, guideId: String): LaneProgress? {
        val progress = match.progressM ?: return null
        val target = anchors.singleOrNull { it.guide.id == guideId } ?: return null
        if (value != token || match.state != "MATCHED" || !progress.isFinite() || progress < 0 ||
            progress > geometryLengthM + 1e-6 || !accuracyM.isFinite() || accuracyM < 0) return null
        return LaneProgress(progress - accuracyM, progress + accuracyM, target.geometryProgressM) { anchor ->
            if (anchor.segmentIndex !in 0 until geometryOffsetsM.lastIndex || !anchor.fraction.isFinite() ||
                anchor.fraction < 0 || anchor.fraction > 1) null
            else {
                val start = geometryOffsetsM[anchor.segmentIndex]; val end = geometryOffsetsM[anchor.segmentIndex+1]
                if (end > start) start + (end-start) * anchor.fraction else null
            }
        }
    }
    fun passedGeometryIndex(value: MatchToken?, match: ProgressMatch, accuracyM: Double): Int? {
        val progress = match.progressM ?: return null
        if (value != token || match.state != "MATCHED" || !progress.isFinite() ||
            progress < 0 || progress > geometryLengthM + 1e-6 ||
            !accuracyM.isFinite() || accuracyM < 0) return null
        return geometryOffsetsM.indexOfLast { it <= progress - accuracyM }
    }
    /** Approximation within each saved guide interval; never live traffic ETA. Missing time stays unknown. */
    fun remainingSavedSeconds(value: MatchToken?, match: ProgressMatch): Double? {
        val progress=match.progressM ?: return null
        if(value!=token || match.state!="MATCHED" || !progress.isFinite() || progress<0 || progress>geometryLengthM) return null
        val times=anchors.map { it.guide.routeDurationSec ?: return null }
        if(times.any { !it.isFinite() || it<0 } || !savedDurationSec.isFinite() || savedDurationSec<=0 || abs(times.last()-savedDurationSec)>1.0 || anchors.first().geometryProgressM!=0.0 || times.first()!=0.0 ||
            anchors.last().geometryProgressM!=geometryLengthM) return null
        for(i in 1 until anchors.size) {
            if(times[i]<times[i-1] || (anchors[i].geometryProgressM==anchors[i-1].geometryProgressM && times[i]!=times[i-1])) return null
        }
        val i=anchors.indexOfFirst { it.geometryProgressM>=progress }
        if(i<0) return null
        if(i==0) return times.last()
        val start=anchors[i-1].geometryProgressM;val end=anchors[i].geometryProgressM
        val elapsed=if(end==start) times[i] else times[i-1]+(times[i]-times[i-1])*(progress-start)/(end-start)
        return (times.last()-elapsed).coerceAtLeast(0.0)
    }
    fun next(value: MatchToken?, match: ProgressMatch, skipDeparture: Boolean = false): UpcomingGuide? {
        val progress = match.progressM ?: return null
        if (value != token || match.state != "MATCHED" || !progress.isFinite() || progress < 0 || progress > geometryLengthM+1e-6) return null
        val anchor = anchors.firstOrNull { it.geometryProgressM+1e-6 >= progress && (!skipDeparture || it.guide.type != 100) } ?: return null
        return UpcomingGuide(anchor.guide.id,anchor.guide.sourceIndex,anchor.guide.text,(anchor.geometryProgressM-progress).coerceAtLeast(0.0))
    }
    companion object {
        fun create(bundle: SavedReplaySelection, token: MatchToken): GuideProgressPlan {
            require(token.searchId == bundle.searchId && token.routeId == bundle.routeId && token.version == bundle.version)
            val points = bundle.geometry
            require(points.size >= 2 && bundle.guides.isNotEmpty())
            val prefix = bundle.measuredGeometry.offsets
            var previous = -1
            val ids = mutableSetOf<String>()
            val anchors = bundle.guides.mapIndexed { order, guide ->
                val index = guide.geometryIndex ?: error("Missing exact source-link anchor")
                require(index in points.indices && index >= previous && ids.add(guide.id) && guide.sourceIndex == order)
                require(points[index].longitude == guide.longitude && points[index].latitude == guide.latitude)
                previous = index
                AnchoredGuide(guide,prefix[index])
            }
            return GuideProgressPlan(token,anchors,prefix.last(),bundle.durationSec,prefix)
        }
    }
}
