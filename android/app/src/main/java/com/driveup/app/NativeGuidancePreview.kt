package com.driveup.app

import org.json.JSONObject

/** Debug implementation is loaded by name; release has no navigation diagnostics. */
interface NativeGuidancePreview {
    val routeId: String?
    fun load(text: String): JSONObject
    fun command(action: String, payload: JSONObject): JSONObject
    fun pause()
    fun close()
}
