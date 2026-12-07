package com.driveup.app

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PointF
import android.os.SystemClock
import android.view.MotionEvent
import com.kakao.vectormap.KakaoMap
import com.kakao.vectormap.LatLng
import com.kakao.vectormap.camera.CameraUpdateFactory
import com.kakao.vectormap.camera.CameraPosition
import com.kakao.vectormap.camera.CameraAnimation
import com.kakao.vectormap.route.*
import com.kakao.vectormap.label.TransformMethod
import com.kakao.vectormap.shape.DimScreenCover
import kotlin.math.abs
import kotlin.math.roundToInt
import com.kakao.vectormap.label.LabelStyle
import com.kakao.vectormap.label.LabelOptions
import com.kakao.vectormap.label.Label

/** Owned by a single MapView lifecycle; never reads keys or calls Directions. */
class KakaoRouteRenderer(
    private val map: KakaoMap,
    private val density: Float = 1f,
    private val onRouteSelected: (NativeRouteState, String) -> Unit = { _, _ -> }
) {
    private val touchRadius = 20f * density
    private val layer = checkNotNull(map.routeLineManager).addLayer("driveup-routes", 10001)
    private val labels = checkNotNull(checkNotNull(map.labelManager).addLayer(com.kakao.vectormap.label.LabelLayerOptions.from("driveup-endpoints")))
    private val destinationLabels = checkNotNull(checkNotNull(map.labelManager).addLayer(
        com.kakao.vectormap.label.LabelLayerOptions.from("driveup-destination")
            .setCompetitionType(com.kakao.vectormap.label.CompetitionType.None).setZOrder(12003)))
    private val positionLabels = checkNotNull(checkNotNull(map.labelManager).addLayer(
        com.kakao.vectormap.label.LabelLayerOptions.from("driveup-position").setZOrder(12004)))
    private val turnLabels = checkNotNull(checkNotNull(map.labelManager).addLayer(
        com.kakao.vectormap.label.LabelLayerOptions.from("driveup-next-turn")
            .setCompetitionType(com.kakao.vectormap.label.CompetitionType.None).setZOrder(12001)))
    private var shownTurn: MapPoint? = null
    private val turnStyle by lazy {
        val image = Bitmap.createBitmap(20, 20, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(image)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(29, 65, 125) }
        canvas.drawCircle(10f, 10f, 9f, paint)
        paint.color = Color.WHITE
        canvas.drawCircle(10f, 10f, 7.5f, paint)
        paint.color = guidanceBlue
        canvas.drawCircle(10f, 10f, 4.5f, paint)
        LabelStyle.from(image).setApplyDpScale(true).setAnchorPoint(.5f, .5f)
    }
    private var savedBuildingHeight: Float? = null
    private val incidentLabels = checkNotNull(checkNotNull(map.labelManager).addLayer(
        com.kakao.vectormap.label.LabelLayerOptions.from("driveup-route-incidents")
            .setCompetitionType(com.kakao.vectormap.label.CompetitionType.None).setZOrder(12002)))
    private var positionSnapshot: GuidanceMapPosition? = null
    private var livePositionLabel: Label? = null
    private val vehicleArrow by lazy { markerStyle(0, Color.rgb(255, 210, 63), sizeMultiplier = 2) }
    private val lastVehicleArrow by lazy { markerStyle(0, Color.rgb(157, 167, 178), sizeMultiplier = 2) }
    private var showingLastKnownPosition: Boolean? = null
    private var lastVehicleHeading: Double? = null

    private val incidentStyles = mutableMapOf<String, LabelStyle>()
    private val hotspotStyles = mutableMapOf<Int, LabelStyle>()
    private var snapshot = NativeRouteState()
    private var startMarker: Label? = null
    private var compassHeading: Double? = null
    private var compassReadAt = 0L
    private var navigation = false
    private var cameraBearing: Double? = null
    private var cameraAnchor: MapPoint? = null
    private var cameraTickAt = 0L
    private var cameraStarted = false
    private var livePadding = LiveGuidancePadding()
    private var comparisonPadding: Int? = null
    private var mapTouched = false
    private var followAfter = 0L
    private var markerAngle: Double? = null
    private var markerStyleKey: Pair<Int, Int>? = null
    private val arrowStyles = mutableMapOf<Triple<Int, Int, Boolean>, LabelStyle>()
    private val homeStyles = mutableMapOf<Int?, LabelStyle>()
    private var finishMarker: Label? = null
    private var finishFrame = 0
    private val finishFrameCount = 24
    private val finishStyles = mutableMapOf<Pair<Boolean, Int>, Array<LabelStyle?>>()
    private data class Stroke(val width: Float, val color: Int, val edgeWidth: Float, val edgeColor: Int)
    private val stylesCache = mutableMapOf<Stroke, RouteLineStylesSet>()
    private val trafficStylesCache = mutableMapOf<Pair<Boolean, Int?>, RouteLineStylesSet>()
    private val guidanceBlue = Color.rgb(36, 85, 175)
    private val routeWidthScale: Float get() = if (navigation) 2f else 1f
    private var renderedNavigation = false
    private val routeLines = mutableMapOf<String,RouteLine>()
    private var academyLayer: KakaoAcademyLayer? = null

    init {
        map.setOnMapClickListener { _, position, point, _ ->
            if (snapshot.selectable) selectAt(position, point)
        }
        map.setOnCameraMoveEndListener { _, _, _ ->
            refreshStartMarker()
            academyLayer?.drawPins()
        }
        map.setOnViewportChangeListener { _, _ -> academyLayer?.drawPins() }
        map.setOnLabelClickListener { _, labelLayer, label ->
            academyLayer?.select(labelLayer.layerId, label.labelId) == true
        }
    }

    fun renderAcademies(
        academy: NativeAcademyMap?,
        bottomPadding: Int,
        onSelect: (NativeAcademyMap, String) -> Unit,
        onCalloutMode: (String, Boolean) -> Unit
    ) {
        if (academy != null && academyLayer == null)
            academyLayer = KakaoAcademyLayer(map, density, onSelect, onCalloutMode)
        academyLayer?.render(academy, bottomPadding)
    }

    private fun selectAt(latLng: LatLng, point: PointF) {
        val edgeA = map.fromScreenPoint((point.x - touchRadius).toInt(), (point.y - touchRadius).toInt())
        val edgeB = map.fromScreenPoint((point.x + touchRadius).toInt(), (point.y + touchRadius).toInt())
        val corners = listOfNotNull(edgeA, edgeB)
        val latLimit = corners.maxOfOrNull { kotlin.math.abs(it.latitude - latLng.latitude) } ?: Double.POSITIVE_INFINITY
        val lngLimit = corners.maxOfOrNull { kotlin.math.abs(it.longitude - latLng.longitude) } ?: Double.POSITIVE_INFINITY
        var best: String? = null
        var nearest = touchRadius * touchRadius
        for (route in snapshot.visibleRoutes.sortedByDescending { routePriority(it.id) }) {
            for (i in 1 until route.geometry.size) {
                val a = route.geometry[i - 1]
                val b = route.geometry[i]
                if (latLng.latitude < minOf(a.latitude, b.latitude) - latLimit ||
                    latLng.latitude > maxOf(a.latitude, b.latitude) + latLimit ||
                    latLng.longitude < minOf(a.longitude, b.longitude) - lngLimit ||
                    latLng.longitude > maxOf(a.longitude, b.longitude) + lngLimit) continue
                val start = map.toScreenPoint(LatLng.from(a.latitude, a.longitude)) ?: continue
                val end = map.toScreenPoint(LatLng.from(b.latitude, b.longitude)) ?: continue
                val dx = (end.x - start.x).toFloat()
                val dy = (end.y - start.y).toFloat()
                val lengthSquared = dx * dx + dy * dy
                val t = if (lengthSquared == 0f) 0f else
                    (((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared).coerceIn(0f, 1f)
                val x = point.x - start.x - dx * t
                val y = point.y - start.y - dy * t
                val distance = x * x + y * y
                if (distance < nearest) {
                    nearest = distance
                    best = route.id
                }
            }
        }
        best?.let { onRouteSelected(snapshot, it) }
    }

    private fun routePriority(id: String) = when (id) {
        snapshot.selectedRouteId.takeUnless { snapshot.showAllRoutes } -> 1
        else -> 0
    }
    private var traveledLine: RouteLine? = null
    fun render(state: NativeRouteState, fitCamera: Boolean = true) {
        if (state == snapshot) {
            if (renderedNavigation != navigation) drawRouteLines(state)
            return
        }
        val keepCamera = state.keepsComparisonCamera(snapshot) ||
            (state.focusDestination && snapshot.focusDestination && state.owner == snapshot.owner &&
                state.destination == snapshot.destination)
        val sameNavigation = navigation && snapshot.owner.isNotEmpty() && snapshot.owner == state.owner
        if (!sameNavigation && (snapshot.origin != state.origin || !state.originFromDevice)) compassHeading = null
        if (!sameNavigation) resetLiveCamera()
        if (!sameNavigation || positionSnapshot?.source != "LIVE") {
            positionLabels.removeAll(); livePositionLabel = null; positionSnapshot = null
        } else if (snapshot.guidanceVersion != state.guidanceVersion || snapshot.selectedRouteId != state.selectedRouteId) {
            // Only the vehicle pose is continuous across a route replacement.
            liveMotion.clearProgress()
            positionSnapshot = positionSnapshot?.copy(progress = null, routeHeading = null, lastKnown = true, upcomingTurn = null)
        }
        if (!sameNavigation || snapshot.selectedRouteId != state.selectedRouteId || snapshot.guidanceVersion != state.guidanceVersion)
            showTurn(null)
        snapshot = state
        labels.removeAll()
        destinationLabels.removeAll()
        startMarker = null
        finishMarker = null
        markerStyleKey = null
        drawRouteLines(state)
        state.destination?.let { point ->
            finishMarker = destinationLabels.addLabel(
                LabelOptions.from("도착", LatLng.from(point.latitude, point.longitude))
                    .setStyles(finishStyle(finishFrame))
            )
        }
        if (fitCamera && !navigation && !keepCamera)
            fit(selectedOnly = state.routes.none { it.presentation != null })
        refreshStartMarker()
    }

    private fun drawRouteLines(state: NativeRouteState) {
        layer.removeAll()
        incidentLabels.removeAll()
        routeLines.clear()
        traveledLine = null
        renderedNavigation = navigation
        lastLiveProgress = null
        // Put the selected layer last without changing provider point order.
        state.visibleRoutes.sortedBy { routePriority(it.id) }.forEach { route ->
            val selected = !state.showAllRoutes && route.id == state.selectedRouteId
            val color = if (navigation) guidanceBlue else route.presentation?.let { Color.parseColor(it.color) } ?: when {
                selected -> guidanceBlue
                route.id == state.fastestRouteId -> Color.rgb(86,103,120)
                else -> if (state.routes.indexOf(route) % 2 == 0) Color.rgb(103,127,165) else Color.rgb(133,152,189)
            }
            val dimmed = route.presentation != null && !state.showAllRoutes && state.selectedRouteId != null && !selected
            val width = if (route.presentation != null) { if (dimmed) 3f else 8f } else if(selected) 12f else 6f
            val edgeWidth = if (route.presentation != null) 1f else 2f
            val visibleColor = if (dimmed) Color.argb(97, Color.red(color), Color.green(color), Color.blue(color)) else color
            val edgeColor = if (dimmed) Color.argb(140, 255, 255, 255) else Color.WHITE
            val stroke = Stroke(width * routeWidthScale, visibleColor, edgeWidth * routeWidthScale, edgeColor)
            val styles = stylesCache.getOrPut(stroke) {
                RouteLineStylesSet.from(RouteLineStyles.from(RouteLineStyle.from(stroke.width, stroke.color, stroke.edgeWidth, stroke.edgeColor)))
            }
            val points = route.geometry.map { LatLng.from(it.latitude,it.longitude) }
            val traffic = route.traffic
            val options = if (selected && state.source == "REAL" && traffic != null) {
                trafficLine(route.id, points, traffic, route.presentation?.let { color })
            } else {
                val segment = RouteLineSegment.from(points, styles.getStyles(0))
                RouteLineOptions.from(route.id, segment).setStylesSet(styles)
            }
            routeLines[route.id] = layer.addRouteLine(options.setZOrder(if(selected) 30 else 10))
            if (!navigation) {
                route.hotspots.forEachIndexed { index, point ->
                    val position = LatLng.from(point.latitude, point.longitude)
                    val style = hotspotStyles.getOrPut(color) { hotspotMarker(color) }
                    incidentLabels.addLabel(LabelOptions.from("hotspot-${route.id}-$index", position)
                        .setStyles(style).setClickable(false).setRank(3L))
                }
                route.incidents.forEachIndexed { index, incident ->
                    val position = LatLng.from(incident.point.latitude, incident.point.longitude)
                    val style = incidentStyles.getOrPut(incident.kind) {
                        incidentMarker(incident.kind == "accident")
                    }
                    incidentLabels.addLabel(LabelOptions.from("incident-${route.id}-$index", position)
                        .setStyles(style).setClickable(false).setRank(4L))
                }
            }
        }
    }

    fun setNavigationStyle(active: Boolean, night: Boolean) {
        if (navigation != active) {
            navigation = active
            resetLiveCamera()
            if (active) {
                startMarker?.remove()
                startMarker = null
            } else {
                showTurn(null)
                applyLivePadding(LiveGuidancePadding())
                refreshStartMarker()
            }
        }
        if (active && night && savedBuildingHeight == null) {
            savedBuildingHeight = map.buildingHeightScale
            map.setBuildingHeightScale(.18f)
            map.setPoiVisible(false)
        } else if (!active || !night) {
            savedBuildingHeight?.let {
                map.setBuildingHeightScale(it)
                map.setPoiVisible(true)
                savedBuildingHeight = null
            }
        }
        map.dimScreenManager?.dimScreenLayer?.apply {
            if (active && night) {
                setDimScreenCover(DimScreenCover.Map)
                setColor(Color.argb(162, 17, 27, 45))
            }
            setVisible(active && night)
        }
    }

    fun setDeviceHeading(heading: Double?) {
        compassHeading = heading
        compassReadAt = SystemClock.elapsedRealtime()
        if (!navigation) refreshStartMarker()
    }

    fun onMapTouch(action: Int) {
        if (!navigation) return
        when (action) {
            MotionEvent.ACTION_DOWN -> mapTouched = true
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                mapTouched = false
                cameraAnchor = null
                followAfter = SystemClock.elapsedRealtime() + 3500
            }
        }
    }

    private val liveMotion = LivePositionInterpolator()
    private var displayedLivePoint: MapPoint? = null

    private fun resetLiveCamera() {
        liveMotion.reset()
        displayedLivePoint = null
        markerAngle = null
        cameraBearing = null
        cameraAnchor = null
        cameraStarted = false
        cameraTickAt = 0L
        lastVehicleHeading = null
        mapTouched = false
        followAfter = 0L
    }

    fun setComparisonPadding(covered: Int?) {
        if (covered == comparisonPadding) return
        comparisonPadding = covered
        applyComparisonPadding()
    }

    private fun applyComparisonPadding() {
        val covered = comparisonPadding
        val framing = if (covered == null) LiveGuidancePadding()
            else comparisonMapPadding(map.viewport.height(), covered, map.mapDpScale, density)
        applyLivePadding(framing)
    }

    private fun applyLivePadding(next: LiveGuidancePadding): Boolean {
        if (next == livePadding) return false
        map.setPadding(0, next.top, 0, next.bottom)
        livePadding = next
        return true
    }

    /** Camera and position marker consume pose only. Route matching still owns progress and reroutes. */
    internal fun updateLiveCamera(now: Long, framing: LiveGuidancePadding): Pair<Int?, Boolean> {
        val fix = positionSnapshot?.takeIf { navigation && it.source == "LIVE" } ?: return null to false
        val compass = compassHeading?.takeIf { now - compassReadAt in 0..1200 }
        val freshFix = !fix.lastKnown && now - fix.capturedMs in 0..5000
        val gpsHeading = fix.heading?.takeIf { freshFix }
        val routeHeading = fix.routeHeading?.takeIf { freshFix }
        val camera = map.cameraPosition
        val displayedBearing = normalizeHeading(-Math.toDegrees(camera?.rotationAngle ?: 0.0))
        val seconds = if (cameraTickAt == 0L) 0.0 else (now - cameraTickAt).coerceIn(0L, 100L) / 1000.0
        cameraTickAt = now
        val previousBearing = cameraBearing ?: displayedBearing
        val nextBearing = navigationCameraHeading(routeHeading, gpsHeading, previousBearing, cameraStarted, seconds)
        val following = !mapTouched && now >= followAfter
        if (freshFix || displayedLivePoint == null) liveMotion.offer(fix.point, fix.capturedMs, now, fix.progress)
        val point = liveMotion.position(now)
        if (point != null && point != displayedLivePoint) {
            livePositionLabel?.moveTo(LatLng.from(point.latitude, point.longitude), 0)
            displayedLivePoint = point
        }
        if (!following) cameraBearing = displayedBearing
        if (freshFix && following) {
            val previousAnchor = cameraAnchor
            val anchor = displayedLivePoint ?: fix.point
            val moved = previousAnchor == null ||
                abs(anchor.latitude - previousAnchor.latitude) + abs(anchor.longitude - previousAnchor.longitude) > 0.00000016
            val turned = abs(shortestHeadingTurn(displayedBearing, nextBearing)) >= 0.08
            val framingChanged = applyLivePadding(framing)
            // Keep the integrated angle even when this frame is too small for an SDK update.
            cameraBearing = nextBearing
            if (!cameraStarted || framingChanged || moved || turned) {
                val zoom = if (cameraStarted) camera?.zoomLevel ?: 17 else 17
                val pose = CameraPosition.from(CameraPosition.Builder()
                    .setPosition(LatLng.from(anchor.latitude, anchor.longitude))
                    .setZoomLevel(zoom)
                    .setTiltAngle(Math.toRadians(55.0))
                    .setRotationAngle(replayMapRotation(nextBearing)))
                // Submit intermediate poses directly. A new SDK animation per GPS fix
                // would jump or spin when the heading crosses the 0°/360° boundary.
                map.moveCamera(CameraUpdateFactory.newCameraPosition(pose))
                cameraAnchor = anchor
                cameraStarted = true
            }
            liveMotion.progress(now)?.let { progress ->
                if (lastLiveProgress != progress) {
                    routeLines[fix.routeId]?.let { showTraveled(it, fix.routeId, progress) }
                    lastLiveProgress = progress
                }
            }
        }
        lastVehicleHeading = navigationArrowHeading(gpsHeading, routeHeading, lastVehicleHeading)
        livePositionLabel?.let { label ->
            val lastKnown = !freshFix
            if (lastKnown != showingLastKnownPosition) {
                label.setStyles(if (lastKnown) lastVehicleArrow else vehicleArrow)
                showingLastKnownPosition = lastKnown
            }
            // AbsoluteRotation accounts for the map's rotation in the SDK.
            val heading = lastVehicleHeading ?: displayedBearing
            val angle = markerAngle?.let { smoothMapHeading(it, heading, seconds) } ?: heading
            if (markerAngle != angle) {
                label.rotateTo(Math.toRadians(shortestHeadingTurn(0.0, angle)).toFloat())
                markerAngle = angle
            }
        }
        return (gpsHeading ?: compass)?.roundToInt()?.rem(360) to (gpsHeading == null && compass != null)
    }

    private fun refreshStartMarker() {
        if (navigation) return
        val origin = snapshot.origin ?: return
        val focused = snapshot.selectedRouteId.takeUnless { snapshot.showAllRoutes }
        val chosen = snapshot.routes.firstOrNull { it.id == focused }
        val route = chosen ?: snapshot.routes.firstOrNull { it.id == snapshot.fastestRouteId }
        val first = route?.geometry?.firstOrNull() ?: origin
        val next = route?.geometry?.firstOrNull { it != first } ?: snapshot.destination
        val start = LatLng.from(origin.latitude, origin.longitude)
        val deviceBearing = compassHeading ?: snapshot.originHeading
        val angle = deviceBearing ?: next?.takeUnless { snapshot.homeLocation }?.let { target ->
            val a = Math.toRadians(first.latitude)
            val b = Math.toRadians(target.latitude)
            val longitude = Math.toRadians(target.longitude - first.longitude)
            Math.toDegrees(kotlin.math.atan2(
                kotlin.math.sin(longitude) * kotlin.math.cos(b),
                kotlin.math.cos(a) * kotlin.math.sin(b) - kotlin.math.sin(a) * kotlin.math.cos(b) * kotlin.math.cos(longitude)
            ))
        } ?: 0.0
        val radians = Math.toRadians(angle)
        val ahead = LatLng.from(origin.latitude + kotlin.math.cos(radians) * 0.0008,
            origin.longitude + kotlin.math.sin(radians) * 0.0008 / kotlin.math.cos(Math.toRadians(origin.latitude)).coerceAtLeast(0.1))
        val a = map.toScreenPoint(start)
        val b = map.toScreenPoint(ahead)
        val projected = if (a != null && b != null && a != b) Math.toDegrees(kotlin.math.atan2((b.x - a.x).toDouble(), (a.y - b.y).toDouble())) else angle
        val upright = ((Math.round(projected / 5.0).toInt() * 5) % 360 + 360) % 360
        val color = chosen?.presentation?.color?.let(Color::parseColor) ?: Color.rgb(255, 210, 63)
        val heading = upright.takeUnless { snapshot.homeLocation && deviceBearing == null }
        val key = (heading ?: -1) to color
        if (key == markerStyleKey && startMarker != null) return
        markerStyleKey = key
        val style = if (snapshot.homeLocation) {
            homeStyles.getOrPut(heading) { currentLocationMarker(density, heading) }
        } else {
            val emphasized = snapshot.usesComparisonEndpoints
            arrowStyles.getOrPut(Triple(upright, color, emphasized)) {
                markerStyle(upright, color, sizeMultiplier = if (emphasized) 2 else 1, routeEndpoint = emphasized)
            }
        }
        val marker = startMarker
        if (marker == null) startMarker = labels.addLabel(LabelOptions.from("출발", start).setStyles(style))
        else marker.setStyles(style)
    }

    fun animateFinish(elapsedMs: Long) {
        val marker = finishMarker ?: return
        val frame = ((elapsedMs % 1800L) * finishFrameCount / 1800L).toInt()
        if (frame == finishFrame) return
        marker.setStyles(finishStyle(frame))
        finishFrame = frame
    }

    private fun finishStyle(frame: Int): LabelStyle {
        val comparison = snapshot.usesComparisonEndpoints
        val pinShape = snapshot.focusDestination || comparison
        val sizeMultiplier = if (navigation || pinShape) DESTINATION_PIN_SCALE else 1
        val frames = finishStyles.getOrPut(pinShape to sizeMultiplier) { arrayOfNulls(finishFrameCount) }
        val phase = 2.0 * Math.PI * frame / finishFrameCount
        return frames[frame] ?: markerStyle(
            null, Color.WHITE, kotlin.math.sin(phase).toFloat(),
            sizeMultiplier = sizeMultiplier, routeEndpoint = pinShape
        ).also { frames[frame] = it }
    }

    private val directionArrow = Path().apply {
        moveTo(0f, -10f)
        lineTo(8f, 7f)
        lineTo(0f, 3f)
        lineTo(-8f, 7f)
        close()
    }

    private fun markerStyle(
        angle: Int?, color: Int, wave: Float = 0f, sizeMultiplier: Int = 1,
        routeEndpoint: Boolean = false
    ): LabelStyle {
        if (routeEndpoint) return previewEndpointStyle(angle, color, wave, sizeMultiplier)
        val size = 48 * sizeMultiplier
        val image = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(image)
        canvas.translate(size / 2f, size / 2f)
        canvas.scale(2f * sizeMultiplier, 2f * sizeMultiplier)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val dark = Color.rgb(32, 39, 51)
        paint.strokeJoin = Paint.Join.ROUND
        paint.strokeCap = Paint.Cap.ROUND
        if (angle != null) {
            canvas.rotate(angle.toFloat())
            paint.color = color
            canvas.drawPath(directionArrow, paint)
            paint.color = dark
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 1.25f
            canvas.drawPath(directionArrow, paint)
        } else {
            paint.color = dark
            paint.strokeWidth = 2f
            canvas.drawLine(0f, 5f, 0f, -10f, paint)
            // Only the cloth moves. The circle stays on the actual destination coordinate.
            canvas.save()
            canvas.skew(0f, 0.10f * wave)
            canvas.scale(1f - 0.08f * kotlin.math.abs(wave), 1f)
            paint.color = Color.WHITE
            canvas.drawRect(0f, -10f, 11f, 0f, paint)
            paint.color = dark
            for (row in 0..1) for (column in 0..3) if ((row + column) % 2 == 0) {
                val x = column * 2.75f
                val y = -10f + row * 5f
                canvas.drawRect(x, y, x + 2.75f, y + 5f, paint)
            }
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 1.2f
            canvas.drawRect(0f, -10f, 11f, 0f, paint)
            canvas.restore()
            paint.style = Paint.Style.FILL
            paint.color = Color.WHITE
            canvas.drawCircle(0f, 8f, 3.8f, paint)
            paint.color = dark
            canvas.drawCircle(0f, 8f, 2.6f, paint)
        }
        return LabelStyle.from(image).setApplyDpScale(true)
            .setAnchorPoint(0.5f, if (angle == null) 40f / 48f else 0.5f)
    }

    private fun previewEndpointStyle(angle: Int?, color: Int, wave: Float, sizeMultiplier: Int): LabelStyle {
        val isArrival = angle == null
        val width = (if (isArrival) 36 else 34) * sizeMultiplier
        val height = (if (isArrival) DESTINATION_PIN_HEIGHT else 34) * sizeMultiplier
        val image = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(image).apply {
            translate(width / 2f, if (isArrival) 19.5f * sizeMultiplier else height / 2f)
            scale(width / 24f, width / 24f)
        }
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        if (angle != null) {
            paint.color = Color.rgb(48, 73, 106)
            canvas.drawCircle(0f, 0f, 11.1f, paint)
            paint.color = Color.WHITE
            canvas.drawCircle(0f, 0f, 10.05f, paint)
            canvas.rotate(angle.toFloat())
            canvas.scale(.74f, .74f)
            paint.color = color
            canvas.drawPath(directionArrow, paint)
            paint.color = Color.rgb(32, 39, 51)
            paint.strokeWidth = 1.3f
            paint.style = Paint.Style.STROKE
            canvas.drawPath(directionArrow, paint)
        } else {
            val pinColor = Color.rgb(37, 78, 140)
            val pin = destinationPinPath()
            paint.color = pinColor
            canvas.drawPath(pin, paint)
            paint.color = Color.WHITE
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 1.35f
            canvas.drawPath(pin, paint)
            paint.style = Paint.Style.FILL
            canvas.translate(-3.6f, -.5f)
            canvas.scale(.72f, .72f)
            paint.strokeWidth = 2f
            canvas.drawLine(0f, 5f, 0f, -10f, paint)
            canvas.skew(0f, .10f * wave)
            canvas.scale(1f - .08f * kotlin.math.abs(wave), 1f)
            canvas.drawRect(0f, -10f, 11f, 0f, paint)
            paint.color = pinColor
            for (row in 0..1) for (column in 0..3) if ((row + column) % 2 == 0) {
                val x = column * 2.75f
                val y = -10f + row * 5f
                canvas.drawRect(x, y, x + 2.75f, y + 5f, paint)
            }
        }
        return LabelStyle.from(image).setApplyDpScale(true)
            .setAnchorPoint(.5f, if (isArrival) 26.5f / 28f else .5f)
    }

    private fun trafficLine(id: String, points: List<LatLng>, traffic: List<MapTrafficSegment>, outline: Int?): RouteLineOptions {
        val styles = trafficStylesCache.getOrPut(navigation to outline) {
            val width = (if (outline == null) 12f else 6f) * routeWidthScale
            val edgeWidth = (if (outline == null) 2f else 1f) * routeWidthScale
            val unknown = if (navigation) guidanceBlue else Color.rgb(104, 119, 138)
            val colors = listOf(unknown, Color.rgb(22, 131, 61), Color.rgb(228, 172, 20), Color.rgb(212, 58, 56))
            RouteLineStylesSet.from(colors.map { color ->
                RouteLineStyles.from(RouteLineStyle.from(width, color, edgeWidth, outline ?: Color.WHITE))
            })
        }
        val segments = mutableListOf<RouteLineSegment>()
        fun add(start: Int, end: Int, style: Int) {
            if (end <= start) return
            val part = points.subList(start, end + 1)
            if (part.any { it != part.first() }) {
                segments.add(RouteLineSegment.from(part, styles.getStyles(style)))
            }
        }
        var previousEnd = 0
        for (span in traffic) {
            add(previousEnd, span.start, 0)
            val style = when (span.level) {
                "clear" -> 1
                "slow" -> 2
                "heavy" -> 3
                else -> 0
            }
            add(span.start, span.end, style)
            previousEnd = span.end
        }
        add(previousEnd, points.lastIndex, 0)
        return RouteLineOptions.from(id, segments).setStylesSet(styles)
    }
    private var lastLiveProgress: Double? = null

    private fun showTraveled(selected: RouteLine, routeId: String, progress: Double) {
        if (traveledLine == null) {
            val route = snapshot.routes.first { it.id == routeId }
            val trailColor = if (navigation) Color.argb(165, 36, 85, 175) else Color.argb(100, 125, 136, 146)
            val styles = RouteLineStylesSet.from(RouteLineStyles.from(
                RouteLineStyle.from(8f * routeWidthScale, trailColor, routeWidthScale, Color.argb(70, 255, 255, 255))
            ))
            val segment = RouteLineSegment.from(route.geometry.map { LatLng.from(it.latitude,it.longitude) }).setStyles(styles.getStyles(0))
            traveledLine = layer.addRouteLine(RouteLineOptions.from("driveup-traveled",segment).setStylesSet(styles).setZOrder(1))
        }
        // Keep a faint trail where the active route has already been driven.
        selected.setProgress(progress.toFloat())
    }

    fun follow(pose: NativeMapFollow) {
        routeLines[pose.routeId]?.let { showTraveled(it, pose.routeId, pose.progress) }
        val previous = map.cameraPosition?.rotationAngle ?: 0.0
        val heading = if (pose.headingUp) pose.heading else 0.0
        val rotation = replayMapRotation(heading)
        val camera = CameraPosition.from(CameraPosition.Builder()
            .setPosition(LatLng.from(pose.position.latitude, pose.position.longitude))
            .setZoomLevel(pose.zoom).setTiltAngle(Math.toRadians(35.0))
            .setRotationAngle(rotation))
        // Replace the previous short transition; never queue old playback positions.
        val duration = if (kotlin.math.abs(replayMapTurn(heading, previous)) > Math.toRadians(12.0)) 320 else 100
        val update = CameraUpdateFactory.newCameraPosition(camera)
        if (kotlin.math.abs(rotation-previous) > Math.PI) {
            // Crossing north must never interpolate the long 358-degree arc.
            map.moveCamera(update)
        } else map.moveCamera(update, CameraAnimation.from(duration, false, false))
    }
    fun followStatus(pose: NativeMapFollow): NativeMapFollowReadback {
        val camera = map.cameraPosition ?: return NativeMapFollowReadback(-1,-1.0,-1.0)
        val lat = Math.toRadians(camera.position.latitude - pose.position.latitude)
        val lng = Math.toRadians(camera.position.longitude - pose.position.longitude) * kotlin.math.cos(Math.toRadians(pose.position.latitude))
        val heading = Math.toRadians(pose.heading)
        val ahead = LatLng.from(pose.position.latitude + Math.toDegrees(kotlin.math.cos(heading)*30/6371000),
            pose.position.longitude + Math.toDegrees(kotlin.math.sin(heading)*30/(6371000*kotlin.math.cos(Math.toRadians(pose.position.latitude)))))
        val center = map.toScreenPoint(LatLng.from(pose.position.latitude,pose.position.longitude))
        val forward = map.toScreenPoint(ahead)
        val angleError = if (pose.headingUp && center != null && forward != null)
            kotlin.math.abs(Math.toDegrees(kotlin.math.atan2((forward.x-center.x).toDouble(), (center.y-forward.y).toDouble()))) else -1.0
        val progress = routeLines[pose.routeId]?.progress?.toDouble() ?: 0.0
        return NativeMapFollowReadback(camera.zoomLevel, 6371000 * kotlin.math.sqrt(lat * lat + lng * lng), angleError,
            progress, traveledLine != null && progress > 0, layer.routeLineCount)
    }
    fun renderPosition(value: GuidanceMapPosition?) {
        // Compose can deliver the previous route's pose while its new geometry is being rendered.
        if (value != null && !positionMatchesMap(value, snapshot) &&
            !(navigation && vehicleDuringRouteChange(value, snapshot))) return
        val next = value
        showTurn(next?.takeIf { navigation && it.source == "LIVE" && !it.lastKnown && it.progress != null }?.upcomingTurn)
        val previous = positionSnapshot
        if (next == previous) return
        positionSnapshot = next
        if (next?.source == "LIVE") {
            val point = LatLng.from(next.point.latitude, next.point.longitude)
            val style = if (next.lastKnown) lastVehicleArrow else vehicleArrow
            val label = livePositionLabel
            if (label == null) {
                positionLabels.removeAll()
                val shown = displayedLivePoint?.let { LatLng.from(it.latitude, it.longitude) } ?: point
                livePositionLabel = positionLabels.addLabel(LabelOptions.from("driveup-position", shown)
                    .setTransform(TransformMethod.AbsoluteRotation).setStyles(style))
                markerAngle?.let { livePositionLabel?.rotateTo(Math.toRadians(shortestHeadingTurn(0.0, it)).toFloat()) }
                showingLastKnownPosition = next.lastKnown
            } else {
                if (showingLastKnownPosition != next.lastKnown) {
                    label.setStyles(style)
                    showingLastKnownPosition = next.lastKnown
                }
            }
            return
        }
        livePositionLabel = null
        showingLastKnownPosition = null
        markerAngle = null
        if (!navigation || next != null) resetLiveCamera()
        positionLabels.removeAll()
        if (next != null && next.heading == null) {
            positionLabels.addLabel(LabelOptions.from("driveup-position", LatLng.from(next.point.latitude, next.point.longitude))
                .setStyles(vehicleArrow))
        }
    }
    private fun showTurn(point: MapPoint?) {
        if (point == shownTurn) return
        turnLabels.removeAll()
        shownTurn = point
        if (point != null) turnLabels.addLabel(LabelOptions.from("driveup-next-turn", LatLng.from(point.latitude, point.longitude))
            .setStyles(turnStyle).setClickable(false))
    }

    private fun destinationPinPath() = Path().apply {
        moveTo(0f, 13.5f)
        cubicTo(-3f, 9f, -10f, 3f, -10f, -2f)
        cubicTo(-10f, -15.33f, 10f, -15.33f, 10f, -2f)
        cubicTo(10f, 3f, 3f, 9f, 0f, 13.5f)
        close()
    }

    private fun hotspotMarker(color: Int): LabelStyle {
        val image = Bitmap.createBitmap(56, 66, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(image)
        canvas.scale(image.width / 24f, image.height / 28f)
        canvas.translate(12f, 13f)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val pin = destinationPinPath()
        paint.color = Color.WHITE
        canvas.drawPath(pin, paint)
        paint.color = color
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 1.25f
        canvas.drawPath(pin, paint)
        paint.strokeWidth = 2.4f
        paint.strokeCap = Paint.Cap.ROUND
        canvas.drawLine(0f, -7f, 0f, -2f, paint)
        paint.style = Paint.Style.FILL
        canvas.drawCircle(0f, 2f, 1.2f, paint)
        return LabelStyle.from(image).setApplyDpScale(true).setAnchorPoint(.5f, 26.5f / 28f)
    }

    private fun incidentMarker(accident: Boolean): LabelStyle {
        val image = Bitmap.createBitmap(80, 92, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(image).apply { scale(2.86f, 2.86f) }
        val outline = Path().apply {
            moveTo(14f, 31f)
            lineTo(6f, 22f)
            cubicTo(-2f, 14f, 3f, 2f, 14f, 2f)
            cubicTo(25f, 2f, 30f, 14f, 22f, 22f)
            close()
        }
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = if (accident) Color.rgb(154, 48, 53) else Color.rgb(125, 73, 23)
            style = Paint.Style.STROKE
            strokeWidth = 1.65f
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        val ink = paint.color
        paint.style = Paint.Style.FILL
        paint.color = if (accident) Color.rgb(255, 238, 239) else Color.rgb(255, 244, 224)
        canvas.drawPath(outline, paint)
        paint.style = Paint.Style.STROKE
        paint.color = ink
        paint.strokeWidth = 1.25f
        canvas.drawPath(outline, paint)
        canvas.translate(2.4f, 3f)
        canvas.scale(.83f, .83f)
        paint.strokeWidth = 1.8f
        val glyph = Path().apply {
            if (accident) {
                moveTo(14f, 6f)
                lineTo(6f, 20f)
                lineTo(22f, 20f)
                close()
                moveTo(14f, 11f)
                lineTo(14f, 14f)
                moveTo(14f, 17f)
                lineTo(14f, 17.1f)
            } else {
                addRect(6f, 10f, 22f, 16f, Path.Direction.CW)
                moveTo(8f, 16f); lineTo(8f, 19f)
                moveTo(20f, 16f); lineTo(20f, 19f)
                moveTo(9f, 15f); lineTo(13f, 11f)
                moveTo(15f, 15f); lineTo(19f, 11f)
            }
        }
        canvas.drawPath(glyph, paint)
        return LabelStyle.from(image).setApplyDpScale(true).setAnchorPoint(0.5f, 1f)
    }
    fun fit(selectedOnly: Boolean = false) {
        // Route drawing and layout/viewport callbacks must never take a driving camera to overview.
        if (navigation) return
        val destination = snapshot.destination
        if (snapshot.focusDestination && destination != null) {
            val position = LatLng.from(destination.latitude, destination.longitude)
            map.moveCamera(CameraUpdateFactory.newCameraPosition(CameraPosition.from(CameraPosition.Builder().setPosition(position).setZoomLevel(16))))
            return
        }
        val candidates = if(selectedOnly) snapshot.routes.filter { it.id == snapshot.selectedRouteId }.ifEmpty { snapshot.routes } else snapshot.routes
        val points = candidates.flatMap { it.geometry } + listOfNotNull(snapshot.origin,snapshot.destination)
        if (points.isEmpty()) return
        if (comparisonPadding != null) applyComparisonPadding()
        map.moveCamera(CameraUpdateFactory.fitMapPoints(points.map { LatLng.from(it.latitude,it.longitude) }.toTypedArray(),64,17))
    }
    fun zoom(inside: Boolean) { map.moveCamera(if(inside) CameraUpdateFactory.zoomIn() else CameraUpdateFactory.zoomOut()) }
    fun clear() { setNavigationStyle(false, false); showTurn(null); resetLiveCamera(); lastLiveProgress=null; snapshot = NativeRouteState(); startMarker=null; finishMarker=null; finishFrame=0; compassHeading=null; markerStyleKey=null; layer.removeAll(); labels.removeAll(); destinationLabels.removeAll(); incidentLabels.removeAll(); positionLabels.removeAll(); livePositionLabel=null; positionSnapshot=null; routeLines.clear(); traveledLine = null }
    fun count(): Int = routeLines.size
}
