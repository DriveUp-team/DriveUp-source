package com.driveup.app

import org.json.JSONObject
import org.json.JSONArray

data class MapPoint(val latitude: Double, val longitude: Double)
data class MapRoutePresentation(val letter: String, val color: String)
data class MapIncident(val kind: String, val point: MapPoint, val recorded: Boolean = false)
data class MapCandidate(val id: String, val geometry: List<MapPoint>, val traffic: List<MapTrafficSegment>? = null,
    val presentation: MapRoutePresentation? = null, val incidents: List<MapIncident> = emptyList(),
    val hotspots: List<MapPoint> = emptyList())

data class MapTrafficSegment(val start: Int, val end: Int, val level: String) {
    fun toJson(): JSONObject = JSONObject().put("start_index", start).put("end_index", end).put("level", level)

    companion object {
        fun parse(values: JSONArray, vertexCount: Int): List<MapTrafficSegment> {
            require(values.length() < vertexCount)
            var previousEnd = 0
            return List(values.length()) { index ->
                val span = values.getJSONObject(index)
                val start = span.get("start_index")
                val end = span.get("end_index")
                val level = span.getString("level")
                require(start is Int && end is Int && start in previousEnd until vertexCount && end > start && end < vertexCount)
                require(level in setOf("clear", "slow", "heavy"))
                previousEnd = end
                MapTrafficSegment(start, end, level)
            }
        }
    }
}
data class NativeRouteState(
    val owner: String = "", val revision: Long = 0, val source: String = "",
    val origin: MapPoint? = null, val destination: MapPoint? = null,
    val routes: List<MapCandidate> = emptyList(), val fastestRouteId: String? = null,
    val recommendedRouteId: String? = null, val selectedRouteId: String? = null,
    val guidanceVersion: Long? = null, val selectable: Boolean = false,
    val onlySelectedRoute: Boolean = false,
    val showAllRoutes: Boolean = false,
    val originFromDevice: Boolean = false,
    val originHeading: Double? = null,
    val homeLocation: Boolean = false,
    val focusDestination: Boolean = false,
    val comparison: Boolean = false
) {
    val usesComparisonEndpoints: Boolean
        get() = comparison || selectable || routes.any { it.presentation != null }

    val visibleRoutes: List<MapCandidate>
        get() = if (onlySelectedRoute && selectedRouteId != null)
            routes.filter { it.id == selectedRouteId } else routes

    fun keepsComparisonCamera(previous: NativeRouteState): Boolean =
        owner == previous.owner && source == previous.source &&
            origin == previous.origin && destination == previous.destination &&
            routes.any { it.presentation != null } &&
            (selectedRouteId != null ||
                (onlySelectedRoute && previous.onlySelectedRoute)) &&
            routes.size == previous.routes.size && routes.indices.all { index ->
                val route = routes[index]
                val old = previous.routes[index]
                route.id == old.id && route.geometry == old.geometry
            }

    companion object {
        const val MAX_BYTES = 8 * 1024 * 1024
        const val MAX_ROUTES = 8
        const val MAX_POINTS = 40000
        const val MAX_TOTAL_POINTS = 80000
        private val idPattern = Regex("[a-zA-Z0-9_.:-]{1,128}")
        fun point(value: Any?): MapPoint? {
            if (value == null || value === JSONObject.NULL) return null
            require(value is JSONObject && value.keys().asSequence().toSet() == setOf("latitude", "longitude"))
            val lat = value.get("latitude"); val lng = value.get("longitude")
            require(lat is Number && lng is Number)
            val a = lat.toDouble(); val b = lng.toDouble()
            require(a.isFinite() && b.isFinite() && a in -90.0..90.0 && b in -180.0..180.0)
            return MapPoint(a, b)
        }
        fun parse(payload: JSONObject): NativeRouteState {
            require(payload.keys().asSequence().toSet() - setOf("guidanceVersion", "selectable", "onlySelectedRoute", "showAllRoutes", "originFromDevice", "originHeading", "homeLocation", "focusDestination", "comparison") == setOf("owner", "revision", "source", "origin", "destination", "routes", "fastestRouteId", "recommendedRouteId", "selectedRouteId"))
            val comparison = if (payload.has("comparison")) payload.get("comparison") as Boolean else false
            val selectable = if (payload.has("selectable")) payload.get("selectable") as Boolean else false
            val onlySelectedRoute = if (payload.has("onlySelectedRoute")) payload.get("onlySelectedRoute") as Boolean else false
            val showAllRoutes = if (payload.has("showAllRoutes")) payload.get("showAllRoutes") as Boolean else false
            val originFromDevice = if (payload.has("originFromDevice")) payload.get("originFromDevice") as Boolean else false
            val homeLocation = if (payload.has("homeLocation")) payload.get("homeLocation") as Boolean else false
            val focusDestination = if (payload.has("focusDestination")) payload.get("focusDestination") as Boolean else false
            val originHeading = if (payload.has("originHeading")) {
                val heading = payload.get("originHeading")
                require(heading is Number && heading.toDouble().isFinite() && heading.toDouble() >= 0.0 && heading.toDouble() < 360.0)
                heading.toDouble()
            } else null
            require(!onlySelectedRoute || selectable || !payload.isNull("selectedRouteId"))
            val guidanceVersion=if(payload.has("guidanceVersion")) {
                val version=payload.get("guidanceVersion")
                require((version is Int || version is Long) && payload.getLong("guidanceVersion") in 1..999999)
                payload.getLong("guidanceVersion")
            } else null
            require(!comparison || (!homeLocation && !focusDestination && guidanceVersion == null))
            val owner = payload.getString("owner")
            require(owner.matches(Regex("[a-zA-Z0-9-]{1,80}")))
            val revision = payload.get("revision")
            require(revision is Number && revision.toDouble().isFinite() && revision.toDouble() == revision.toLong().toDouble() && revision.toLong() in 1..9007199254740991L)
            val source = payload.getString("source")
            require(source in setOf("", "MOCK", "REAL", "REPLAY"))
            val values = payload.getJSONArray("routes")
            require(!homeLocation || (originFromDevice && !payload.isNull("origin") && values.length() == 0 &&
                guidanceVersion == null && !selectable && (source.isEmpty() || source == "REAL")))
            require(!focusDestination || (!payload.isNull("destination") && values.length() == 0 &&
                guidanceVersion == null && !selectable && source.isEmpty()))
            require(values.length() <= MAX_ROUTES && (values.length() == 0 || source in setOf("REAL", "REPLAY")))
            var total = 0
            val routes = (0 until values.length()).map { index ->
                val r = values.getJSONObject(index)
                require(r.keys().asSequence().toSet() - setOf("traffic_segments", "presentation", "incidents", "hotspots") == setOf("id", "geometry"))
                val id = r.getString("id"); require(id.matches(idPattern))
                val points = r.getJSONArray("geometry")
                require(points.length() in 2..MAX_POINTS)
                total += points.length(); require(total <= MAX_TOTAL_POINTS)
                val geometry = (0 until points.length()).map { point(points.get(it)) ?: error("missing point") }
                require(geometry.any { it != geometry.first() })
                val traffic = if (r.has("traffic_segments")) {
                    require(source == "REAL")
                    MapTrafficSegment.parse(r.getJSONArray("traffic_segments"), geometry.size)
                } else null
                val presentation = if (r.has("presentation")) {
                    val style = r.getJSONObject("presentation")
                    require(style.keys().asSequence().toSet() == setOf("letter", "color"))
                    val letter = style.getString("letter")
                    val color = style.getString("color")
                    require(letter.matches(Regex("[A-H]")) && color.matches(Regex("#[a-fA-F0-9]{6}")))
                    MapRoutePresentation(letter, color)
                } else null
                require(!selectable || presentation != null)
                val incidents = if (r.has("incidents")) {
                    require(source == "REAL" && guidanceVersion == null && presentation != null)
                    require(showAllRoutes || payload.isNull("selectedRouteId") || id == payload.optString("selectedRouteId"))
                    val entries = r.getJSONArray("incidents")
                    List(entries.length()) { i ->
                        val item = entries.getJSONObject(i)
                        require(item.keys().asSequence().toSet() - "recorded" == setOf("kind", "point"))
                        val kind = item.getString("kind")
                        require(kind == "accident" || kind == "construction")
                        MapIncident(kind, requireNotNull(point(item.get("point"))),
                            if (item.has("recorded")) item.get("recorded") as Boolean else false)
                    }
                } else emptyList()
                val hotspots = if (r.has("hotspots")) {
                    require(source == "REAL" && guidanceVersion == null && presentation != null)
                    require(showAllRoutes || id == payload.optString("selectedRouteId"))
                    val entries = r.getJSONArray("hotspots")
                    require(entries.length() <= 1000)
                    List(entries.length()) { i -> requireNotNull(point(entries.get(i))) }
                } else emptyList()
                MapCandidate(id, geometry, traffic, presentation, incidents, hotspots)
            }
            require(routes.map { it.id }.toSet().size == routes.size)
            val letters = routes.mapNotNull { it.presentation?.letter }
            require(letters.toSet().size == letters.size)
            fun routeId(key: String): String? {
                if (payload.isNull(key)) return null
                val id = payload.getString(key)
                require(routes.any { it.id == id })
                return id
            }
            return NativeRouteState(owner, revision.toLong(), source, point(payload.opt("origin")), point(payload.opt("destination")), routes,
                routeId("fastestRouteId"), routeId("recommendedRouteId"), routeId("selectedRouteId"), guidanceVersion, selectable, onlySelectedRoute, showAllRoutes, originFromDevice, originHeading, homeLocation, focusDestination, comparison)
        }
    }
}

/** Main-thread-only ordering gate. Only the active map may advance its revision. */
class NativeRouteGate {
    var owner = ""; private set
    var state = NativeRouteState(); private set
    private val revisions = linkedMapOf<String, Long>()
    fun reset() {
        owner = ""
        state = NativeRouteState()
        revisions.clear()
    }
    fun activate(next: String): Boolean {
        require(next.matches(Regex("[a-zA-Z0-9-]{1,80}")))
        if (!revisions.containsKey(next)) {
            if (revisions.size >= 128) revisions.remove(revisions.keys.first { it != owner })
            revisions[next] = 0
        }
        if (next != owner) {
            owner = next; state = NativeRouteState(owner = next, revision = revisions[next] ?: 0)
        }
        return true
    }
    fun accept(next: NativeRouteState): Boolean {
        if (next.owner != owner || next.revision <= state.revision) return false
        revisions[owner] = next.revision
        state = next
        return true
    }
    fun hide(target: String): Boolean {
        if (target != owner) return false
        state = NativeRouteState(owner = owner, revision = state.revision)
        return true
    }
}
