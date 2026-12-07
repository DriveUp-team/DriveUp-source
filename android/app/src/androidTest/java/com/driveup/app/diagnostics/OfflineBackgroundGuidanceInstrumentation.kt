package com.driveup.app.diagnostics

import android.app.Activity
import android.app.Instrumentation
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicReference

/** Real location foreground service, screen-off and notification actions; GPS/TTS are doubles. */
class OfflineBackgroundGuidanceInstrumentation(private val runner: Instrumentation) {
    private fun main(block: ()->Unit) {
        var failure: Throwable?=null
        runner.runOnMainSync {try {block()} catch(error: Throwable) {failure=error}}
        failure?.let {throw it}
    }
    private class Locations: LiveRouteLocationSource {
        @Volatile var registered=false
        var subscriptions=0;var removals=0;var failRemoval=false
        lateinit var callback: (CapturedFix)->Unit
        override fun precise()=true
        override fun subscribe(onFix: (CapturedFix)->Unit,onUnavailable: ()->Unit) {check(!registered);registered=true;subscriptions++;callback=onFix}
        override fun unsubscribe() {if(registered && failRemoval) error("synthetic_cleanup_failure");if(registered) removals++;registered=false}
    }
    private fun bundle(version: Int)=JSONObject("""{"schema":1,"search_id":"synthetic-search","route_id":"synthetic-route","route_version":$version,
        "route_source":"REAL","location_source":"REPLAY","observed_date":"synthetic",
        "raw_route":{"result_code":0,"summary":{"distance":600,"duration":60},"sections":[{"distance":600,
        "roads":[{"vertexes":[127,37,127,37.0027,127,37.0054]}],"guides":[
        {"type":100,"guidance":"합성 출발","x":127,"y":37,"distance":0,"road_index":0},
        {"type":1,"guidance":"합성 좌회전","x":127,"y":37.0027,"distance":300,"road_index":0},
        {"type":101,"guidance":"합성 목적지","x":127,"y":37.0054,"distance":300,"road_index":-1}]}]}}""")
    fun run() {
        var checks=0;var code=Activity.RESULT_CANCELED;val result=Bundle()
        val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
        var screen: Activity?=null
        val locations=Locations()
        var hostReady=false
        lateinit var host: DebugNativeGuidanceHost
        lateinit var controller: EmbeddedGuidanceController
        fun verify(value: Boolean,label: String) {check(value) {label};checks++}
        fun await(label: String,predicate: ()->Boolean) {
            val deadline=SystemClock.uptimeMillis()+6000
            while(!predicate() && SystemClock.uptimeMillis()<deadline) SystemClock.sleep(50)
            check(predicate()) {label}
        }
        val manager=runner.targetContext.getSystemService(NotificationManager::class.java)
        fun action(): PendingIntent=manager.activeNotifications.single {it.id==1041}.notification.actions.single().actionIntent
        fun start(version: Int) {
            val outcome=AtomicReference("PENDING")
            main {
                host.load("service-view",bundle(version))
                scope.launch {
                    try {
                        val payload=JSONObject().put("source","LIVE").put("search_id","synthetic-search")
                            .put("route_id","synthetic-route").put("route_version",version)
                        val state=BackgroundGuidanceService.start(runner.targetContext,host,"service-view",payload)
                        outcome.set(if(state.getBoolean("background_active")) "ACTIVE" else "FAILED")
                    } catch(_: Exception) {outcome.set("FAILED")}
                }
            }
            await("service_start_timeout") {outcome.get()!="PENDING"}
            check(outcome.get()=="ACTIVE") {"service_start_failed"}
        }
        try {
            screen=runner.startActivitySync(Intent(runner.targetContext,OfflineGuidanceProbeActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            main {
                val voice=ReplayVoiceGate().apply {mute(true)}
                controller=EmbeddedGuidanceController(locations,voice,{},{},{voice.mute(it)},
                    {JSONObject().put("ready",false).put("muted",true).put("status","SYNTHETIC_MUTED").put("cleanup_pending",false)}) {SystemClock.elapsedRealtime()}
                host=DebugNativeGuidanceHost.forOfflineProbe(controller);hostReady=true
            }
            start(1)
            verify(manager.activeNotifications.any {it.id==1041 && it.isOngoing},"ongoing_notification")
            val oldAction=action()
            runner.targetContext.startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            runner.uiAutomation.executeShellCommand("input keyevent 223").close()
            repeat(9) {
                SystemClock.sleep(1000)
                main {locations.callback(CapturedFix(37.0,127.0,SystemClock.elapsedRealtime(),1f,0f,null,false))}
            }
            main {
                verify(controller.observe().getString("state")=="RUNNING","screen_off_without_ui_heartbeat")
                verify(locations.subscriptions==1 && locations.registered,"one_subscription")
                host.pauseForUi()
                verify(controller.active,"ui_pause_keeps_service")
            }
            main {locations.failRemoval=true}
            oldAction.send()
            await("cleanup_pending_notification") {manager.activeNotifications.any {it.id==1041 && it.notification.extras.getString("android.title")?.contains("자원 정리 중")==true}}
            main {
                verify(!controller.active && locations.registered && controller.cleanupPending,"cleanup_failure_blocks_guidance")
                verify(controller.observe().isNull("next"),"cleanup_failure_hides_old_instruction")
                locations.failRemoval=false
            }
            await("notification_stop_timeout") {!locations.registered && manager.activeNotifications.none {it.id==1041}}
            main {
                verify(!controller.active && locations.removals==1,"notification_releases_locations")
                verify(controller.observe().isNull("next") && !controller.cleanupPending,"notification_clears_guidance")
            }
            runner.uiAutomation.executeShellCommand("input keyevent 224").close()
            runner.targetContext.startActivity(Intent(runner.targetContext,OfflineGuidanceProbeActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
            SystemClock.sleep(1000);runner.waitForIdleSync()
            start(2)
            main {
                var rejected=false
                try {host.command("service-view","start",JSONObject().put("source","REPLAY"))}
                catch(_: IllegalArgumentException) {rejected=true}
                verify(rejected && controller.active && controller.observe().getString("source")=="LIVE","service_cannot_be_replaced_by_replay")
            }
            oldAction.send();SystemClock.sleep(300)
            main {verify(controller.active && controller.observe().getInt("route_version")==2,"stale_notification_cannot_stop_new_route")}
            main {
                var rejected=false
                try {host.command("service-view","stop",JSONObject().put("search_id","synthetic-search").put("route_id","synthetic-route").put("route_version",1))}
                catch(_: IllegalArgumentException) {rejected=true}
                verify(rejected && controller.active && locations.registered,"stale_bridge_stop_cannot_stop_new_route")
            }
            action().send()
            await("second_stop_timeout") {!locations.registered && manager.activeNotifications.none {it.id==1041}}
            main {verify(locations.subscriptions==2 && locations.removals==2 && !controller.cleanupPending,"second_stop_clean")}
            SystemClock.sleep(300)
            main {verify(!controller.active && !locations.registered,"no_automatic_restart")}
            result.putString("result","PASS");result.putInt("checks",checks);result.putString("offline_voice","MUTED_NOT_TESTED")
            code=Activity.RESULT_OK
        } catch(error: Throwable) {result.putString("result","FAIL");result.putString("failure",error.message?.takeIf {it.matches(Regex("[a-z_]{1,79}"))} ?: "background_service_assertion");result.putInt("checks",checks)}
        finally {
            runner.uiAutomation.executeShellCommand("input keyevent 224").close()
            main {scope.cancel();if(hostReady) host.dispose();screen?.finish()}
        }
        runner.finish(code,result)
    }
    fun runReroute() {
        var checks=0;var code=Activity.RESULT_CANCELED;val result=Bundle()
        val scope=CoroutineScope(SupervisorJob()+Dispatchers.Main.immediate)
        var screen: Activity?=null;var host: DebugNativeGuidanceHost?=null
        val locations=Locations()
        lateinit var controller: EmbeddedGuidanceController
        val pending=AtomicReference<kotlinx.coroutines.CompletableDeferred<JSONObject>?>(null)
        val request=AtomicReference<JSONObject?>(null)
        val requests=java.util.concurrent.atomic.AtomicInteger(0)
        fun verify(value: Boolean,label: String) {check(value) {label};checks++}
        fun await(label: String,predicate: ()->Boolean) {
            val until=SystemClock.uptimeMillis()+6000
            while(!predicate() && SystemClock.uptimeMillis()<until) SystemClock.sleep(30)
            check(predicate()) {label}
        }
        fun state(): JSONObject {var value=JSONObject();main {value=controller.observe()};return value}
        fun fix(longitude: Double=127.002,latitude: Double=37.0001) {
            SystemClock.sleep(160)
            main {if(locations.registered) locations.callback(CapturedFix(latitude,longitude,SystemClock.elapsedRealtime(),1f,0f,null,false))}
        }
        fun newer(body: JSONObject): JSONObject {
            val raw=bundle(1).put("search_id","synthetic-next-"+body.getLong("route_version"))
            val section=raw.getJSONObject("raw_route").getJSONArray("sections").getJSONObject(0)
            section.getJSONArray("roads").getJSONObject(0).put("vertexes",org.json.JSONArray("[127.002,37.0001,127.002,37.0027,127,37.0054]"))
            val guides=section.getJSONArray("guides")
            guides.getJSONObject(0).put("x",127.002).put("y",37.0001)
            guides.getJSONObject(1).put("x",127.002)
            return JSONObject().put("owner",body.getString("owner")).put("request_id",body.getString("request_id"))
                .put("base_search_id",body.getString("search_id")).put("base_route_id",body.getString("route_id"))
                .put("base_route_version",body.getLong("route_version")).put("bundle",raw)
        }
        val manager=runner.targetContext.getSystemService(NotificationManager::class.java)
        fun stopFromNotification() {manager.activeNotifications.single {it.id==1041}.notification.actions.single().actionIntent.send()}
        fun start(failing: Boolean=false) {
            val started=AtomicReference("PENDING")
            main {
                val h=checkNotNull(host);h.load("service-view",bundle(1));h.uiVisibility(false)
                h.configureBackgroundReroute {body ->
                    requests.incrementAndGet();request.set(JSONObject(body.toString()))
                    if(failing) error("synthetic_network_failure")
                    val reply=kotlinx.coroutines.CompletableDeferred<JSONObject>();pending.set(reply);reply.await()
                }
                scope.launch {
                    try {BackgroundGuidanceService.start(runner.targetContext,h,"service-view",JSONObject().put("source","LIVE"));started.set("ACTIVE")}
                    catch(_: Exception) {started.set("FAILED")}
                }
            }
            await("start_timeout") {started.get()!="PENDING"};check(started.get()=="ACTIVE") {"service_start_failed"}
        }
        try {
            screen=runner.startActivitySync(Intent(runner.targetContext,OfflineGuidanceProbeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            main {
                val voice=ReplayVoiceGate().apply {mute(true)}
                controller=EmbeddedGuidanceController(locations,voice,{},{},{voice.mute(it)},
                    {JSONObject().put("ready",true).put("muted",true).put("status","SYNTHETIC_MUTED").put("cleanup_pending",false)}) {SystemClock.elapsedRealtime()}
                host=DebugNativeGuidanceHost.forOfflineProbe(controller)
            }
            start()
            runner.targetContext.startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            runner.uiAutomation.executeShellCommand("input keyevent 223").close()
            repeat(3) {fix(127.0,37.0)}
            await("initial_match") {state().getString("state")=="RUNNING"}
            lateinit var oldFix: (CapturedFix)->Unit
            main {oldFix=locations.callback}
            repeat(3) {fix()}
            await("native_capture_started") {state().getString("state")=="REROUTE_LOCATING"}
            main {verify(controller.observe().isNull("next"),"old_instruction_hidden_during_reroute")}
            repeat(3) {fix()}
            await("native_request") {pending.get()!=null}
            val body=checkNotNull(request.get())
            verify(body.getLong("route_version")==1L && body.getLong("stored_route_version")==1L && body.has("origin"),"native_base_and_fix")
            verify(requests.get()==1 && !locations.registered,"one_request_after_capture_release")
            pending.getAndSet(null)!!.complete(newer(body))
            await("new_version_starting") {state().getLong("route_version")==2L && state().getString("state")=="STARTING"}
            repeat(3) {fix()}
            await("new_version_running") {state().getString("state")=="RUNNING"}
            verify(locations.subscriptions==3 && locations.removals==2,"one_new_live_subscription")
            main {oldFix(CapturedFix(37.0,127.0,SystemClock.elapsedRealtime(),1f,0f,null,false))}
            verify(state().getLong("route_version")==2L && state().getString("state")=="RUNNING","old_fix_cannot_change_new_version")
            repeat(6) {SystemClock.sleep(850);fix()}
            verify(state().getString("state")=="RUNNING" && requests.get()==1,"background_restart_without_ui_heartbeat")
            main {
                val h=checkNotNull(host);h.uiVisibility(true);h.presentationReady(false)
                verify(controller.observe().isNull("next") && controller.observe().isNull("remaining_geometry_m") && controller.active,"resume_blocks_old_presentation_without_stopping_gps")
                val selected=h.command("service-view","sync",JSONObject())
                verify(selected.getLong("route_version")==2L && selected.getJSONArray("geometry").length()==3 && !selected.has("raw_route") && !selected.has("origin"),"sync_only_current_selection")
                val points=listOf(com.driveup.app.MapPoint(37.0001,127.002),com.driveup.app.MapPoint(37.0027,127.002),com.driveup.app.MapPoint(37.0054,127.0))
                val map=com.driveup.app.NativeRouteState("service-view",10,"REAL",routes=listOf(com.driveup.app.MapCandidate("synthetic-route",points)),selectedRouteId="synthetic-route",guidanceVersion=1)
                verify(!h.matchesMap("service-view",map) && h.matchesMap("service-view",map.copy(guidanceVersion=2)),"same_geometry_old_version_blocked")
                h.presentationReady(true)
                verify(controller.active && locations.subscriptions==3,"presentation_resume_reuses_subscription")
                h.uiVisibility(false)
            }
            repeat(3) {fix(127.005)}
            await("second_capture") {state().getString("state")=="REROUTE_LOCATING"}
            repeat(3) {fix(127.005)}
            await("second_request") {pending.get()!=null && requests.get()==2}
            val late=pending.getAndSet(null)!!;val lateBody=checkNotNull(request.get())
            stopFromNotification()
            await("stop_while_request_pending") {!locations.registered && manager.activeNotifications.none {it.id==1041}}
            late.complete(newer(lateBody));SystemClock.sleep(350)
            verify(state().getLong("route_version")==2L && !controller.active && !locations.registered,"late_reply_after_stop_discarded")
            verify(!controller.cleanupPending,"cancelled_request_resources_clean")
            runner.uiAutomation.executeShellCommand("input keyevent 224").close()
            runner.targetContext.startActivity(Intent(runner.targetContext,OfflineGuidanceProbeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
            SystemClock.sleep(1000);runner.waitForIdleSync()
            requests.set(0);start(true)
            repeat(3) {fix(127.0,37.0)}
            await("retry_setup_match") {state().getString("state")=="RUNNING"}
            repeat(3) {fix()}
            val until=SystemClock.uptimeMillis()+40000
            while((requests.get()<3 || manager.activeNotifications.any {it.id==1041}) && SystemClock.uptimeMillis()<until) {fix();SystemClock.sleep(90)}
            verify(requests.get()==3 && manager.activeNotifications.none {it.id==1041},"retry_cap_three_then_service_stops")
            verify(!controller.active && !locations.registered && !controller.cleanupPending,"failed_reroutes_leave_no_subscription")
            verify(state().getLong("route_version")==1L && state().isNull("next"),"failure_never_installs_fake_route")
            SystemClock.sleep(1200)
            verify(requests.get()==3 && !locations.registered,"failed_service_does_not_retry_forever")
            result.putString("result","PASS");result.putInt("checks",checks);result.putString("offline_voice","MUTED_NOT_TESTED");code=Activity.RESULT_OK
        } catch(error: Throwable) {
            result.putString("result","FAIL");result.putString("failure",error.message?.takeIf {it.matches(Regex("[a-z_]{1,79}"))} ?: "background_reroute_assertion");result.putInt("checks",checks)
        } finally {
            runner.uiAutomation.executeShellCommand("input keyevent 224").close()
            main {scope.cancel();host?.dispose();screen?.finish()}
        }
        runner.finish(code,result)
    }

}
