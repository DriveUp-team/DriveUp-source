package com.driveup.app.diagnostics

import kotlin.math.roundToInt

/** Speak the remaining distance to this maneuver, independent of the distance between guide points. */
fun spokenManeuver(text: String, distanceM: Double, type: Int? = null, brief: Boolean = false): String {
    val parts = Regex("^(.+?\\s방면)(?:으로)?\\s+(.+)$").matchEntire(text.trim())
    val rawAction = parts?.groupValues?.get(2) ?: text.trim()
    val instruction = if (rawAction.matches(Regex("12시\\s*방향"))) when (type) {
        41, 81 -> "회전교차로에서 12시 방향"
        null, 0, 29 -> "직진"
        else -> rawAction
    } else rawAction
    val action = when (instruction) {
        "좌회전", "우회전", "유턴", "직진" -> "${instruction}하세요."
        else -> when {
            instruction.matches(Regex("(?:회전\\s*교차로|로터리)에서 (?:오른쪽 |왼쪽 )?\\d{1,2}시 방향")) -> "${instruction}으로 나가세요."
            brief && instruction in setOf("오른쪽 방향", "왼쪽 방향") -> instruction.replace(" 방향", "으로 가세요.")
            else -> instruction
        }
    }
    val keepDirection = !brief || Regex("차(?:로|선)").containsMatchIn(text.replace("교차로", ""))
    val direction = if (parts != null && keepDirection) text.trim().dropLast(rawAction.length) + action else action
    return "${spokenDistance(distanceM)}, $direction"
}

internal fun spokenRouteDistance(distanceM: Double): String {
    if (distanceM < 1000) return "${(distanceM / 10).roundToInt() * 10}미터"
    val tenths = (distanceM / 100).roundToInt()
    return if (tenths % 10 == 0) "${tenths / 10}킬로미터" else "${tenths / 10.0}킬로미터"
}

private fun spokenDistance(distanceM: Double) =
    if (distanceM < 15) "잠시 후" else "약 ${spokenRouteDistance(distanceM)} 앞"

/** Route maneuver wording, not a measurement of current lane position or access. */
fun turnPreparationSpeech(type: Int): String? = when (type) {
    1 -> "좌회전 차로를 확인해 주세요."
    2 -> "우회전 차로를 확인해 주세요."
    3 -> "유턴 가능 차로를 확인하고 준비해 주세요."
    else -> null
}

/** Provider text is kept verbatim; no lane start, number or restriction is inferred. */
fun providerLanePreview(text: String, distanceM: Double): String? {
    if (!distanceM.isFinite() || distanceM <= 0 || distanceM > 500 ||
        text.isBlank() || text.length > 4096 || text.any { it.code < 32 || it.code == 127 } ||
        !Regex("차(?:로|선)").containsMatchIn(text.replace("교차로", ""))
    ) return null
    return "${spokenDistance(distanceM)}, ${text.trim()}"
}

/** Internal provider-adapter evidence, not a new HTTP/DB field.
 * preparationStartIndex must be verified past the last confusing exit.
 * laneStartIndex identifies where these usable lanes actually begin.
 * REST may mention lanes in text, but does not supply this structured evidence.
 */
data class ConfirmedLanePreparation(
    val searchId: String,
    val routeId: String,
    val routeVersion: Long,
    val guideId: String,
    val targetName: String,
    val laneNumbers: List<Int>,
    val preparationStartIndex: Int,
    val laneStartIndex: Int,
    val window: LanePreparationWindow? = null,
)

data class LaneGeometryAnchor(val segmentIndex: Int, val fraction: Double)
data class LanePreparationWindow(val start: LaneGeometryAnchor, val laneStart: LaneGeometryAnchor, val end: LaneGeometryAnchor)
data class LaneProgress(val lowerM: Double, val upperM: Double, val targetM: Double,
                        val resolve: (LaneGeometryAnchor) -> Double?)

fun lanePreparationSpeech(
    bundle: SavedReplaySelection,
    guide: SavedGuide,
    geometryIndex: Int,
    evidence: List<ConfirmedLanePreparation>,
    progress: LaneProgress? = null,
): String? {
    // Kakao REST documented guide types, never inferred from instruction text.
    val turn = when (guide.type) {
        1 -> "좌회전"
        2 -> "우회전"
        3 -> "유턴"
        else -> return null
    }
    val item = evidence.singleOrNull {
        it.searchId == bundle.searchId && it.routeId == bundle.routeId &&
            it.routeVersion == bundle.version && it.guideId == guide.id
    } ?: return null
    val targetIndex = guide.geometryIndex ?: return null
    if (geometryIndex < 0 || geometryIndex >= targetIndex ||
        item.preparationStartIndex < 0 || item.preparationStartIndex > targetIndex || item.laneStartIndex < 0 ||
        item.laneStartIndex > targetIndex || (item.window == null && geometryIndex < item.preparationStartIndex) ||
        item.targetName.isBlank() || item.targetName.length > 80 ||
        item.targetName.any { it.code < 32 || it.code == 127 } ||
        item.laneNumbers.isEmpty() || item.laneNumbers.size > 12 ||
        item.laneNumbers.any { it !in 1..12 }
    ) return null
    var futureLane = geometryIndex < item.laneStartIndex
    item.window?.let { window ->
        val current = progress ?: return null
        val start = current.resolve(window.start) ?: return null
        val laneStart = current.resolve(window.laneStart) ?: return null
        val end = current.resolve(window.end) ?: return null
        if (listOf(start, laneStart, end, current.lowerM, current.upperM, current.targetM).any { !it.isFinite() } ||
            start < 0 || start >= end || end > current.targetM || laneStart < 0 || laneStart > current.targetM ||
            current.lowerM > current.upperM || current.lowerM < start || current.upperM > end || current.upperM >= current.targetM
        ) return null
        futureLane = current.lowerM < laneStart
    }
    val timing = if (futureLane) {
        "해당 차로가 생긴 뒤, "
    } else {
        ""
    }
    return "${item.targetName.trim()}에서 $turn 예정입니다. ${timing}${turnPreparationSpeech(guide.type)}"
}
