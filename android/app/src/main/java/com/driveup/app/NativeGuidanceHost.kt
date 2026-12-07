package com.driveup.app

import org.json.JSONObject

/** Local-only accepted fix. No raw GPS is forwarded to JavaScript or persisted. */
data class GuidanceMapPosition(val owner: String, val routeId: String, val version: Long, val source: String, val point: MapPoint, val capturedMs: Long, val heading: Double?=null, val progress: Double?=null, val lastKnown: Boolean=false, val routeHeading: Double?=null, val upcomingTurn: MapPoint?=null)

/** A member's physical vehicle can move before their replacement road geometry arrives. */
internal fun vehicleDuringRouteChange(position: GuidanceMapPosition, state: NativeRouteState): Boolean =
    position.owner.isNotBlank() && position.owner == state.owner && position.source == "LIVE" && state.source == "REAL" &&
    position.progress == null && position.routeHeading == null && position.upcomingTurn == null &&
    position.version > 0 && position.version >= (state.guidanceVersion ?: 0) && position.capturedMs >= 0 &&
    (state.selectedRouteId == null || state.selectedRouteId == position.routeId ||
        state.guidanceVersion?.let { position.version > it } == true) &&
    position.point.latitude in -90.0..90.0 && position.point.longitude in -180.0..180.0

fun positionMatchesMap(position: GuidanceMapPosition, state: NativeRouteState): Boolean =
    position.owner==state.owner && position.routeId==state.selectedRouteId && position.version>0 && position.capturedMs>=0 &&
    (state.guidanceVersion==null || state.guidanceVersion==position.version) &&
    position.source in setOf("LIVE","REPLAY") && state.source=="REAL" && state.routes.size==1 &&
    state.routes[0].id==position.routeId && position.point.latitude.isFinite() && position.point.longitude.isFinite() &&
    position.point.latitude in -90.0..90.0 && position.point.longitude in -180.0..180.0

/** Local UI bridge, not a server navigation/session contract. Implemented by debug builds. */
interface NativeGuidanceHost {
    fun load(owner: String, bundle: JSONObject): JSONObject
    fun command(owner: String, action: String, payload: JSONObject): JSONObject
    fun beginReroute(owner: String, requestId: String): JSONObject
    suspend fun refreshReroute(owner: String, requestId: String, payload: JSONObject): JSONObject
    fun failReroute(owner: String, requestId: String) {}
    fun completeReroute(owner: String, requestId: String, response: JSONObject): JSONObject
    fun ownsMapOwner(owner: String): Boolean
    fun matchesMap(owner: String, state: NativeRouteState): Boolean
    fun setPositionListener(listener: (GuidanceMapPosition?)->Unit)
    fun matchesPosition(position: GuidanceMapPosition): Boolean
    fun originStatus(): JSONObject
    suspend fun captureOrigin(requestId: String): JSONObject
    fun cancelOrigin(requestId: String)
    fun pause()
    /** A hidden Activity is not an explicit stop when a foreground service owns guidance. */
    fun pauseForUi() = pause()
    suspend fun startBackground(owner: String, payload: JSONObject): JSONObject = error("Background guidance unavailable")
    fun configureBackgroundReroute(request: suspend (JSONObject)->JSONObject) {}
    fun backgroundOwns(owner: String): Boolean = false
    fun uiVisibility(visible: Boolean) {}
    fun presentationReady(ready: Boolean) {}
    fun configureMemberSamples(observe: (Long,JSONObject)->Unit) {}
    fun configureMemberMatch(matched: suspend (Long,JSONObject)->Unit) {}
    fun configureMemberArrival(save: suspend (Long,org.json.JSONArray)->Unit) {}
    suspend fun finishEvidence(owner: String): org.json.JSONArray = error("Fresh arrival evidence unavailable")
    fun dispose()
}

/** Cancel only the preparation owned by this view; an old view cannot cancel a newer one. */
class NativeGuidancePreparation {
    private var generation=0L
    private var owner: String?=null
    fun begin(value: String): Long {
        require(value.matches(Regex("[a-zA-Z0-9-]{1,80}")))
        owner=value;return ++generation
    }
    fun current(value: String, request: Long)=value==owner && request==generation
    fun cancel(value: String) { if(value==owner) invalidate() }
    fun invalidate() { ++generation;owner=null }
}
