package com.driveup.app.diagnostics

import com.driveup.app.NativeRouteState
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot

private const val METRES_PER_DEGREE = 6371008.8 * Math.PI / 180.0

private fun longitudeDelta(from: Double, to: Double): Double {
    val delta = to - from
    return when {
        delta > 180.0 -> delta - 360.0
        delta < -180.0 -> delta + 360.0
        else -> delta
    }
}

internal data class RouteProjection(val progress: Double, val distance: Double, val bearing: Double)

/** Metres in the tangent plane of each individual road segment, with cumulative route progress. */
internal class GuidanceSegment(val a: SavedGeometryPoint, val b: SavedGeometryPoint, val start: Double) {
    private val xScale = METRES_PER_DEGREE * cos(Math.toRadians((a.latitude + b.latitude) / 2.0))
    private val longitudeSpan = longitudeDelta(a.longitude, b.longitude)
    private val dx = longitudeSpan * xScale
    private val dy = (b.latitude - a.latitude) * METRES_PER_DEGREE
    val length = hypot(dx, dy)
    val bearing = (Math.toDegrees(atan2(dx, dy)) + 360.0) % 360.0

    fun project(latitude: Double, longitude: Double): RouteProjection {
        val x = longitudeDelta(a.longitude, longitude) * xScale
        val y = (latitude - a.latitude) * METRES_PER_DEGREE
        val t = ((x * dx + y * dy) / (length * length)).coerceIn(0.0, 1.0)
        return RouteProjection(start + t * length, hypot(x - t * dx, y - t * dy), bearing)
    }

    fun pointAt(fraction: Double): SavedGeometryPoint {
        val lng = longitudeDelta(0.0, a.longitude + longitudeSpan * fraction)
        return SavedGeometryPoint(lng, a.latitude + (b.latitude - a.latitude) * fraction)
    }
}

internal class GuidanceGeometry(points: List<SavedGeometryPoint>) {
    val offsets: DoubleArray
    val segments: List<GuidanceSegment>

    init {
        require(points.size in 2..NativeRouteState.MAX_POINTS)
        require(points.all { it.latitude in -90.0..90.0 && it.longitude in -180.0..180.0 })
        offsets = DoubleArray(points.size)
        segments = buildList {
            for (i in 1 until points.size) {
                val segment = GuidanceSegment(points[i - 1], points[i], offsets[i - 1])
                offsets[i] = offsets[i - 1] + segment.length
                if (segment.length > 0.0) add(segment)
            }
        }
        require(segments.isNotEmpty())
    }
}
