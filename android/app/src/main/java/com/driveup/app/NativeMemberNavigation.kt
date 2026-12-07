package com.driveup.app

import org.json.JSONObject
import org.json.JSONArray
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Owns one authenticated navigation attempt. Transport is bound to a login/page revision. */
internal class NativeMemberNavigation(private val request: suspend (String,String,JSONObject?)->JSONObject) {
    companion object { const val PATH="/api/v1/navigation/sessions" }
    var owner: String?=null; private set
    var attempt: JSONObject?=null; private set
    private var finishOutcome: String?=null
    private var finishAttempted = false
    private val finishMutex = Mutex()
    private val reroutes=mutableMapOf<String,JSONObject>()
    private val pendingSamples = mutableListOf<JSONObject>()
    private var sampleJob: Job? = null
    private var lastSampleSend = 0L
    private var sampleScope: CoroutineScope? = null

    // All queue mutations run on the main dispatcher. A failed batch can be sent again.
    fun observeSample(value: String, version: Long, fix: JSONObject, scope: CoroutineScope) {
        val current = attempt ?: return
        val supportsSamples = current.optBoolean("supports_distance_samples") ||
            (version == 1L && current.optBoolean("supports_passage_samples"))
        if (!owns(value) || finishOutcome != null || !supportsSamples || current.optLong("route_version") != version ||
            current.optString("state") != "NAVIGATING") return
        val time = fix.getLong("observed_at_ms")
        if (pendingSamples.lastOrNull()?.getLong("observed_at_ms")?.let { time <= it } == true) return
        sampleScope = scope
        pendingSamples.add(fix)
        if (pendingSamples.size > 24) pendingSamples.removeAt(0)
        if (time - lastSampleSend >= 5000L) sendSamples(scope)
    }

    private fun sendSamples(scope: CoroutineScope): Job? {
        sampleJob?.takeIf { it.isActive }?.let { return it }
        val cutoff = System.currentTimeMillis() - 80000L
        pendingSamples.removeAll { it.getLong("observed_at_ms") < cutoff }
        if (pendingSamples.isEmpty()) return null
        val batch = pendingSamples.toList()
        val version = attempt?.getLong("route_version") ?: return null
        val endpoint = "$PATH/${id()}/samples"
        lastSampleSend = System.currentTimeMillis()
        return scope.launch {
            try {
                val reply = request(endpoint, "POST", JSONObject().put("route_version", version).put("fixes", JSONArray(batch)))
                if (reply.optBoolean("accepted")) pendingSamples.removeAll(batch.toSet())
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                // The next batch or the final flush may retry while the evidence is fresh.
            }
        }.also { sampleJob = it }
    }

    private suspend fun flushSamples(waitMs: Long) {
        val scope = sampleScope
        if (waitMs > 0 && scope != null)
            withTimeoutOrNull(waitMs) {
                sampleJob?.join()
                sendSamples(scope)?.join()
            }
        discardSamples()
    }

    private fun discardSamples() {
        sampleJob?.cancel()
        sampleJob = null
        pendingSamples.clear()
        sampleScope = null
    }

    fun owns(value: String)=owner==value && attempt!=null
    private fun id()=requireNotNull(attempt).getString("id")

    suspend fun currentAddress(value: String, version: Long, position: () -> GuidanceMapPosition?, now: () -> Long): JSONObject {
        fun currentPoint(): MapPoint {
            check(owns(value) && finishOutcome == null && version > 0 && attempt?.getLong("route_version") == version)
            val fix = checkNotNull(position())
            check(fix.owner == value && fix.version == version && fix.routeId == attempt?.getString("route_id") && fix.source == "LIVE" &&
                !fix.lastKnown && now() - fix.capturedMs in 0..5000)
            return fix.point
        }
        val point = currentPoint()
        val result = request("/api/v1/places/current-address", "POST",
            JSONObject().put("latitude", point.latitude).put("longitude", point.longitude))
        currentPoint()
        return JSONObject().apply {
            for (key in listOf("road_address", "road_name", "locality"))
                put(key, (result.opt(key) as? String)?.trim().orEmpty())
        }
    }

    suspend fun prepare(value: String,payload: JSONObject): JSONObject {
        require(value.matches(Regex("[a-zA-Z0-9-]{1,80}")))
        val next=if(payload.has("attempt_id")) {
            val id=payload.getString("attempt_id");require(id.matches(Regex("[a-f0-9-]{36}")))
            request("$PATH/$id","GET",null)
        } else request(PATH,"POST",JSONObject().put("request_id",payload.optString("request_id",value))
            .put("search_id",payload.getString("search_id")).put("route_id",payload.getString("route_id")).put("location_source","LIVE"))
        require(next.getString("location_source")=="LIVE" && next.getString("state") !in setOf("ARRIVAL_ESTIMATED","REPLAY_FINISHED","ABORTED"))
        val bundle=request("$PATH/${next.getString("id")}/guidance","GET",null)
        require(bundle.getString("navigation_attempt_id")==next.getString("id") && bundle.getLong("route_version")==next.getLong("route_version"))
        owner=value;attempt=next;finishOutcome=null;finishAttempted=false;reroutes.clear()
        return bundle
    }
    suspend fun matched(value: String,version: Long,fix: JSONObject) {
        require(owns(value) && finishOutcome==null)
        val saved = requireNotNull(attempt)
        val current = if (saved.getLong("route_version")==version) saved else request("$PATH/${id()}","GET",null)
        require(current.getString("id")==id() && current.getLong("route_version")==version)
        attempt = current
        if(current.getString("state")=="NAVIGATING") return
        val result=request("$PATH/${id()}/matched","POST",JSONObject().put("route_version",version).put("fix",fix))
        require(result.getString("id")==id() && result.getLong("route_version")==version && result.getString("state")=="NAVIGATING")
        attempt=result
    }
    suspend fun reroute(value: String,body: JSONObject): JSONObject {
        require(owns(value) && finishOutcome==null)
        val baseVersion = body.getLong("route_version")
        val requestId = body.getString("request_id")
        val latest = request("$PATH/${id()}","GET",null)
        require(latest.getString("id")==id() && latest.getString("state") !in setOf("ARRIVAL_ESTIMATED","REPLAY_FINISHED","ABORTED"))
        if (latest.getLong("route_version") == baseVersion + 1) {
            // An earlier reply was lost or the foreground changed before it could be installed.
            val bundle = JSONObject(request("$PATH/${id()}/guidance","GET",null).toString())
            require(bundle.getLong("route_version")==baseVersion+1 && bundle.getString("navigation_attempt_id")==id())
            bundle.put("route_version",bundle.getLong("stored_route_version"))
            discardSamples()
            attempt = latest
            return JSONObject().put("owner",value).put("request_id",requestId).put("base_search_id",body.getString("search_id"))
                .put("base_route_id",body.getString("route_id")).put("base_route_version",baseVersion).put("bundle",bundle)
        }
        require(latest.getLong("route_version")==baseVersion &&
            latest.getString("search_id")==body.getString("search_id") &&
            latest.getString("route_id")==body.getString("route_id"))
        val wire=reroutes.getOrPut(requestId) { JSONObject().put("request_id",requestId)
            .put("route_version",baseVersion).put("generation",latest.getLong("reroute_generation"))
            .put("fix",body.getJSONObject("fix")).apply {
                if (latest.optBoolean("supports_reroute_course") && body.has("course_deg")) {
                    put("course_deg", body.getInt("course_deg"))
                }
            } }
        flushSamples(500L)
        val result=request("$PATH/${id()}/reroute","POST",wire)
        val next=result.getJSONObject("attempt");val bundle=JSONObject(result.getJSONObject("bundle").toString())
        require(result.getString("request_id")==requestId && next.getString("id")==id() &&
            next.getLong("route_version")==baseVersion+1 && bundle.getLong("route_version")==next.getLong("route_version"))
        // Existing controller validates the stored bundle then advances its own navigation version.
        bundle.put("route_version",bundle.getLong("stored_route_version"))
        discardSamples()
        attempt = next
        return JSONObject().put("owner",value).put("request_id",requestId).put("base_search_id",body.getString("search_id"))
            .put("base_route_id",body.getString("route_id")).put("base_route_version",body.getLong("route_version")).put("bundle",bundle)
    }
    fun chooseFinish(value: String,kind: String?): String {
        require(owns(value))
        if(finishOutcome==null) finishOutcome=if(kind=="ARRIVAL_ESTIMATE") "ARRIVAL_ESTIMATED" else "ABORTED"
        return requireNotNull(finishOutcome)
    }
    suspend fun finish(value: String,fixes: JSONArray?=null): JSONObject = finishMutex.withLock {
        require(owns(value));val outcome=requireNotNull(finishOutcome)
        val saved = requireNotNull(attempt)
        if (saved.getString("state") in setOf("ARRIVAL_ESTIMATED", "REPLAY_FINISHED", "ABORTED")) {
            require(saved.getString("completion_kind")==outcome)
            return@withLock saved
        }
        // Submit a new GPS observation immediately. Reconcile a lost POST response before resending.
        if (finishAttempted || fixes == null) {
            val latest = ended()
            if (latest != null) return@withLock latest
        }
        val wire=JSONObject().put("route_version",requireNotNull(attempt).getLong("route_version")).put("outcome",outcome)
        if(outcome=="ARRIVAL_ESTIMATED") wire.put("fixes",requireNotNull(fixes))
        val latestFix = fixes?.optJSONObject(fixes.length() - 1)
        // Leave time to send the arrival fix within its five-second validity window.
        val waitMs = latestFix?.let { minOf(1200L, it.getLong("observed_at_ms") + 3000L - System.currentTimeMillis()) } ?: 1200L
        flushSamples(waitMs)
        finishAttempted = true
        val result=request("$PATH/${id()}/finish","POST",wire)
        require(result.getString("id")==id() && result.getString("state") in setOf("ARRIVAL_ESTIMATED","REPLAY_FINISHED","ABORTED") && result.getString("completion_kind")==outcome)
        attempt=result;result
    }
    suspend fun ended(): JSONObject? {
        val latest=request("$PATH/${id()}","GET",null)
        if(latest.getString("state") !in setOf("ARRIVAL_ESTIMATED","REPLAY_FINISHED","ABORTED")) return null
        require(latest.getString("completion_kind")==finishOutcome);attempt=latest;return latest
    }
}
