package com.driveup.app

import org.json.JSONObject

/** A self-report can refer only to this document's last closed LIVE-only guidance. */
internal class CompletedUseGate {
    private var usedReplay = false
    private var closed: List<String>? = null
    fun reset() { usedReplay = false; closed = null }
    fun replayRequested() { usedReplay = true; closed = null }
    fun closed(snapshot: JSONObject?) {
        if (snapshot == null) return // idempotent close retry, no new grant
        closed = null
        if (usedReplay || snapshot.optString("location_source") != "LIVE" ||
            snapshot.optString("state") != "RUNNING" || snapshot.isNull("progress")) return
        val progress = snapshot.optDouble("progress")
        if (!progress.isFinite() || progress !in 0.0..1.0) return
        val search = snapshot.optString("search_id")
        // REPLAY searches have transient IDs; only persisted search UUIDs are eligible.
        if (runCatching { java.util.UUID.fromString(search).toString() }.getOrNull() != search) return
        closed = listOf(snapshot.getString("token"), search, snapshot.getString("route_id"))
    }
    fun accepts(token: String, search: String, route: String) =
        closed == listOf(token, search, route)
    fun availableFor(token: String) = closed?.first() == token
}
