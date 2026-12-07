package com.driveup.app

import kotlin.math.ceil
import kotlin.math.roundToInt

internal const val DESTINATION_PIN_HEIGHT = 42
internal const val DESTINATION_PIN_SCALE = 2
private const val TRAFFIC_LEGEND_CLEARANCE_DP = 44

internal fun comparisonMapPadding(height: Int, covered: Int, mapDpScale: Float, density: Float): LiveGuidancePadding {
    if (height <= 0) return LiveGuidancePadding()
    val bottom = covered.coerceIn(0, height - 1)
    val pinHeight = ceil(DESTINATION_PIN_HEIGHT * DESTINATION_PIN_SCALE * mapDpScale).toInt()
    // Reserve space for the selected-route legend before fitting so switching routes keeps the same camera.
    val legendClearance = (TRAFFIC_LEGEND_CLEARANCE_DP * density).roundToInt()
    val top = (pinHeight + legendClearance).coerceIn(0, (height - bottom) / 3)
    return LiveGuidancePadding(top, bottom)
}
