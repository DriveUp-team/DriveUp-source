package com.driveup.app.diagnostics

import android.app.Activity
import android.app.Instrumentation
import android.os.Bundle
import android.os.Looper
import android.os.SystemClock
import kotlinx.coroutines.*
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** Real Android Main dispatcher/Handler and suspend host, synthetic location/clock, no effects. */
class OfflineRerouteHostInstrumentation(private val runner: Instrumentation) {
    private fun onMain(block: ()->Unit) {
        var failure: Throwable?=null
        runner.runOnMainSync {try {block()} catch(error: Throwable) {failure=error}}
        failure?.let {throw it}
    }
    private class Locations : LiveRouteLocationSource {
        var registered=false;var subscriptions=0
        lateinit var callback: (CapturedFix)->Unit
        override fun precise()=true
        override fun subscribe(onFix: (CapturedFix)->Unit,onUnavailable: ()->Unit) {
            check(Looper.myLooper()==Looper.getMainLooper() && !registered)
            callback=onFix;registered=true;subscriptions++
        }
        override fun unsubscribe() {check(Looper.myLooper()==Looper.getMainLooper());registered=false}
    }
    private class Attempt {
        val finished=AtomicBoolean(false)
        val body=AtomicReference<JSONObject?>(null)
        val outcome=AtomicReference("PENDING")
        lateinit var job: Job
    }
    private fun bundle()=JSONObject("""{"schema":1,"search_id":"synthetic-search","route_id":"synthetic-route","route_version":1,
        "route_source":"REAL","location_source":"REPLAY","observed_date":"synthetic",
        "raw_route":{"result_code":0,"summary":{"distance":600,"duration":60},"sections":[{"distance":600,
        "roads":[{"vertexes":[127,37,127,37.0027,127,37.0054]}],"guides":[
        {"type":100,"guidance":"합성 출발","x":127,"y":37,"distance":0,"road_index":0},
        {"type":1,"guidance":"합성 좌회전","x":127,"y":37.0027,"distance":300,"road_index":0},
        {"type":101,"guidance":"합성 목적지","x":127,"y":37.0054,"distance":300,"road_index":-1}]}]}}""")
    fun run() {
        val result=Bundle();var checks=0;var code=Activity.RESULT_CANCELED
        val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
        val locations=Locations();var time=0L
        var host: DebugNativeGuidanceHost?=null
        fun verify(value: Boolean,label: String) {check(value) {label};checks++}
        fun identity()=JSONObject().put("search_id","synthetic-search").put("route_id","synthetic-route").put("route_version",1)
        fun state()=checkNotNull(host).command("probe-view","status",JSONObject())
        fun fix(callback: (CapturedFix)->Unit=locations.callback) {time+=1000;callback(CapturedFix(37.0001,127.002,time,1f,0f,null,false))}
        fun deviated() {
            val h=checkNotNull(host);h.load("probe-view",bundle());h.command("probe-view","start",identity().put("source","LIVE"))
            repeat(3) {fix();state()}
            check(state().getString("state")=="REROUTE_REQUIRED") {"deviation_setup"}
        }
        fun attempt(id: String): Attempt {
            val a=Attempt()
            a.job=scope.launch {
                try {a.body.set(checkNotNull(host).refreshReroute("probe-view",id,identity()));a.outcome.set("BODY")}
                catch(_: CancellationException) {a.outcome.set("CANCELLED")}
                catch(_: IllegalStateException) {a.outcome.set("STOPPED")}
                finally {a.finished.set(true)}
            }
            return a
        }
        fun await(a: Attempt) {
            val deadline=SystemClock.uptimeMillis()+5000
            while(!a.finished.get() && SystemClock.uptimeMillis()<deadline) SystemClock.sleep(25)
            check(a.finished.get()) {"suspend_completion_timeout"}
            runner.waitForIdleSync()
        }
        try {
            onMain {
                val voice=ReplayVoiceGate().apply {mute(true)}
                val controller=EmbeddedGuidanceController(locations,voice,{},{},{voice.mute(it)},
                    {JSONObject().put("ready",false).put("muted",true).put("status","SYNTHETIC_MUTED").put("cleanup_pending",false)}) {time}
                host=DebugNativeGuidanceHost.forOfflineProbe(controller)
                verify(host!!.load("probe-view",bundle()).getString("state")=="READY" && !locations.registered,"load_no_effects")
                deviated()
            }
            lateinit var success: Attempt
            lateinit var oldFix: (CapturedFix)->Unit
            onMain {
                success=attempt("success");oldFix=locations.callback
                verify(state().getString("state")=="REROUTE_LOCATING" && locations.subscriptions==2 && state().isNull("next"),"suspended_capture_only")
                repeat(3) {fix();state()}
            }
            await(success)
            onMain {
                val body=success.body.get()
                verify(success.outcome.get()=="BODY" && body?.getJSONObject("origin")?.getDouble("longitude")==127.002 && !locations.registered,"body_after_release")
                repeat(3) {fix(oldFix)}
                verify(success.body.get()===body && !state().has("origin"),"late_fix_no_duplicate_or_exposure")
                val response=JSONObject().put("owner","probe-view").put("request_id","success")
                    .put("base_search_id","synthetic-search").put("base_route_id","synthetic-route").put("base_route_version",1)
                    .put("bundle",bundle().put("search_id","synthetic-next"))
                val ready=host!!.completeReroute("probe-view","success",response)
                verify(ready.getInt("route_version")==2 && ready.getString("state")=="READY" && !locations.registered,"new_version_no_auto_start")
                var rejected=false
                try {host!!.command("probe-view","start",identity().put("source","LIVE"))} catch(_: IllegalArgumentException) {rejected=true}
                verify(rejected && !locations.registered,"old_version_start_rejected")
            }
            lateinit var cancelled: Attempt
            onMain {deviated();cancelled=attempt("cancelled");oldFix=locations.callback}
            // Cancel from the instrumentation worker, exercising the real Handler.post cleanup.
            cancelled.job.cancel();await(cancelled)
            onMain {
                verify(!locations.registered && state().getString("state")=="REROUTE_REQUIRED","coroutine_cancel_releases")
                repeat(3) {fix(oldFix)}
                verify(cancelled.outcome.get()=="CANCELLED" && cancelled.body.get()==null,"cancel_no_late_body")
            }
            lateinit var paused: Attempt
            onMain {deviated();paused=attempt("paused");host!!.pause()}
            await(paused)
            onMain {
                verify(paused.outcome.get()=="STOPPED" && paused.body.get()==null,"pause_completes_suspend")
                verify(!locations.registered && state().isNull("next"),"pause_no_resources_or_guidance")
            }
            lateinit var silent: Attempt
            onMain {deviated();silent=attempt("silent");time+=6000}
            // No status polling/controller.tick here: only the real Android Handler may stop this.
            await(silent)
            onMain {
                verify(silent.outcome.get()=="STOPPED" && silent.body.get()==null,"handler_detects_client_silence")
                verify(!locations.registered && !state().getBoolean("cleanup_pending"),"handler_releases_capture")
                host!!.dispose();val ready=host!!.load("new-view",bundle().put("route_version",2))
                repeat(3) {fix(oldFix)}
                verify(ready.getString("owner")=="new-view" && ready.getInt("route_version")==2 && !locations.registered,"old_callbacks_cannot_adopt_new_owner")
            }
            result.putString("result","PASS");result.putInt("checks",checks)
            result.putString("offline_voice","MUTED_NOT_TESTED")
            result.putString("scope","ANDROID_HANDLER_COROUTINE_SYNTHETIC_LOCATIONS_NO_GPS_NO_NETWORK_NO_MAP_NO_AUDIO")
            code=Activity.RESULT_OK
        } catch(error: Throwable) {
            result.putString("result","FAIL");result.putInt("checks",checks)
            result.putString("failure",error.message?.takeIf {it.matches(Regex("[a-z_]+"))} ?: "reroute_host_runtime")
        } finally {
            onMain {scope.cancel();host?.dispose()}
        }
        runner.finish(code,result)
    }
}
