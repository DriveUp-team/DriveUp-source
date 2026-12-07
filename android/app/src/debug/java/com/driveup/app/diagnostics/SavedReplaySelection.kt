package com.driveup.app.diagnostics

import com.driveup.app.MapTrafficSegment
import org.json.JSONObject

/** Debug-only saved provider response. No GPS matching or production session API. */
data class SavedGuide(val id: String, val sourceIndex: Int, val type: Int, val text: String,
    val longitude: Double, val latitude: Double, val distanceM: Double, val geometryIndex: Int? = null,
    val routeDurationSec: Double? = null)
data class SavedGeometryPoint(val longitude: Double, val latitude: Double)
data class SavedSpeedLimit(val start: Double, val end: Double, val kmh: Int)
data class SavedReplaySelection(val searchId: String, val routeId: String, val version: Long,
    val observedDate: String, val geometry: List<SavedGeometryPoint>, val guides: List<SavedGuide>,
    val distanceM: Double, val durationSec: Double, val receivedAt: String? = null,
    val traffic: List<MapTrafficSegment>? = null,
    val speedLimits: List<SavedSpeedLimit> = emptyList(),
    val roadNames: Map<IntRange,String> = emptyMap(),
    val accidentHotspotDistancesM: List<Int> = emptyList()) {
    internal val measuredGeometry by lazy { GuidanceGeometry(geometry) }
    fun route(sessionId: String) = ReplayRoute(sessionId, routeId, version, guides.map { it.id })
    companion object {
        fun parse(text: String): SavedReplaySelection {
            val root = JSONObject(text)
            require(root.getInt("schema") == 1 && root.getString("route_source") == "REAL")
            require(root.getString("location_source")=="REPLAY" ||
                (root.getString("location_source")=="LIVE" && root.optString("navigation_attempt_id").matches(Regex("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")) && root.optLong("stored_route_version")==1L))
            val search = root.getString("search_id"); val route = root.getString("route_id")
            require(root.get("route_version") is Int || root.get("route_version") is Long)
            val version = root.getLong("route_version")
            require(search.isNotBlank() && route.isNotBlank() && version > 0)
            val raw = root.getJSONObject("raw_route")
            require(raw.getInt("result_code") == 0)
            fun number(o: JSONObject, key: String): Double {
                require(o.get(key) is Number)
                return o.getDouble(key).also { require(it.isFinite() && it >= 0) }
            }
            fun point(x: Double, y: Double): SavedGeometryPoint {
                require(x.isFinite() && y.isFinite() && x in -180.0..180.0 && y in -90.0..90.0)
                return SavedGeometryPoint(x, y)
            }
            val summary = raw.getJSONObject("summary")
            val total = number(summary, "distance"); val duration = number(summary, "duration")
            val geometry = mutableListOf<SavedGeometryPoint>(); val guides = mutableListOf<SavedGuide>()
            val sections = raw.getJSONArray("sections"); require(sections.length() > 0)
            val roadNames = mutableMapOf<IntRange,String>()
            var offset = 0.0
            var guideTime=0.0;var completeTimes=true
            for (s in 0 until sections.length()) {
                val section = sections.getJSONObject(s); val length = number(section, "distance")
                val roads = section.getJSONArray("roads"); require(roads.length() > 0)
                val roadRanges = mutableListOf<IntRange>()
                for (r in 0 until roads.length()) {
                    val road = roads.getJSONObject(r)
                    val vertices = road.getJSONArray("vertexes")
                    require(vertices.length() >= 4 && vertices.length() % 2 == 0)
                    val roadStart = geometry.size
                    for (i in 0 until vertices.length() step 2) geometry.add(point(vertices.getDouble(i), vertices.getDouble(i+1)))
                    val range = roadStart until geometry.size
                    roadRanges.add(range)
                    (road.opt("name") as? String)?.trim()?.takeIf { it.isNotEmpty() && it.length <= 120 }
                        ?.let { roadNames[range] = it }
                }
                val list = section.getJSONArray("guides"); require(list.length() >= 2)
                var cumulative = 0.0
                for (i in 0 until list.length()) {
                    val g = list.getJSONObject(i)
                    val delta = number(g, "distance")
                    if(!g.has("duration")) completeTimes=false else guideTime+=number(g,"duration")
                    if (i == 0) require(delta == 0.0)
                    cumulative += delta
                    require(cumulative <= length)
                    val p = point(g.getDouble("x"), g.getDouble("y"))
                    val message = g.getString("guidance"); require(message.isNotBlank())
                    val index = guides.size
                    // A source road link narrows repeated junctions to the correct occurrence.
                    // Never fall back to nearest coordinates or provider distance scaling.
                    val link = g.opt("road_index") as? Int
                    val candidates = when {
                        link != null && link in roadRanges.indices -> roadRanges[link].filter { geometry[it] == p }
                        link == -1 && i == list.length()-1 && geometry.last() == p -> listOf(geometry.lastIndex)
                        else -> emptyList()
                    }
                    val anchor = candidates.firstOrNull()?.takeIf { first ->
                        (first..candidates.last()).all { geometry[it] == p }
                    }
                    guides.add(SavedGuide("guide-$index", index, g.getInt("type"), message,
                        p.longitude, p.latitude, offset+cumulative, anchor, if(completeTimes) guideTime else null))
                }
                require(kotlin.math.abs(cumulative-length) <= 1.0) { "Incomplete guide distances" }
                offset += length
            }
            require(kotlin.math.abs(offset-total) <= 1.0)
            // Stored server snapshots include the normalized list as well as source guides.
            // Reject disagreement rather than showing one list while speaking another.
            root.optJSONArray("guides")?.let { supplied ->
                require(supplied.length() == guides.size)
                guides.forEachIndexed { index, guide ->
                    val item = supplied.getJSONObject(index)
                    require(item.getString("guide_id") == guide.id && item.getInt("source_index") == index)
                    require(item.getInt("type") == guide.type && item.getString("text") == guide.text)
                    require(item.getDouble("longitude") == guide.longitude && item.getDouble("latitude") == guide.latitude)
                    require(item.getDouble("route_distance_m") == guide.distanceM &&
                        guide.geometryIndex != null && item.getInt("geometry_index") == guide.geometryIndex)
                }
            }
            // Live member bundles report receipt and optional provider observation separately.
            // Receipt time must never be presented as a provider traffic observation.
            val observed = (root.opt("observed_date") as? String)?.takeIf {it.isNotBlank()}
                ?: (root.opt("provider_observed_at") as? String)?.takeIf {it.isNotBlank()}
                ?: "UNKNOWN"
            val traffic = if (root.getString("location_source") == "LIVE") {
                root.optJSONArray("traffic_segments")?.let { values ->
                    runCatching { MapTrafficSegment.parse(values, geometry.size) }.getOrNull()
                } ?: emptyList()
            } else null
            val speedLimits = if (root.getString("location_source") == "LIVE") {
                runCatching {
                    val spans = root.optJSONArray("speed_limits") ?: return@runCatching emptyList()
                    require(spans.length() <= 2000)
                    var last = 0.0
                    (0 until spans.length()).map { index ->
                        val span = spans.getJSONObject(index)
                        val start = number(span, "start")
                        val end = number(span, "end")
                        val kmh = span.get("kmh")
                        require(start >= last && end > start && end <= 1 && kmh is Int && kmh in 10..130)
                        last = end
                        SavedSpeedLimit(start, end, kmh)
                    }
                }.getOrDefault(emptyList())
            } else emptyList()
            val hotspots = root.optJSONArray("accident_hotspot_distances_m")
                ?.takeIf { root.getString("location_source") == "LIVE" && it.length() <= 1000 }
                ?.let { distances ->
                    (0 until distances.length()).mapNotNull { index ->
                        (distances.opt(index) as? Int)?.takeIf { it >= 0 && it <= total }
                    }.distinct().sorted()
                }.orEmpty()
            return SavedReplaySelection(search, route, version, observed,
                geometry.toList(), if(completeTimes && guideTime.isFinite() && kotlin.math.abs(guideTime-duration)<=1.0) guides.toList()
                    else guides.map { it.copy(routeDurationSec=null) }, total, duration,
                root.optString("received_at").takeIf { it.isNotBlank() && it != "null" }, traffic, speedLimits, roadNames, hotspots)
        }
    }
}

/** Owns the same immutable bundle used by screen and voice sink. Calls on main thread. */
class SavedReplayDriver(private val voice: ReplayVoice? = null, private val clock: () -> Long) : ReplayGuidanceSink {
    val controller = ReplayGuidanceController(this)
    var selection: SavedReplaySelection? = null; private set
    var currentGuide: SavedGuide? = null; private set
    var voiceEvents = 0; private set
    var subscribed = false; private set
    var lastVoice = ""; private set
    private var attempt = 0L
    private var loadGeneration = 0L
    fun beginLoad(): Long { stop(); selection = null; return ++loadGeneration }
    fun load(generation: Long, text: String): Boolean {
        if (generation != loadGeneration) return false
        val parsed = SavedReplaySelection.parse(text)
        ++loadGeneration; selection = parsed; currentGuide = null
        return true
    }
    fun start() {
        val value = selection ?: return
        controller.stop(); currentGuide = null; lastVoice = ""
        controller.start(value.route("saved-${++attempt}"), true)
    }
    fun step(index: Int): Boolean {
        val token = controller.token ?: return false
        val bundle = selection ?: return false
        if (token.routeId != bundle.routeId || token.version != bundle.version) return false
        val guide = bundle.guides.getOrNull(index) ?: return false
        if (voice != null && !voice.ready) return false
        val now = clock()
        if (!controller.location(token, now, now, 5f, true) || !controller.selectGuide(token, guide.id)) return false
        currentGuide = guide
        return controller.voice(token, guide.id, "NEAR", now)
    }
    fun pause() { controller.stop(); currentGuide = null; lastVoice = "" }
    fun stop() { ++loadGeneration; pause() }
    override fun subscribe(token: ReplayToken) { subscribed = true; voice?.activate(token) }
    override fun unsubscribe() { subscribed = false }
    override fun cancelVoice() { lastVoice = ""; voice?.cancel() }
    // An explicit manual preview step replaces the sound from the last tap.
    override fun advanceGuide(token: ReplayToken) { cancelVoice() }
    override fun speak(token: ReplayToken, guideId: String, stage: String) {
        if (token != controller.token || token.version != selection?.version || token.routeId != selection?.routeId) return
        lastVoice = selection!!.guides.first { it.id == guideId }.text; voiceEvents++
        voice?.speak(token, guideId, stage, lastVoice)
    }
}
