package com.driveup.app

import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** Only two non-sensitive, device-wide settings. A successful reply means the write reached disk. */
internal object NotificationPreferences {
    private val keys = setOf("saved", "level")

    suspend fun read(context: Context, payload: JSONObject): JSONObject = withContext(Dispatchers.IO) {
        synchronized(this@NotificationPreferences) {
            require(payload.keys().asSequence().all { it == "legacy" })
            val prefs = context.getSharedPreferences("trip_notifications", Context.MODE_PRIVATE)
            val missing = keys.filterNot(prefs::contains)
            if (missing.isNotEmpty()) {
                val legacy = payload.getJSONObject("legacy")
                require(legacy.keys().asSequence().toSet() == keys)
                val changes = missing.associateWith { legacy.get(it) as? Boolean ?: error("Invalid notification preference") }
                commit(prefs, changes)
            }
            snapshot(prefs)
        }
    }

    suspend fun write(context: Context, payload: JSONObject): JSONObject = withContext(Dispatchers.IO) {
        synchronized(this@NotificationPreferences) {
            require(payload.keys().asSequence().toSet() == setOf("kind", "enabled"))
            val kind = payload.get("kind") as? String
            require(kind != null && kind in keys)
            val enabled = payload.get("enabled") as? Boolean ?: error("Invalid notification preference")
            val prefs = context.getSharedPreferences("trip_notifications", Context.MODE_PRIVATE)
            check(keys.all(prefs::contains))
            commit(prefs, mapOf(kind to enabled))
            snapshot(prefs)
        }
    }

    private fun snapshot(prefs: SharedPreferences) = JSONObject().apply {
        for (key in keys) put(key, prefs.getBoolean(key, true))
    }

    private fun commit(prefs: SharedPreferences, changes: Map<String, Boolean>) {
        val before = changes.keys.associateWith { if (prefs.contains(it)) prefs.getBoolean(it, true) else null }
        val edit = prefs.edit()
        changes.forEach { (kind, enabled) -> edit.putBoolean(kind, enabled) }
        if (edit.commit()) return
        // commit() also updates the in-memory map on disk failure. Restore the last acknowledged state.
        val rollback = prefs.edit()
        before.forEach { (kind, value) -> if (value == null) rollback.remove(kind) else rollback.putBoolean(kind, value) }
        rollback.commit()
        error("알림 설정을 저장하지 못했어요.")
    }
}
