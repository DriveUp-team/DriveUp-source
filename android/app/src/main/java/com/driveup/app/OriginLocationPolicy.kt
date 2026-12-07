package com.driveup.app

/** One origin fix; independent of continuous navigation and of wall-clock changes. */
object OriginLocationPolicy {
    fun valid(latitude: Double, longitude: Double, accuracyM: Float, ageMs: Long, mocked: Boolean): Boolean =
        latitude.isFinite() && longitude.isFinite() && latitude in -90.0..90.0 && longitude in -180.0..180.0 &&
            accuracyM.isFinite() && accuracyM in 0f..200f && ageMs in 0..30_000 && !mocked
}
