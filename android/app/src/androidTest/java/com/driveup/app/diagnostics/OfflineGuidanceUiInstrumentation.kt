package com.driveup.app.diagnostics

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import com.driveup.app.Api
import com.driveup.app.BuildConfig
import com.driveup.app.DesignPreviewActivity
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/** Real bundled React, native bridge and Android touch dispatch. SDK surface is a counter double.
 * No GPS, TTS initialization, provider connection or reward writes are requested. */
class OfflineGuidanceUiInstrumentation(private val host: Instrumentation) {
    fun run() {
        check(BuildConfig.OFFLINE_GUIDANCE_PROBE)
        val result = Bundle()
        var activity: DesignPreviewActivity? = null
        var checks = 0
        var code = Activity.RESULT_CANCELED
        val forbiddenWrites = AtomicInteger()
        val mapEvents = AtomicInteger()
        fun onMain(block: () -> Unit) = host.runOnMainSync(block)
        fun verify(value: Boolean, label: String) { check(value) { label }; checks++ }
        try {
            val bundle = JSONObject("""{"schema":1,"route_source":"REAL","location_source":"REPLAY","search_id":"ui-search","route_id":"ui-route","route_version":1,"observed_date":"SYNTHETIC","raw_route":{"result_code":0,"summary":{"distance":200,"duration":30},"sections":[{"distance":200,"roads":[{"vertexes":[127,37,127,37.001,127,37.002]}],"guides":[{"type":100,"guidance":"합성 출발","x":127,"y":37,"distance":0,"duration":0,"road_index":0},{"type":1,"guidance":"합성 좌회전","x":127,"y":37.001,"distance":100,"duration":10,"road_index":0},{"type":101,"guidance":"합성 목적지","x":127,"y":37.002,"distance":100,"duration":20,"road_index":-1}]}]}}""")
            SavedReplaySelection.parse(bundle.toString())
            Api.installOfflineProbeTransport { path, method, _ ->
                when {
                    path == "/api/v1/preferences" -> JSONObject("""{"left_turn":2,"uturn":3,"congestion":2,"max_extra_minutes":10}""")
                    path == "/api/v1/preview-status" -> JSONObject().put("saved_real_guidance", true)
                    path == "/api/v1/debug/navigation-attempts/active" -> JSONObject().put("attempt", JSONObject.NULL)
                    path.startsWith("/api/v1/places?") -> JSONObject("""{"mode":"REAL","items":[{"id":"a","name":"합성 출발","address":"시험 자료","latitude":37,"longitude":127},{"id":"b","name":"합성 도착","address":"시험 자료","latitude":37.002,"longitude":127}]}""")
                    path == "/api/v1/routes/analyze" && method == "POST" -> JSONObject("""{"mode":"REAL","status":"OK","search_id":"ui-search","fastest_route_id":"ui-route","recommended_route_id":"ui-route","reason":"합성 시험","warnings":[],"routes":[{"id":"ui-route","duration_sec":30,"distance_m":200,"left_turns":1,"uturns":0,"congestion":null,"geometry":[{"latitude":37,"longitude":127},{"latitude":37.001,"longitude":127},{"latitude":37.002,"longitude":127}]}]}""")
                    path.startsWith("/api/v1/replay/guidance?") -> JSONObject(bundle.toString())
                    else -> { forbiddenWrites.incrementAndGet(); error("ui_fixture_unexpected_request") }
                }
            }
            val screen = host.startActivitySync(Intent(host.targetContext, DesignPreviewActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as DesignPreviewActivity
            activity = screen
            fun findWeb(view: View): WebView? {
                if (view is WebView) return view
                if (view is ViewGroup) for (index in 0 until view.childCount) findWeb(view.getChildAt(index))?.let { return it }
                return null
            }
            var web: WebView? = null
            val webDeadline = SystemClock.uptimeMillis() + 10000
            while (web == null && SystemClock.uptimeMillis() < webDeadline) {
                onMain { web = findWeb(screen.window.decorView) }
                if (web == null) SystemClock.sleep(30)
            }
            val browser = checkNotNull(web) { "ui_webview_missing" }
            fun js(script: String): String {
                val done = CountDownLatch(1)
                val value = AtomicReference<String>()
                onMain { browser.evaluateJavascript(script) { value.set(it); done.countDown() } }
                check(done.await(5, TimeUnit.SECONDS)) { "ui_javascript_timeout" }
                return value.get()
            }
            fun truth(expression: String) = js("Boolean($expression)") == "true"
            fun waitFor(expression: String, label: String) {
                val deadline = SystemClock.uptimeMillis() + 12000
                while (!truth(expression) && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(30)
                check(truth(expression)) { label }
            }
            fun button(label: String) = "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim().startsWith(${JSONObject.quote(label)}))"
            fun click(label: String) { waitFor("${button(label)} && !${button(label)}.disabled", "ui_button_unavailable"); js("${button(label)}.click()") }
            fun tap(expression: String) {
                val point = JSONArray(js("(()=>{const r=($expression).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()"))
                val offset = IntArray(2)
                var density = 1f
                onMain { browser.getLocationOnScreen(offset); density = browser.resources.displayMetrics.density }
                val x = offset[0] + point.getDouble(0).toFloat() * density
                val y = offset[1] + point.getDouble(1).toFloat() * density
                val down = SystemClock.uptimeMillis()
                for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                    val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0)
                    event.source = InputDevice.SOURCE_TOUCHSCREEN
                    try { host.sendPointerSync(event) } finally { event.recycle() }
                    SystemClock.sleep(60)
                }
            }
            waitFor("document.querySelector('.welcome') && typeof window.DriveUpNative?.postMessage==='function'", "ui_entry_not_ready")
            verify(truth("document.querySelector('.welcome')"), "bundled_react_entry")
            click("로그인 없이 시작하기")
            for ((field, place) in listOf("출발지" to "합성 출발", "목적지" to "합성 도착")) {
                waitFor("document.querySelector('button[aria-label=\"$field\"]')", "ui_place_field_missing")
                js("document.querySelector('button[aria-label=\"$field\"]').click()")
                waitFor("document.querySelector('input[type=search],input[placeholder]')", "ui_search_missing")
                js("""(()=>{const e=document.querySelector('input[type=search],input[placeholder]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSONObject.quote(place)});e.dispatchEvent(new Event('input',{bubbles:true}))})()""")
                click("검색")
                waitFor("document.querySelector('button[data-place-name=\"$place\"]')", "ui_place_result_missing")
                js("document.querySelector('button[data-place-name=\"$place\"]').click()")
            }
            click("나에게 맞는 길 찾기")
            waitFor("document.querySelector('[role=radio]')", "ui_routes_missing")
            verify(truth("document.querySelectorAll('[role=radio]').length===1"), "native_place_search_and_comparison")
            js("document.querySelector('[role=radio]').click()")
            click("선택한 경로 확인")
            click("선택 경로 안내 화면")
            waitFor("document.querySelector('.versioned-guidance[data-route-version=\"1\"]')", "ui_guidance_missing")
            verify(truth("document.querySelectorAll('.native-map-slot').length===1"), "single_versioned_guidance_map")
            val overlaysField = DesignPreviewActivity::class.java.getDeclaredField("mapOverlays").apply { isAccessible = true }
            val viewField = DesignPreviewActivity::class.java.getDeclaredField("mapTouchView").apply { isAccessible = true }
            var overlayCount = 0
            val maskDeadline = SystemClock.uptimeMillis() + 10000
            while (overlayCount != 2 && SystemClock.uptimeMillis() < maskDeadline) {
                onMain { overlayCount = (overlaysField.get(screen) as List<*>).size }
                SystemClock.sleep(30)
            }
            verify(overlayCount == 2, "dom_cards_reserved_for_webview")
            onMain {
                val surface = View(screen).apply { setOnTouchListener { _, _ -> mapEvents.incrementAndGet(); true } }
                viewField.set(screen, surface)
            }
            SystemClock.sleep(400)
            tap(button("음소거"))
            waitFor(button("음성 켜기"), "ui_mute_touch_not_delivered")
            verify(mapEvents.get() == 0, "mute_android_touch_stays_in_webview")
            val mapPoint = js("""(()=>{const a=document.querySelector('.versioned-guidance-top').getBoundingClientRect(),b=document.querySelector('.versioned-guidance-controls').getBoundingClientRect();return [innerWidth/2,(a.bottom+b.top)/2]})()""")
            val point = JSONArray(mapPoint)
            js("window.__uiMapPoint = " + point.toString())
            // A zero-size synthetic DOM anchor selects an uncovered map point for the real input event.
            js("""(()=>{const e=document.createElement('span');e.id='ui-map-touch-anchor';Object.assign(e.style,{position:'fixed',left:window.__uiMapPoint[0]+'px',top:window.__uiMapPoint[1]+'px',width:'0',height:'0',pointerEvents:'none'});document.body.append(e)})()""")
            tap("document.querySelector('#ui-map-touch-anchor')")
            verify(mapEvents.get() == 2, "open_map_android_touch_reaches_surface_double")
            tap(button("음성 켜기"))
            waitFor(button("음소거"), "ui_unmute_touch_not_delivered")
            verify(mapEvents.get() == 2, "unmute_android_touch_stays_in_webview")
            tap("document.querySelector('.versioned-finish')")
            waitFor("document.querySelector('.trip-result h1')?.textContent==='주행 결과'", "ui_finish_touch_not_delivered")
            verify(mapEvents.get() == 2, "finish_android_touch_opens_result")
            verify(forbiddenWrites.get() == 0 && truth("document.querySelector('.trip-result')?.textContent.includes('위치 확인 전')"), "no_live_start_or_reward_requests")
            result.putString("result", "PASS")
            result.putInt("checks", checks)
            result.putString("offline_voice", "NOT_INITIALIZED")
            result.putString("scope", "REAL_ANDROID_INPUT_WEBVIEW_NATIVE_BRIDGE_SYNTHETIC_ROUTE_MAP_SURFACE_DOUBLE")
            code = Activity.RESULT_OK
        } catch (error: Throwable) {
            result.putString("result", "FAIL")
            result.putInt("checks", checks)
            result.putString("failure", if (error is IllegalStateException) error.message?.takeIf { it.matches(Regex("[a-z_]+")) } ?: "ui_runtime_state" else error.javaClass.simpleName)
        } finally {
            activity?.let { screen -> onMain { screen.finish() } }
            Api.installOfflineProbeTransport(null)
            host.finish(code, result)
        }
    }
}
