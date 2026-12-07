package com.driveup.app

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Path
import android.graphics.Paint
import android.graphics.Typeface
import android.location.Location
import android.text.TextPaint
import android.text.TextUtils
import android.util.LruCache
import com.kakao.vectormap.KakaoMap
import com.kakao.vectormap.LatLng
import com.kakao.vectormap.camera.CameraAnimation
import com.kakao.vectormap.camera.CameraPosition
import com.kakao.vectormap.camera.CameraUpdateFactory
import com.kakao.vectormap.label.LabelLayerOptions
import com.kakao.vectormap.label.LabelOptions
import com.kakao.vectormap.label.LabelStyle
import com.kakao.vectormap.label.CompetitionType
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.hypot

data class NativeAcademyPin(val id: String, val point: MapPoint, val name: String, val feeLabel: String)

internal fun useAcademyCallouts(nearby: Boolean, viewportMetres: Float?): Boolean =
    nearby || (viewportMetres != null && viewportMetres > 0f && viewportMetres <= 20_000f)

internal fun academyPinsOverlap(dxDp: Float, dyDp: Float, detailed: Boolean): Boolean =
    if (detailed) abs(dxDp) < 88f && abs(dyDp) < 52f else hypot(dxDp, dyDp) < 34f

data class NativeAcademyFocus(val point: MapPoint, val sequence: Long)
data class NativeAcademyMap(
    val owner: String,
    val pins: List<NativeAcademyPin>,
    val origin: MapPoint?,
    val location: MapPoint?,
    val focus: NativeAcademyFocus?,
    val selected: String?
) {
    private val pinLocations = pins.associate { it.id to it.point }

    fun hasSameArea(other: NativeAcademyMap?) = other != null && owner == other.owner &&
        origin == other.origin && pinLocations == other.pinLocations

    companion object {
        fun parse(json: JSONObject): NativeAcademyMap {
            val items = json.getJSONArray("pins")
            require(items.length() <= 336)
            val pins = (0 until items.length()).map {
                val item = items.getJSONObject(it)
                val id = item.getString("id")
                require(id.matches(Regex("[a-zA-Z0-9_-]{1,80}")))
                NativeAcademyPin(id, requireNotNull(NativeRouteState.point(item.get("point"))),
                    item.optString("name").take(96), item.optString("feeLabel").take(32))
            }
            require(pins.map { it.id }.toSet().size == pins.size)
            val selected = json.optString("selected").takeIf { id -> pins.any { it.id == id } }
            val focus = json.optJSONObject("focus")?.let {
                NativeAcademyFocus(requireNotNull(NativeRouteState.point(it.get("point"))),
                    it.getLong("sequence").also { sequence -> require(sequence > 0) })
            }
            return NativeAcademyMap(json.getString("owner"), pins,
                NativeRouteState.point(json.opt("origin")), NativeRouteState.point(json.opt("location")),
                focus, selected)
        }
    }
}

internal class KakaoAcademyLayer(
    private val map: KakaoMap,
    private val density: Float,
    private val onSelect: (NativeAcademyMap, String) -> Unit,
    private val onCalloutMode: (String, Boolean) -> Unit
) {
    private val manager = checkNotNull(map.labelManager)
    private val schools = checkNotNull(manager.addLayer(LabelLayerOptions.from("driveup-academies")))
    private val current = checkNotNull(manager.addLayer(LabelLayerOptions.from("driveup-academy-location")
        .setCompetitionType(CompetitionType.None).setZOrder(12001)))
    private val clusters = mutableMapOf<String, LatLng>()
    private val clusterStyles = mutableMapOf<Int, LabelStyle>()
    private val pin by lazy { style(null, Color.rgb(36, 85, 175), 13f) }
    private val highlighted by lazy { style(null, Color.rgb(25, 62, 125), 16f) }
    private val myPosition by lazy { currentLocationMarker(density) }
    private data class Bubble(val name: String, val fee: String, val selected: Boolean)
    private val callouts = LruCache<Bubble, LabelStyle>(80)
    private var state: NativeAcademyMap? = null
    private var padding = 0
    private var announcedCallouts: Pair<String, Boolean>? = null

    private data class Cluster(var x: Float, var y: Float, val pins: MutableList<NativeAcademyPin>)

    fun render(next: NativeAcademyMap?, bottomPadding: Int) {
        val targetPadding = if (next == null) 0 else bottomPadding
        if (padding != targetPadding) {
            map.setPadding(0, 0, 0, targetPadding)
            padding = targetPadding
        }
        val previous = state
        if (next == previous) return
        state = next
        if (next == null) {
            announcedCallouts = null
            schools.removeAll()
            current.removeAll()
            clusters.clear()
            return
        }
        if (previous?.location != next.location) {
            current.removeAll()
            next.location?.let {
                current.addLabel(LabelOptions.from("academy-current", it.latLng()).setStyles(myPosition).setClickable(false))
            }
        }
        val changedRegion = !next.hasSameArea(previous)
        val focus = next.focus
        if (focus != null && (previous == null || previous.owner != next.owner || previous.focus?.sequence != focus.sequence)) {
            move(focus.point.latLng(), maxOf(16, map.cameraPosition?.zoomLevel ?: 16))
        } else if (changedRegion) {
            val points = next.pins.map { it.point.latLng() } + listOfNotNull(next.origin?.latLng())
            if (points.isNotEmpty()) {
                val camera = CameraUpdateFactory.fitMapPoints(points.toTypedArray(), (36 * density).toInt(), 14)
                if (previous?.owner == next.owner) {
                    map.moveCamera(camera, CameraAnimation.from(280, false, false))
                } else {
                    map.moveCamera(camera)
                }
            }
        }
        if (changedRegion || previous?.pins != next.pins || previous.selected != next.selected) drawPins()
    }

    fun drawPins() {
        val active = state ?: return
        schools.removeAll()
        clusters.clear()
        val groups = mutableListOf<Cluster>()
        val clusterPins = (map.cameraPosition?.zoomLevel ?: 14) < 16
        val detailed = useAcademyCallouts(active.origin != null, viewportWidthMetres())
        val viewport = map.viewport
        val margin = 150 * density
        for (pin in active.pins) {
            val screen = map.toScreenPoint(pin.point.latLng())
            // Detailed markers contain text. Keep off-screen bitmaps out of the SDK.
            if (detailed && screen != null && viewport != null && !viewport.isEmpty &&
                (screen.x < viewport.left - margin || screen.x > viewport.right + margin ||
                 screen.y < viewport.top - margin || screen.y > viewport.bottom + margin)) continue
            val group = if (clusterPins && screen != null) groups.firstOrNull {
                academyPinsOverlap((it.x - screen.x) / density, (it.y - screen.y) / density, detailed)
            } else null
            if (group == null) groups.add(Cluster(screen?.x?.toFloat() ?: Float.NaN,
                screen?.y?.toFloat() ?: Float.NaN, mutableListOf(pin)))
            else if (screen != null) {
                group.pins.add(pin)
                group.x += (screen.x - group.x) / group.pins.size
                group.y += (screen.y - group.y) / group.pins.size
            }
        }
        groups.forEachIndexed { index, group ->
            val point = group.pins.first().point
            val id: String
            val center: LatLng
            val marker: LabelStyle
            if (group.pins.size == 1) {
                id = group.pins.first().id
                center = point.latLng()
                val school = group.pins.first()
                marker = if (detailed && school.name.isNotBlank()) {
                    val spec = Bubble(school.name, school.feeLabel.ifBlank { "미공시" }, id == active.selected)
                    callouts.get(spec) ?: bubbleStyle(spec).also { callouts.put(spec, it) }
                } else if (id == active.selected) highlighted else pin
            } else {
                id = "cluster:$index"
                center = LatLng.from(group.pins.map { it.point.latitude }.average(),
                    group.pins.map { it.point.longitude }.average())
                clusters[id] = center
                marker = clusterStyles.getOrPut(group.pins.size) {
                    style(group.pins.size, Color.rgb(230, 240, 255), 17f)
                }
            }
            schools.addLabel(LabelOptions.from(id, center).setStyles(marker).setClickable(true)
                .setRank(if (id == active.selected) 2L else 1L))
        }
        val mode = active.owner to detailed
        if (announcedCallouts != mode) {
            announcedCallouts = mode
            onCalloutMode(active.owner, detailed)
        }
    }

    private fun viewportWidthMetres(): Float? {
        val rect = map.viewport ?: return null
        if (rect.width() < 2 || rect.height() < 1) return null
        val left = map.fromScreenPoint(rect.left, rect.centerY()) ?: return null
        val right = map.fromScreenPoint(rect.right - 1, rect.centerY()) ?: return null
        val result = FloatArray(1)
        Location.distanceBetween(left.latitude, left.longitude, right.latitude, right.longitude, result)
        return result[0]
    }

    private fun bubbleStyle(spec: Bubble): LabelStyle {
        val blue = Color.rgb(36, 85, 175)
        val text = if (spec.selected) Color.WHITE else blue
        val namePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = text
            textSize = 12f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            textAlign = Paint.Align.CENTER
        }
        val name = TextUtils.ellipsize(spec.name, namePaint, 128f, TextUtils.TruncateAt.END).toString()
        val feePaint = Paint(namePaint).apply {
            textSize = 14f
            typeface = Typeface.create("sans-serif", Typeface.BOLD)
        }
        val width = maxOf(76f, ceil(maxOf(namePaint.measureText(name), feePaint.measureText(spec.fee))) + 16f)
        val height = 50f
        val image = Bitmap.createBitmap(ceil(width * density).toInt(), ceil(height * density).toInt(), Bitmap.Config.ARGB_8888)
        val canvas = Canvas(image)
        canvas.scale(density, density)
        val mid = width / 2
        val shape = Path().apply {
            moveTo(10f, 1f)
            lineTo(width - 10f, 1f)
            quadTo(width - 1f, 1f, width - 1f, 10f)
            lineTo(width - 1f, 34f)
            quadTo(width - 1f, 43f, width - 10f, 43f)
            lineTo(mid + 6f, 43f)
            lineTo(mid, 49f)
            lineTo(mid - 6f, 43f)
            lineTo(10f, 43f)
            quadTo(1f, 43f, 1f, 34f)
            lineTo(1f, 10f)
            quadTo(1f, 1f, 10f, 1f)
            close()
        }
        val body = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = if (spec.selected) blue else Color.WHITE }
        canvas.drawPath(shape, body)
        body.style = Paint.Style.STROKE
        body.strokeWidth = 1f
        body.color = if (spec.selected) blue else Color.rgb(144, 170, 199)
        canvas.drawPath(shape, body)
        canvas.drawText(name, mid, 14f - (namePaint.ascent() + namePaint.descent()) / 2f, namePaint)
        canvas.drawText(spec.fee, mid, 30f - (feePaint.ascent() + feePaint.descent()) / 2f, feePaint)
        return LabelStyle.from(image).setApplyDpScale(false).setAnchorPoint(0.5f, 1f)
    }

    fun select(layerId: String, id: String): Boolean {
        val active = state ?: return false
        if (layerId != schools.layerId) return false
        val center = clusters[id]
        if (center != null) move(center, minOf(16, (map.cameraPosition?.zoomLevel ?: 14) + 2))
        else if (active.pins.any { it.id == id }) onSelect(active, id)
        return true
    }

    private fun move(point: LatLng, zoom: Int) {
        val camera = CameraPosition.from(CameraPosition.Builder().setPosition(point).setZoomLevel(zoom))
        map.moveCamera(CameraUpdateFactory.newCameraPosition(camera), CameraAnimation.from(300, false, false))
    }

    private fun style(count: Int?, color: Int, radius: Float): LabelStyle {
        val side = ((radius + 2) * 2).toInt()
        val image = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(image)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val center = side / 2f
        paint.color = color
        canvas.drawCircle(center, center, radius, paint)
        paint.color = if (count == null) Color.WHITE else Color.rgb(98, 147, 223)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 2f
        canvas.drawCircle(center, center, radius - 1f, paint)
        if (count != null) {
            paint.style = Paint.Style.FILL
            paint.color = Color.rgb(25, 62, 125)
            paint.typeface = Typeface.DEFAULT_BOLD
            paint.textSize = if (count < 100) 13f else 11f
            paint.textAlign = Paint.Align.CENTER
            canvas.drawText(count.toString(), center, center - (paint.ascent() + paint.descent()) / 2f, paint)
        }
        return LabelStyle.from(image).setApplyDpScale(true)
    }

    private fun MapPoint.latLng() = LatLng.from(latitude, longitude)
}
