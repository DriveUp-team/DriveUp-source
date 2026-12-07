package com.driveup.app.diagnostics

import android.app.Activity
import android.app.Instrumentation
import android.os.Bundle
import com.driveup.app.BuildConfig
import com.driveup.app.cancellableJsonHttp
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Real Android HTTP -> isolated FastAPI/SQLite. Provider, clock, locations and voice are synthetic. */
class OfflineServerRerouteInstrumentation(private val runner: Instrumentation) {
    private fun onMain(block: ()->Unit) {
        var failure: Throwable?=null
        runner.runOnMainSync {try {block()} catch(error: Throwable) {failure=error}}
        failure?.let {throw it}
    }
    private class Locations : LiveRouteLocationSource {
        var registered=false;var subscriptions=0
        lateinit var fix: (CapturedFix)->Unit
        override fun precise()=true
        override fun subscribe(onFix: (CapturedFix)->Unit,onUnavailable: ()->Unit) {check(!registered);registered=true;subscriptions++;fix=onFix}
        override fun unsubscribe() {registered=false}
    }
    fun run(port: Int,search: String,route: String,awaitForceStop: Boolean = false) {
        val result=Bundle();var code=Activity.RESULT_CANCELED;var checks=0
        var host: DebugNativeGuidanceHost?=null;var time=0L;val locations=Locations()
        fun verify(value: Boolean,label: String) {check(value) {label};checks++}
        fun http(path: String,method: String="GET",body: JSONObject?=null): JSONObject = runBlocking {
            // Fixed loopback host only; the runner owns this one adb reverse mapping.
            cancellableJsonHttp({URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection},method,body,"")
        }
        fun state()=checkNotNull(host).command("server-probe","status",JSONObject())
        fun newHost(): DebugNativeGuidanceHost {
            val voice=ReplayVoiceGate().apply {mute(true)}
            return DebugNativeGuidanceHost.forOfflineProbe(EmbeddedGuidanceController(
                locations,voice,{},{},{voice.mute(it)},
                {JSONObject().put("ready",false).put("muted",true).put("status","SYNTHETIC_MUTED").put("cleanup_pending",false)},
            ) {time})
        }
        try {
            check(BuildConfig.OFFLINE_GUIDANCE_PROBE && port in 1024..65535) {"probe_loopback_only"}
            check(search.matches(Regex("[a-zA-Z0-9-]{1,80}")) && route.matches(Regex("[a-zA-Z0-9_.:-]{1,128}"))) {"selection_format"}
            verify(http("/health").let {it.getString("mode")=="kakao" && it.getString("authentication")=="DEMO_ONLY"},"isolated_server_health")
            val initial=http("/api/v1/replay/guidance?search_id=$search&route_id=$route&route_version=1")
            val saved=SavedReplaySelection.parse(initial.toString())
            verify(saved.searchId==search && saved.routeId==route && saved.version==1L && saved.guides.size==3,"server_saved_guidance_parses")
            val attemptsPath="/api/v1/debug/navigation-attempts"
            fun startBody(request: String, source: String, selection: SavedReplaySelection) = JSONObject()
                .put("request_id",request).put("search_id",selection.searchId)
                .put("route_id",selection.routeId).put("location_source",source)
            fun version(value: Int) = JSONObject().put("route_version",value)
            val liveStart=startBody("live-start","LIVE",saved)
            val live=http(attemptsPath,"POST",liveStart)
            val livePath="$attemptsPath/${live.getString("id")}"
            verify(live.getString("state")=="READY" && live.getInt("route_version")==1 &&
                live.getString("location_source")=="LIVE","server_attempt_ready")
            verify(http(attemptsPath,"POST",liveStart).toString()==live.toString(),"duplicate_start_same_attempt")
            onMain {
                host=newHost()
                verify(host!!.load("server-probe",initial).getString("state")=="READY" && !locations.registered,"server_bundle_no_auto_start")
                host!!.command("server-probe","start",JSONObject().put("source","LIVE").put("search_id",search).put("route_id",route).put("route_version",1))
                repeat(3) {time+=1000;locations.fix(CapturedFix(37.0,127.0,time,1f,0f,null,false));state()}
                verify(state().getString("state")=="RUNNING","synthetic_start_matches_location")
            }
            verify(http("$livePath/matched","POST",version(1)).getString("state")=="NAVIGATING","server_records_matched")
            onMain {
                repeat(3) {time+=1000;locations.fix(CapturedFix(37.0,127.001,time,1f,0f,null,false));state()}
                verify(state().getString("state")=="REROUTE_REQUIRED" && !locations.registered,"synthetic_deviation_stops_old_guidance")
            }
            var body=JSONObject()
            onMain {
                body=host!!.beginReroute("server-probe","server-request")
                verify(body.has("origin") && body.getInt("route_version")==1 && !state().has("origin"),"native_only_reroute_origin")
            }
            body.put("generation",live.getInt("reroute_generation"))
            val response=http("$livePath/reroute","POST",body)
            verify(response.getInt("base_route_version")==1 && response.getString("request_id")=="server-request" &&
                response.getJSONObject("bundle").getInt("route_version")==1 && response.getJSONObject("bundle").getString("search_id")!=search,"real_http_reroute_identity")
            val serverReplacement=response.getJSONObject("attempt")
            verify(serverReplacement.getString("id")==live.getString("id") && serverReplacement.getInt("route_version")==2 &&
                serverReplacement.getString("state")=="READY","server_reroute_advances_same_attempt")
            val replacement=response.getJSONObject("bundle")
            val nextSaved=SavedReplaySelection.parse(replacement.toString())
            val original=initial.getJSONObject("request_snapshot")
            verify(nextSaved.guides==saved.guides && nextSaved.geometry==saved.geometry &&
                replacement.getJSONObject("request_snapshot").getJSONObject("destination").toString()==original.getJSONObject("destination").toString() &&
                replacement.getJSONObject("request_snapshot").getJSONObject("preferences").getInt("left_turn")==4,"complete_guides_and_original_context_preserved")
            onMain {
                val prepared=host!!.completeReroute("server-probe","server-request",response)
                verify(prepared.getInt("route_version")==2 && prepared.getString("search_id")==nextSaved.searchId &&
                    prepared.getString("state")=="READY" && !locations.registered &&
                    prepared.getInt("route_version")==serverReplacement.getInt("route_version"),"server_and_app_version_aligned")
                var rejected=false
                try {host!!.command("server-probe","start",JSONObject().put("source","LIVE").put("search_id",search).put("route_id",route).put("route_version",1))} catch(_: IllegalArgumentException) {rejected=true}
                verify(rejected && !locations.registered,"old_version_start_rejected")
                rejected=false
                try {host!!.completeReroute("server-probe","server-request",response)} catch(_: IllegalArgumentException) {rejected=true}
                verify(rejected && state().getInt("route_version")==2,"duplicate_cannot_reapply_old_response")
                verify(host!!.command("server-probe","stop",JSONObject()).getString("state")=="STOPPED" &&
                    !locations.registered,"local_stop_releases_before_server")
            }
            val stop=version(1).put("outcome","ABORTED")
            val stopped=http("$livePath/finish","POST",stop)
            verify(stopped.getString("state")=="ABORTED" && stopped.getInt("route_version")==2,
                "server_stop_survives_version_change")
            verify(http("$livePath/finish","POST",stop).toString()==stopped.toString(),"duplicate_stop_same_result")
            val replay=http(attemptsPath,"POST",startBody("replay-start","REPLAY",nextSaved))
            val replayPath="$attemptsPath/${replay.getString("id")}"
            verify(replay.getString("id")!=live.getString("id") && replay.getString("location_source")=="REPLAY" &&
                replay.getInt("route_version")==1,"replay_starts_separate_attempt")
            onMain {
                host!!.load("server-probe",replacement)
                host!!.command("server-probe","start",JSONObject().put("source","REPLAY").put("search_id",nextSaved.searchId).put("route_id",nextSaved.routeId).put("route_version",1))
                repeat(3) {time+=1000;state()}
                verify(state().getString("state")=="RUNNING" && state().getString("match")=="MATCHED","replay_route_matched")
            }
            verify(http("$replayPath/matched","POST",version(1)).getString("state")=="NAVIGATING","server_records_replay_progress")
            onMain {
                repeat(40) {time+=1000;state()}
                verify(state().getString("state")=="REPLAY_FINISHED" && state().getString("completion_kind")=="REPLAY","http_replacement_replay_finishes")
                verify(state().getInt("route_version")==1 && state().isNull("next") && !state().getBoolean("cleanup_pending") &&
                    !locations.registered && locations.subscriptions==1,"replacement_replay_no_live_subscription_or_stale_guidance")
            }
            verify(http("$replayPath/finish","POST",version(1).put("outcome","REPLAY_FINISHED"))
                .getString("state")=="REPLAY_FINISHED","server_records_replay_end")
            verify(http("$attemptsPath/active").isNull("attempt"),"completed_attempts_not_active")

            val orphan=http(attemptsPath,"POST",startBody("before-exit","LIVE",nextSaved))
            val orphanPath="$attemptsPath/${orphan.getString("id")}"
            onMain {
                host!!.load("server-probe",replacement)
                host!!.command("server-probe","start",JSONObject().put("source","LIVE"))
                repeat(3) {time+=1000;locations.fix(CapturedFix(37.0,127.0,time,1f,0f,null,false));state()}
                verify(state().getString("state")=="RUNNING" && locations.registered,"interrupted_attempt_runs_locally")
            }
            verify(http("$orphanPath/matched","POST",version(1)).getString("state")=="NAVIGATING",
                "interrupted_attempt_runs_on_server")
            if (awaitForceStop) {
                // Leave both the local controller and its server attempt running for the host to kill.
                CountDownLatch(1).await(75, TimeUnit.SECONDS)
                error("expected_external_force_stop")
            }
            onMain {
                // Simulate a lost client without sending the server a finish request.
                host!!.dispose()
                host=null
            }
            val retained=http("$attemptsPath/active").getJSONObject("attempt")
            verify(retained.getString("id")==orphan.getString("id") && retained.getString("state")=="NAVIGATING",
                "recreated_client_finds_unfinished_attempt")
            onMain {
                val subscriptions=locations.subscriptions
                host=newHost()
                val prepared=host!!.load("server-probe",replacement)
                verify(prepared.getString("state")=="READY" && !locations.registered &&
                    locations.subscriptions==subscriptions,"recreated_client_does_not_resume")
            }
            val retainedPath="$attemptsPath/${retained.getString("id")}"
            val abortRetained=version(retained.getInt("route_version")).put("outcome","ABORTED")
            verify(http("$retainedPath/finish","POST",abortRetained).getString("state")=="ABORTED" &&
                http("$attemptsPath/active").isNull("attempt"),"explicit_stop_clears_unfinished_attempt")
            val fresh=http(attemptsPath,"POST",startBody("after-exit","LIVE",nextSaved))
            verify(fresh.getString("id")!=retained.getString("id") && fresh.getString("state")=="READY" &&
                fresh.getInt("route_version")==1,"fresh_start_after_recovery")
            http("$retainedPath/finish","POST",abortRetained)
            verify(http("$attemptsPath/active").getJSONObject("attempt").getString("id")==fresh.getString("id"),
                "late_stop_preserves_fresh_attempt")
            val freshPath="$attemptsPath/${fresh.getString("id")}"
            verify(http("$freshPath/finish","POST",version(1).put("outcome","ABORTED")).getString("state")=="ABORTED" &&
                http("$attemptsPath/active").isNull("attempt"),"recovery_probe_leaves_no_active_attempt")
            result.putString("result","PASS");result.putInt("checks",checks)
            result.putString("scope","REAL_ANDROID_HTTP_FASTAPI_SQLITE_SYNTHETIC_PROVIDER_LOCATION_NO_WEBVIEW_MAP_GPS_AUDIO")
            code=Activity.RESULT_OK
        } catch(error: Throwable) {
            result.putString("result","FAIL");result.putInt("checks",checks)
            result.putString("failure",error.message?.takeIf {it.matches(Regex("[a-z_]+"))} ?: "server_roundtrip_runtime")
        } finally {onMain {host?.dispose()}}
        runner.finish(code,result)
    }
}
