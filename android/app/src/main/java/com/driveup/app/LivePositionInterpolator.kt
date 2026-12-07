package com.driveup.app

/** Interpolates only between received GPS fixes. Never advances progress or predicts an unseen fix. */
internal class LivePositionInterpolator {
    private var start: MapPoint? = null
    private var end: MapPoint? = null
    private var startProgress: Double? = null
    private var endProgress: Double? = null
    private var capturedAt = -1L
    private var receivedAt = 0L
    private var interval = 0L

    fun offer(point: MapPoint, capturedMs: Long, now: Long, routeProgress: Double? = null) {
        if (capturedMs < capturedAt) return
        if (capturedMs == capturedAt) {
            // The matcher can approve the same displayed fix after the server confirms it.
            if (endProgress == null && routeProgress != null) {
                startProgress = routeProgress
                endProgress = routeProgress
            }
            return
        }
        val sampleInterval = capturedMs - capturedAt
        // A new trip or a long GPS gap has no observed path between the two positions.
        val continuous = capturedAt >= 0 && sampleInterval in 1..3000 && now - receivedAt in 0..3000
        start = if (continuous) position(now) else point
        startProgress = if (continuous) progress(now) ?: routeProgress else routeProgress
        end = point
        endProgress = routeProgress
        receivedAt = now
        capturedAt = capturedMs
        interval = if (continuous) sampleInterval.coerceIn(200, 2000) else 0L
    }

    fun position(now: Long): MapPoint? {
        val from = start ?: return null
        val to = end ?: return null
        val t = fraction(now)
        if (t == 1.0) return to
        return MapPoint(from.latitude + (to.latitude - from.latitude) * t,
            from.longitude + (to.longitude - from.longitude) * t)
    }

    fun progress(now: Long): Double? {
        val to = endProgress ?: return null
        val from = startProgress ?: return to
        return from + (to - from) * fraction(now)
    }

    private fun fraction(now: Long) = if (interval == 0L) 1.0
        else ((now - receivedAt).toDouble() / interval).coerceIn(0.0, 1.0)

    fun clearProgress() {
        startProgress = null
        endProgress = null
    }

    fun reset() {
        start = null
        end = null
        clearProgress()
        capturedAt = -1L
        interval = 0L
    }
}
