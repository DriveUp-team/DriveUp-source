package com.driveup.app

import android.Manifest
import android.animation.ValueAnimator
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.GeomagneticField
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.SystemClock
import android.view.MotionEvent
import android.view.Surface
import android.widget.FrameLayout
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.kakao.vectormap.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

@Composable
fun KakaoMapPanel(modifier: Modifier = Modifier, embedded: Boolean = false, onTouchView: (android.view.View?) -> Unit = {}, routeState: NativeRouteState = NativeRouteState(), onRendered: (NativeRouteState, Int) -> Unit = {_,_->}, position: GuidanceMapPosition? = null, followState: NativeMapFollow? = null, diagnostics: NativeMapDiagnostics? = null, onRouteSelected: (NativeRouteState, String) -> Unit = { _, _ -> }, navigation: Boolean = false, night: Boolean = false, onNavigationHeading: (Int?, Boolean) -> Unit = { _, _ -> }, navigationOverlays: List<NativeMapOverlay> = emptyList(), comparisonPaddingBottom: Int? = null, academy: NativeAcademyMap? = null, academyPaddingBottom: Int = 0, onAcademySelected: (NativeAcademyMap, String) -> Unit = { _, _ -> }, onAcademyStatus: (String, Boolean) -> Unit = { _, _ -> }, onAcademyCallouts: (String, Boolean) -> Unit = { _, _ -> }) {
    if (BuildConfig.KAKAO_NATIVE_APP_KEY.isBlank()) {
        diagnostics?.missingKey()
        Text("지도 설정이 없는 빌드입니다. 지도 설정을 포함한 APK를 설치해 주세요.")
        return
    }
    var attempt by remember { mutableIntStateOf(0) }
    key(attempt) {
        MapContent(modifier, embedded, onTouchView, routeState, onRendered, position, followState, diagnostics, onRouteSelected, navigation, night, onNavigationHeading, navigationOverlays, comparisonPaddingBottom, academy, academyPaddingBottom, onAcademySelected, onAcademyStatus, onAcademyCallouts, onRetry = { attempt++ })
    }
}

@Composable
private fun MapContent(modifier: Modifier, embedded: Boolean, onTouchView: (android.view.View?) -> Unit, routeState: NativeRouteState, onRendered: (NativeRouteState, Int) -> Unit, position: GuidanceMapPosition?, followState: NativeMapFollow?, diagnostics: NativeMapDiagnostics?, onRouteSelected: (NativeRouteState, String) -> Unit, navigation: Boolean, night: Boolean, onNavigationHeading: (Int?, Boolean) -> Unit, navigationOverlays: List<NativeMapOverlay>, comparisonPaddingBottom: Int?, academy: NativeAcademyMap?, academyPaddingBottom: Int, onAcademySelected: (NativeAcademyMap, String) -> Unit, onAcademyStatus: (String, Boolean) -> Unit, onAcademyCallouts: (String, Boolean) -> Unit, onRetry: () -> Unit) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var status by remember { mutableStateOf("지도를 불러오는 중입니다.") }
    var failed by remember { mutableStateOf(false) }
    val mapView = remember(context) { MapView(context) }
    var renderer by remember { mutableStateOf<KakaoRouteRenderer?>(null) }
    val renderCallback by rememberUpdatedState(onRendered)
    val selectionCallback by rememberUpdatedState(onRouteSelected)
    val latestRoute by rememberUpdatedState(routeState)
    val latestNavigation by rememberUpdatedState(navigation)
    val latestVehicle by rememberUpdatedState(position)
    val headingCallback by rememberUpdatedState(onNavigationHeading)
    val latestOverlays by rememberUpdatedState(navigationOverlays)
    val academySelection by rememberUpdatedState(onAcademySelected)
    val academyStatus by rememberUpdatedState(onAcademyStatus)
    val academyCallouts by rememberUpdatedState(onAcademyCallouts)
    LaunchedEffect(renderer, comparisonPaddingBottom) {
        renderer?.setComparisonPadding(comparisonPaddingBottom)
    }
    LaunchedEffect(renderer, academy, academyPaddingBottom, failed) {
        val target = renderer
        if (target == null && !failed) return@LaunchedEffect
        try {
            if (!failed) target?.renderAcademies(academy, academyPaddingBottom,
                { state, id -> academySelection(state, id) }, { owner, visible -> academyCallouts(owner, visible) })
            if (academy != null) academyStatus(academy.owner, failed)
        } catch (error: RuntimeException) {
            diagnostics?.failure(mapView, error)
            if (academy != null) academyStatus(academy.owner, true)
        }
    }
    LaunchedEffect(renderer, navigation, lifecycle) {
        val target = renderer ?: return@LaunchedEffect
        if (!navigation) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            var lastReading: Pair<Int?, Boolean>? = null
            var lastUpdate = 0L
            var lastFrame = 0L
            var framing = LiveGuidancePadding()
            var previousSize = 0 to 0
            var previousOverlays = emptyList<NativeMapOverlay>()
            while (isActive) {
                withFrameNanos { }
                val now = SystemClock.elapsedRealtime()
                if (now - lastFrame < 15) continue
                lastFrame = now
                val reading = try {
                    val size = mapView.width to mapView.height
                    if (size != previousSize || latestOverlays != previousOverlays) {
                        previousSize = size
                        previousOverlays = latestOverlays
                        framing = liveGuidancePadding(size.first, size.second,
                            context.resources.displayMetrics.density, previousOverlays)
                    }
                    target.updateLiveCamera(now, framing)
                } catch (error: RuntimeException) {
                    diagnostics?.failure(mapView, error)
                    headingCallback(null, false)
                    break
                }
                if (lastReading != reading && now - lastUpdate >= 250) {
                    lastReading = reading
                    lastUpdate = now
                    headingCallback(reading.first, reading.second)
                }
            }
        }
    }
    LaunchedEffect(renderer, routeState, navigation, night) {
        try { if (!failed) renderer?.let {
            it.setNavigationStyle(navigation, night)
            it.render(routeState)
            renderCallback(routeState, it.count())
        } }
        catch (error: Exception) { diagnostics?.failure(mapView,error);runCatching { renderer?.clear() };renderer=null; renderCallback(routeState,-1); failed = true; status = "경로선을 표시하지 못했습니다. 좌표와 지도 연결을 확인해 주세요." }
    }
    LaunchedEffect(renderer, routeState.destination, lifecycle) {
        val target = renderer ?: return@LaunchedEffect
        if (routeState.destination == null) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive) {
                if (ValueAnimator.areAnimatorsEnabled()) target.animateFinish(SystemClock.uptimeMillis())
                else target.animateFinish(0L)
                delay(75L)
            }
        }
    }
    LaunchedEffect(renderer,routeState,position) {
        try { if(!failed) renderer?.renderPosition(position) }
        catch (error: Exception) { diagnostics?.failure(mapView,error);runCatching { renderer?.clear() };renderer=null;renderCallback(routeState,-1);failed=true;status="위치 표시를 확인하지 못했습니다." }
    }

    LaunchedEffect(renderer, routeState, followState) {
        val pose = followState
        if (!failed && pose != null && pose.owner == routeState.owner && pose.routeRevision == routeState.revision) {
            try { renderer?.follow(pose) } catch (error: Exception) { diagnostics?.failure(mapView,error);runCatching {renderer?.clear()};renderer=null;renderCallback(routeState,-1);failed = true; status = "지도 재생 연결을 확인하지 못했어요." }
        }
    }

    val deviceOrigin = if (routeState.source == "REAL" || routeState.homeLocation) {
        if (navigation) routeState.origin ?: routeState.routes.firstOrNull()?.geometry?.firstOrNull()
        else routeState.origin?.takeIf { routeState.originFromDevice }
    } else null
    DisposableEffect(renderer, deviceOrigin, navigation, lifecycle) {
        val target = renderer
        val origin = deviceOrigin
        val manager = context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
        val sensor = manager?.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
        if (target == null || origin == null || manager == null || sensor == null)
            return@DisposableEffect onDispose {}

        val declination = GeomagneticField(origin.latitude.toFloat(), origin.longitude.toFloat(), 0f,
            System.currentTimeMillis()).declination
        val matrix = FloatArray(9)
        val rotated = FloatArray(9)
        val listener = object : SensorEventListener {
            override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
            override fun onSensorChanged(event: SensorEvent) {
                if (event.accuracy == SensorManager.SENSOR_STATUS_UNRELIABLE) {
                    target.setDeviceHeading(null)
                    return
                }
                SensorManager.getRotationMatrixFromVector(matrix, event.values)
                val axes = when (mapView.display?.rotation) {
                    Surface.ROTATION_90 -> SensorManager.AXIS_Y to SensorManager.AXIS_MINUS_X
                    Surface.ROTATION_180 -> SensorManager.AXIS_MINUS_X to SensorManager.AXIS_MINUS_Y
                    Surface.ROTATION_270 -> SensorManager.AXIS_MINUS_Y to SensorManager.AXIS_X
                    else -> SensorManager.AXIS_X to SensorManager.AXIS_Y
                }
                if (!SensorManager.remapCoordinateSystem(matrix, axes.first, axes.second, rotated)) return
                target.setDeviceHeading(compassHeading(rotated, declination))
            }
        }
        fun start() {
            if (context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED)
                manager.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_UI)
        }
        fun stop() {
            manager.unregisterListener(listener)
            target.setDeviceHeading(null)
        }
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> start()
                Lifecycle.Event.ON_PAUSE -> stop()
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            stop()
        }
    }

    DisposableEffect(mapView, lifecycle) {
        var active = true
        var started = false
        diagnostics?.attach(mapView)
        val fitAfterResize = Runnable {
            if (active && !failed) {
                if (!latestRoute.focusDestination && latestRoute.selectedRouteId == null &&
                    !latestRoute.onlySelectedRoute) renderer?.fit()
            }
        }
        val layoutListener = android.view.View.OnLayoutChangeListener { _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
            val hasComparisonPoints = latestRoute.usesComparisonEndpoints &&
                (latestRoute.origin != null || latestRoute.destination != null)
            if (hasComparisonPoints &&
                (right-left != oldRight-oldLeft || bottom-top != oldBottom-oldTop)) {
                mapView.removeCallbacks(fitAfterResize)
                mapView.postDelayed(fitAfterResize, 150)
            }
        }
        mapView.addOnLayoutChangeListener(layoutListener)
        try {
        KakaoMapSdk.init(context.applicationContext, BuildConfig.KAKAO_NATIVE_APP_KEY)
        mapView.start(object : MapLifeCycleCallback() {
            override fun onMapDestroy() { mapView.post { if(active) { diagnostics?.destroyed(mapView);runCatching { renderer?.clear() };renderer=null;renderCallback(latestRoute,-1) } } }
            override fun onMapError(error: Exception) {
                // Provider errors can contain request details; never show or log the raw error.
                mapView.post {
                    if (active) {
                        failed = true
                        diagnostics?.failure(mapView,error)
                        runCatching { renderer?.clear() };renderer=null;renderCallback(latestRoute,-1)
                        status = "지도를 불러오지 못했습니다. 인터넷 연결과 앱의 지도 등록 설정을 확인해 주세요."
                    }
                }
            }
        }, object : KakaoMapReadyCallback() {
            override fun onMapReady(kakaoMap: KakaoMap) {
                mapView.post {
                    if (active && !failed) {
                        failed = false
                        status = "지도 연결 완료 · 드래그하거나 두 손가락으로 확대해 보세요."
                        try {
                            val density = context.resources.displayMetrics.density
                            renderer = KakaoRouteRenderer(kakaoMap, density) { state, id -> selectionCallback(state, id) }
                            diagnostics?.ready(mapView)
                        }
                        catch (error: Exception) { diagnostics?.failure(mapView,error);renderer=null;renderCallback(latestRoute,-1);failed = true; status = "지도 경로 레이어를 준비하지 못했습니다." }
                    }
                }
            }
            override fun getPosition(): LatLng {
                val anchor = if (latestNavigation) latestVehicle?.takeIf { it.owner == latestRoute.owner }?.point
                    ?: latestRoute.origin ?: latestRoute.visibleRoutes.firstOrNull()?.geometry?.firstOrNull() else null
                return anchor?.let { LatLng.from(it.latitude, it.longitude) } ?: LatLng.from(37.5665, 126.9780)
            }
            override fun getZoomLevel(): Int = if (latestNavigation) 17 else 15
        })
        started = true
        } catch (error: LinkageError) {
            diagnostics?.failure(mapView,error);renderCallback(latestRoute,-1)
            failed = true
            status = "이 실행 환경에서 지도 ARM 라이브러리를 사용할 수 없습니다. 지원 기기 또는 ARM 호환 에뮬레이터를 사용해 주세요."
        } catch (error: Exception) {
            diagnostics?.failure(mapView,error);renderCallback(latestRoute,-1)
            failed = true
            status = "지도 초기화에 실패했습니다. 앱 지도 등록 설정을 확인해 주세요."
        }
        val observer = LifecycleEventObserver { _, event ->
            if (started) {
            when (event) {
                Lifecycle.Event.ON_RESUME -> mapView.resume()
                Lifecycle.Event.ON_PAUSE -> mapView.pause()
                else -> Unit
            }
            }
        }
        lifecycle.addObserver(observer)
        if (started && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) mapView.resume()
        onDispose {
            active = false
            diagnostics?.destroyed(mapView)
            runCatching { renderer?.clear() }; renderer = null
            onTouchView(null)
            lifecycle.removeObserver(observer)
            mapView.removeCallbacks(fitAfterResize)
            mapView.removeOnLayoutChangeListener(layoutListener)
            if (started) {mapView.pause(); mapView.finish()}
        }
    }

    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        AndroidView(
            modifier = if (embedded) Modifier.fillMaxWidth().weight(1f) else Modifier.fillMaxWidth().height(300.dp),
            factory = {
                object : FrameLayout(it) {
                    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
                        renderer?.onMapTouch(event.actionMasked)
                        // Let map gestures work inside the surrounding scrolling screen.
                        parent?.requestDisallowInterceptTouchEvent(
                            event.actionMasked != MotionEvent.ACTION_UP &&
                                event.actionMasked != MotionEvent.ACTION_CANCEL
                        )
                        return super.dispatchTouchEvent(event)
                    }
                }.apply { addView(mapView, FrameLayout.LayoutParams(-1, -1)); onTouchView(this) }
            }
        )
        if (!embedded || failed) Text(status, style = MaterialTheme.typography.bodySmall)
        if(!embedded) {
        Text(if(position!=null) (if(position.source=="REPLAY") "재생 위치 · 실제 GPS 아님" else "확인된 GPS 위치 · 안내 시험") else if(routeState.source == "REPLAY") "REPLAY · 저장된 실제 경로 ${routeState.routes.size}개 · 현재 교통 아님" else "카카오 지도 · 경로 ${routeState.routes.size}개", style = MaterialTheme.typography.bodySmall)
        Row {
            TextButton(onClick={renderer?.zoom(true)},enabled=renderer!=null){Text("+")}
            TextButton(onClick={renderer?.zoom(false)},enabled=renderer!=null){Text("−")}
            TextButton(onClick={renderer?.fit()},enabled=renderer!=null){Text("경로 전체 보기")}
        }
        }
        if (failed) OutlinedButton(onClick = onRetry) { Text("지도 다시 시도") }
    }
}
