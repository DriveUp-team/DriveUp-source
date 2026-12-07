package com.driveup.app.diagnostics

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import com.driveup.app.BuildConfig
import com.driveup.app.GuidanceMapPosition
import com.driveup.app.KakaoRouteRenderer
import com.driveup.app.LiveGuidancePadding
import com.driveup.app.MapCandidate
import com.driveup.app.MapPoint
import com.driveup.app.NativeRouteState
import com.kakao.vectormap.*
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs

/** Two synthetic GPS fixes, rendered by the installed APK and read back from the real map. */
internal class LiveMapMotionInstrumentation(private val runner: Instrumentation) {
    private fun onMain(block: () -> Unit) {
        var failure: Throwable? = null
        runner.runOnMainSync { try { block() } catch (e: Throwable) { failure = e } }
        failure?.let { throw it }
    }

    fun run() {
        val result = Bundle()
        var code = Activity.RESULT_CANCELED
        var activity: Activity? = null
        var view: MapView? = null
        try {
            val context = runner.targetContext
            val screen = runner.startActivitySync(Intent(context, OfflineGuidanceProbeActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            activity = screen
            val start = MapPoint(37.5665, 126.9780)
            val end = MapPoint(start.latitude, start.longitude + 0.0008)
            val ready = CountDownLatch(1)
            var map: KakaoMap? = null
            onMain {
                KakaoMapSdk.init(context.applicationContext, BuildConfig.KAKAO_NATIVE_APP_KEY)
                val mapView = MapView(screen)
                view = mapView
                screen.setContentView(mapView)
                mapView.start(object : MapLifeCycleCallback() {
                    override fun onMapDestroy() {}
                    override fun onMapError(error: Exception) { ready.countDown() }
                }, object : KakaoMapReadyCallback() {
                    override fun getPosition(): LatLng = LatLng.from(start.latitude, start.longitude)
                    override fun onMapReady(value: KakaoMap) { map = value; ready.countDown() }
                })
                mapView.resume()
            }
            check(ready.await(30, TimeUnit.SECONDS) && map != null) { "map_not_ready" }
            val sdk = checkNotNull(map)
            lateinit var renderer: KakaoRouteRenderer
            val base = SystemClock.elapsedRealtime()
            val first = GuidanceMapPosition("test", "route", 1, "LIVE", start, base, 0.0, 0.0, routeHeading = 0.0)
            onMain {
                renderer = KakaoRouteRenderer(sdk)
                renderer.setNavigationStyle(true, false)
                renderer.render(NativeRouteState(owner="test", source="REAL", origin=start, destination=end,
                    routes=listOf(MapCandidate("route", listOf(start,end))), selectedRouteId="route",
                    guidanceVersion=1), fitCamera=false)
                renderer.renderPosition(first)
                renderer.updateLiveCamera(base, LiveGuidancePadding())
            }
            SystemClock.sleep(450)
            val observedAt = SystemClock.elapsedRealtime()
            val newFixAt = base + 1000
            val second = first.copy(point=end, capturedMs=newFixAt, heading=90.0, routeHeading=90.0, progress=1.0)
            onMain { renderer.renderPosition(second) }
            val positions = mutableSetOf<Int>()
            val angles = mutableSetOf<Int>()
            var fraction = 0.0
            var angle = 0.0
            do {
                val elapsed = SystemClock.elapsedRealtime() - observedAt
                onMain {
                    renderer.updateLiveCamera(newFixAt + elapsed, LiveGuidancePadding())
                    sdk.cameraPosition?.let { pose ->
                        fraction = (pose.position.longitude-start.longitude)/(end.longitude-start.longitude)
                        angle = ((-Math.toDegrees(pose.rotationAngle) % 360 + 540) % 360) - 180
                        if (fraction in 0.05..0.95) positions.add((fraction*20).toInt())
                        if (angle in 5.0..85.0) angles.add((angle/5).toInt())
                    }
                }
                SystemClock.sleep(16)
            } while (SystemClock.elapsedRealtime()-observedAt < 3600)
            result.putInt("position_steps", positions.size)
            result.putInt("turn_steps", angles.size)
            check(positions.size >= 5 && abs(fraction-1.0) < 0.05) { "camera_position_steps" }
            check(angles.size >= 5 && abs(angle-90.0) < 3) { "camera_turn_steps" }
            lateinit var roadCamera: com.kakao.vectormap.camera.CameraPosition
            onMain {
                roadCamera = checkNotNull(sdk.cameraPosition)
                renderer.renderPosition(null)
                val farEnd = MapPoint(end.latitude + .25, end.longitude + .25)
                renderer.render(NativeRouteState(owner="test", source="REAL", origin=end, destination=farEnd,
                    routes=listOf(MapCandidate("replacement", listOf(end,farEnd))), selectedRouteId="replacement",
                    guidanceVersion=2), fitCamera=true)
                renderer.renderPosition(second) // Late callback with the previous route version.
                renderer.fit()
            }
            SystemClock.sleep(400)
            onMain {
                val camera = checkNotNull(sdk.cameraPosition)
                check(camera.zoomLevel == roadCamera.zoomLevel &&
                    abs(camera.position.longitude - roadCamera.position.longitude) < .00005 &&
                    abs(camera.position.latitude - roadCamera.position.latitude) < .00005 &&
                    abs(camera.rotationAngle - roadCamera.rotationAngle) < .02) { "reroute_camera_reset" }
            }
            result.putString("result","PASS")
            code=Activity.RESULT_OK
        } catch (error: Throwable) {
            result.putString("result","FAIL")
            result.putString("failure", error.message?.takeIf { it in setOf("map_not_ready","camera_position_steps","camera_turn_steps","reroute_camera_reset") }
                ?: error.javaClass.simpleName)
        } finally {
            onMain { view?.pause(); view?.finish(); activity?.finish() }
        }
        runner.finish(code, result)
    }
}
