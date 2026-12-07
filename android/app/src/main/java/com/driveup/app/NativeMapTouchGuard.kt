package com.driveup.app

import org.json.JSONObject

/** Screen rectangles in WebView CSS pixels, never geographic coordinates. */
data class NativeMapOverlay(val x: Float, val y: Float, val width: Float, val height: Float) {
    fun contains(px: Float, py: Float) = px >= x && py >= y && px <= x + width && py <= y + height
}

object NativeMapTouchGuard {
    fun overlays(payload: JSONObject, viewportWidth: Float, viewportHeight: Float): List<NativeMapOverlay> {
        if (!payload.has("blocked")) return emptyList()
        val values = payload.getJSONArray("blocked")
        require(values.length() <= 8)
        return (0 until values.length()).map { index ->
            val value = values.getJSONObject(index)
            require(value.keys().asSequence().toSet() == setOf("x", "y", "width", "height"))
            fun number(key: String): Float {
                val item = value.get(key)
                require(item is Number)
                return item.toFloat().also { require(it.isFinite()) }
            }
            val rect = NativeMapOverlay(number("x"), number("y"), number("width"), number("height"))
            require(rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0)
            require(rect.x + rect.width <= viewportWidth + 2 && rect.y + rect.height <= viewportHeight + 2)
            rect
        }
    }

    fun mapReceives(x: Float, y: Float, bounds: List<Float>, overlays: List<NativeMapOverlay>): Boolean =
        x.isFinite() && y.isFinite() && bounds.size == 4 &&
            x >= bounds[0] && y >= bounds[1] && x <= bounds[0] + bounds[2] && y <= bounds[1] + bounds[3] &&
            overlays.none { it.contains(x, y) }
}
