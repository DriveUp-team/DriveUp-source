package com.driveup.app

import kotlin.math.roundToInt

internal data class LiveGuidancePadding(val top: Int = 0, val bottom: Int = 0)

internal fun liveGuidancePadding(
    widthPx: Int, heightPx: Int, density: Float, overlays: List<NativeMapOverlay>
): LiveGuidancePadding {
    if (widthPx <= 0 || heightPx <= 1 || density <= 0f) return LiveGuidancePadding()
    val width = widthPx / density
    val height = heightPx / density
    val center = width / 2
    var visibleTop = 0f
    var visibleBottom = height
    for (overlay in overlays) {
        if (overlay.width < width * 0.6f || overlay.x > center || overlay.x + overlay.width < center) continue
        val bottom = overlay.y + overlay.height
        if (overlay.y < height * 0.25f && bottom <= height * 0.48f) {
            visibleTop = maxOf(visibleTop, bottom)
        }
        if (bottom >= height * 0.85f && overlay.y >= height * 0.5f) {
            visibleBottom = minOf(visibleBottom, overlay.y)
        }
    }
    val bottomPx = ((height - visibleBottom) * density).roundToInt()
    val anchorPx = ((visibleTop + (visibleBottom - visibleTop) * 0.78f) * density).roundToInt()
    // The SDK centers the camera in the padded viewport while still drawing the whole map.
    val topPx = (2 * anchorPx - heightPx + bottomPx).coerceIn(0, heightPx - bottomPx - 1)
    return LiveGuidancePadding(topPx, bottomPx)
}
