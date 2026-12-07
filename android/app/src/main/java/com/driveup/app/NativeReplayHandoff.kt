package com.driveup.app

import org.json.JSONObject

/** In-memory handoff only. A late preparation cannot launch an Activity. */
class NativeReplayHandoff {
    private var generation = 0L
    private var pending: Pair<String, String>? = null
    fun invalidate() { generation++; pending = null }
    fun begin(): Long { invalidate(); return generation }
    fun prepare(request: Long, ticket: String, search: String, route: String, version: Long, bundle: JSONObject): Boolean {
        if (request != generation) return false
        require(bundle.getString("search_id") == search && bundle.getString("route_id") == route && bundle.getLong("route_version") == version)
        require(version > 0 && bundle.getString("location_source") == "REPLAY" && bundle.getString("route_source") == "REAL")
        val text = bundle.toString()
        require(text.toByteArray(Charsets.UTF_8).size <= 8 * 1024 * 1024)
        pending = ticket to text
        return true
    }
    fun consume(ticket: String): String? {
        val value = pending ?: return null
        if (value.first != ticket) return null
        invalidate()
        return value.second
    }
}
