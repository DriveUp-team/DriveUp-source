package com.driveup.app.diagnostics

import android.app.Activity
import android.app.Instrumentation
import android.os.Bundle
import com.driveup.app.MemberHttpException
import com.driveup.app.logNavigationReconnect
import org.json.JSONObject
import java.net.SocketTimeoutException

/** Uses synthetic fixes and no speech engine or location provider. */
internal fun verifyReconnectWithoutAudio(runner: Instrumentation) {
    val result = Bundle()
    var resultCode = Activity.RESULT_CANCELED
    try {
        var clock = 0L
        var onFix: ((CapturedFix) -> Unit)? = null
        val locations = object : LiveRouteLocationSource {
            override fun precise() = true
            override fun subscribe(onLocation: (CapturedFix) -> Unit, onUnavailable: () -> Unit) { onFix = onLocation }
            override fun unsubscribe() { onFix = null }
        }
        val voice = object : ReplayVoice {
            override val ready = true
            override fun activate(token: ReplayToken) = Unit
            override fun cancel() = Unit
            override fun speak(token: ReplayToken, guideId: String, stage: String, text: String) = false
        }
        val controller = EmbeddedGuidanceController(locations, voice, {}, {}, {},
            { JSONObject().put("muted", true) }) { clock }
        fun bundle(search: String) = JSONObject("""{"schema":1,"search_id":"$search","route_id":"route","route_version":1,
            "route_source":"REAL","location_source":"LIVE","observed_date":"SYNTHETIC",
            "navigation_attempt_id":"11111111-1111-4111-8111-111111111111","stored_route_version":1,
            "raw_route":{"result_code":0,"summary":{"distance":600,"duration":60},"sections":[{"distance":600,
            "roads":[{"vertexes":[127,37,127,37.0027,127,37.0054]}],"guides":[
            {"type":100,"guidance":"출발","x":127,"y":37,"distance":0,"road_index":0},
            {"type":1,"guidance":"좌회전","x":127,"y":37.0027,"distance":300,"road_index":0},
            {"type":101,"guidance":"도착","x":127,"y":37.0054,"distance":300,"road_index":-1}]}]}}""")
        fun status() = controller.command("view", "status", JSONObject())
        fun start() = controller.command("view", "start", JSONObject().put("source", "LIVE").put("muted", true))
        fun fix(longitude: Double) {
            clock += 1000
            onFix?.invoke(CapturedFix(37.0, longitude, clock, 2f, 0f, null, false))
            status()
        }
        controller.load("view", bundle("first"))
        controller.requireMemberMatch()
        start()
        repeat(3) { fix(127.0) }
        check(status().getString("state") == "STARTING") { "initial_server_gate" }
        controller.approveMemberMatch(1)
        check(status().getString("state") == "RUNNING") { "initial_guidance" }
        repeat(5) { fix(127.001) }
        check(status().isNull("next")) { "off_route_old_maneuver" }
        controller.beginReroute("view", "replace")
        controller.completeReroute("view", "replace", JSONObject().put("owner", "view").put("request_id", "replace")
            .put("base_search_id", "first").put("base_route_id", "route").put("base_route_version", 1).put("bundle", bundle("new")))
        start()
        repeat(3) { fix(127.0) }
        for ((failure, reason) in listOf(SocketTimeoutException() to "TIMEOUT", MemberHttpException(409, "POSITION_STALE") to "POSITION_STALE")) {
            val diagnostic = logNavigationReconnect("offline_matched", failure, 8000)
            check(diagnostic.reason == reason) { "diagnostic_reason" }
            controller.failMemberMatch(diagnostic.retryable)
            fix(127.0)
            check(status().getString("state") == "RUNNING" && !status().isNull("next")) { "guidance_interrupted" }
        }
        controller.approveMemberMatch(2)
        check(controller.memberMatchFix() == null) { "reconnect_not_settled" }
        controller.dispose()
        result.putString("result", "PASS")
        resultCode = Activity.RESULT_OK
    } catch (error: Throwable) {
        result.putString("result", "FAIL")
        result.putString("failure", error.message?.takeIf { it.matches(Regex("[a-z_]+")) } ?: error.javaClass.simpleName)
    }
    runner.finish(resultCode, result)
}
