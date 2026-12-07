package com.driveup.app

import org.json.JSONObject

data class NativeMapFollowReadback(val zoom: Int, val errorM: Double, val forwardAngleError: Double,
    val routeProgress: Double = 0.0, val traveledVisible: Boolean = false, val drawnLines: Int = 0)

/** Counter-rotate the Kakao map under the fixed, forward-facing replay marker. */
fun replayMapRotation(heading: Double): Double {
    // Native map angles must remain in [0, 2pi); negative values are not a
    // reliable representation of counter-clockwise rotation in this SDK.
    return Math.toRadians(((360.0 - heading) % 360.0 + 360.0) % 360.0)
}

fun replayMapTurn(heading: Double, currentRadians: Double): Double {
    val target = replayMapRotation(heading)
    return kotlin.math.atan2(kotlin.math.sin(target-currentRadians), kotlin.math.cos(target-currentRadians))
}

/** Internal presentation bridge, tied to the visible selection and current revision.
 * REAL routes additionally require a native-verified guidance selection.
 */
data class NativeMapFollow(
    val owner: String, val routeId: String, val routeRevision: Long,
    val sequence: Long, val position: MapPoint, val heading: Double,
    val zoom: Int, val headingUp: Boolean, val progress: Double
) {
    companion object {
        fun parse(payload: JSONObject): NativeMapFollow {
            require(payload.keys().asSequence().toSet() == setOf("owner", "routeId", "routeRevision", "sequence", "position", "heading", "zoom", "headingUp", "progress"))
            fun integer(key: String): Long {
                val n = payload.get(key)
                require(n is Number && n.toDouble().isFinite() && n.toDouble() == n.toLong().toDouble() && n.toLong() in 1..9007199254740991L)
                return n.toLong()
            }
            val heading = payload.get("heading")
            require(heading is Number && heading.toDouble().isFinite() && heading.toDouble() in 0.0..360.0)
            val zoom = integer("zoom"); require(zoom in 17..19)
            require(payload.get("headingUp") is Boolean)
            val progress = payload.get("progress")
            require(progress is Number && progress.toDouble().isFinite() && progress.toDouble() in 0.0..1.0)
            return NativeMapFollow(payload.getString("owner"), payload.getString("routeId"), integer("routeRevision"), integer("sequence"),
                requireNotNull(NativeRouteState.point(payload.get("position"))), heading.toDouble(), zoom.toInt(), payload.getBoolean("headingUp"), progress.toDouble())
        }
    }
}

class NativeMapFollowGate {
    var state: NativeMapFollow? = null; private set
    fun clear() { state = null }
    fun accept(next: NativeMapFollow, routes: NativeRouteState, verifiedRealSelection: Boolean = false): Boolean {
        if ((routes.source != "REPLAY" && !(routes.source == "REAL" && verifiedRealSelection)) || next.owner != routes.owner || next.routeRevision != routes.revision ||
            next.routeId != routes.selectedRouteId || routes.routes.none { it.id == next.routeId }) return false
        val previous = state
        if (previous != null && previous.owner == next.owner && next.sequence <= previous.sequence) return false
        state = next
        return true
    }
}
