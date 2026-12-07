package com.driveup.app

import kotlin.math.exp
import kotlin.math.hypot

internal fun normalizeHeading(angle: Double): Double = ((angle % 360) + 360) % 360

internal fun shortestHeadingTurn(from: Double, to: Double): Double =
    normalizeHeading(to - from + 180) - 180

internal fun smoothMapHeading(from: Double, to: Double, seconds: Double): Double {
    val turn = shortestHeadingTurn(from, to)
    if (seconds <= 0) return normalizeHeading(from)
    if (kotlin.math.abs(turn) < 0.01) return normalizeHeading(to)
    // Ease a right-angle corner over roughly two seconds, with a bounded angular velocity.
    val maxStep = 64 * seconds
    val step = (turn * (1 - exp(-seconds / 0.52))).coerceIn(-maxStep, maxStep)
    return normalizeHeading(from + step)
}

internal fun navigationArrowHeading(gpsCourse: Double?, routeHeading: Double?, previousHeading: Double?): Double? =
    gpsCourse ?: routeHeading ?: previousHeading

/** Keep the road upright once matched; while acquiring it, keep the moving car's view forward. */
internal fun navigationCameraHeading(routeHeading: Double?, gpsCourse: Double?, previous: Double,
    started: Boolean, seconds: Double): Double {
    val target = routeHeading ?: gpsCourse ?: return previous
    return if (started) smoothMapHeading(previous, target, seconds) else target
}

internal fun locationCourse(speedMps: Float?, accuracyM: Float, bearing: Float?): Double? =
    bearing?.takeIf {
        it.isFinite() && speedMps != null && speedMps.isFinite() &&
            speedMps >= 2.5f && accuracyM in 0f..25f
    }?.let { normalizeHeading(it.toDouble()) }

/** Project the display's top edge onto the horizon. A vertical mount faces out of the rear camera. */
internal fun compassHeading(matrix: FloatArray, declination: Float): Double? {
    val topEast = matrix[1].toDouble()
    val topNorth = matrix[4].toDouble()
    val rearEast = -matrix[2].toDouble()
    val rearNorth = -matrix[5].toDouble()
    val topWeight = ((hypot(topEast, topNorth) - 0.18) / 0.22).coerceIn(0.0, 1.0)
    val east = topEast * topWeight + rearEast * (1 - topWeight)
    val north = topNorth * topWeight + rearNorth * (1 - topWeight)
    if (hypot(east, north) < 0.12) return null
    val heading = Math.toDegrees(kotlin.math.atan2(east, north)) + declination
    return heading.takeIf { it.isFinite() }?.let(::normalizeHeading)
}
