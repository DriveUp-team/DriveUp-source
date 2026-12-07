package com.driveup.app.diagnostics

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import org.json.JSONObject

/** Platform-only instrumentation; optional private input stays inside the target app. */
class OfflineGuidanceInstrumentation : Instrumentation() {
    /** Report validation failures to the runner without crashing the Android main thread. */
    private fun onMain(block: ()->Unit) {
        var failure: Throwable?=null
        runOnMainSync {try {block()} catch(error: Throwable) {failure=error}}
        failure?.let {throw it}
    }
    private var savedNonce: String?=null
    private var savedDigest: String?=null
    private var webview=false
    private var rerouteHost=false
    private var serverPort=0
    private var serverSearch=""
    private var serverRoute=""
    private var recoveryPhase: String?=null
    private var backgroundReroute=false
    private var backgroundService=false
    private var uiLayout=false
    private var oauthCallback=false
    private var liveMapMotion=false
    override fun onCreate(arguments: Bundle?) {super.onCreate(arguments);liveMapMotion=arguments?.getString("live_map_motion")=="true";backgroundReroute=arguments?.getString("background_reroute")=="true";backgroundService=arguments?.getString("background_service")=="true";savedNonce=arguments?.getString("saved_nonce");savedDigest=arguments?.getString("saved_digest");webview=arguments?.getString("webview")=="true";rerouteHost=arguments?.getString("reroute_host")=="true";serverPort=arguments?.getString("server_port")?.toIntOrNull() ?: 0;serverSearch=arguments?.getString("server_search") ?: "";serverRoute=arguments?.getString("server_route") ?: "";recoveryPhase=arguments?.getString("recovery_phase");oauthCallback=arguments?.getString("oauth_callback")=="true";uiLayout=arguments?.getString("ui_layout")=="true";start()}
    override fun onStart() {
        if (recoveryPhase == "navigation-reconnect") { verifyReconnectWithoutAudio(this); return }
        if (recoveryPhase == "guidance-feedback") { GuidanceFeedbackInstrumentation(this).run(); return }
        if (recoveryPhase == "guide-segment") { GuidanceFeedbackInstrumentation(this).crossSegment(); return }
        if (liveMapMotion) { LiveMapMotionInstrumentation(this).run(); return }
        if (backgroundReroute) { OfflineBackgroundGuidanceInstrumentation(this).runReroute(); return }
        if (backgroundService) { OfflineBackgroundGuidanceInstrumentation(this).run(); return }
        if (uiLayout) { OfflineGuidanceUiInstrumentation(this).run(); return }
        if (oauthCallback) { OfflineOAuthCallbackInstrumentation(this).run(); return }
        if(serverPort!=0) {
            when (recoveryPhase) {
                "restart" -> OfflineWebBridgeInstrumentation(this).runRecovery(serverPort,serverSearch,serverRoute)
                "accounts" -> OfflineWebBridgeInstrumentation(this).runAccountRecovery(serverPort,serverSearch,serverRoute)
                "login-recovery" -> OfflineOAuthCallbackInstrumentation(this).run(serverPort)
                "home-abort-map" -> OfflineAvatarInstrumentation(this).run(serverPort, homeMapAbort = true)
                else -> OfflineServerRerouteInstrumentation(this).run(serverPort,serverSearch,serverRoute,recoveryPhase=="interrupt")
            }
            return
        }
        if(rerouteHost) {OfflineRerouteHostInstrumentation(this).run();return}
        if(webview) {OfflineWebBridgeInstrumentation(this).run(savedNonce ?: "",savedDigest ?: "");return}
        savedNonce?.let {runStored(it);return}
        val result=Bundle();var activity: OfflineGuidanceProbeActivity?=null;var checks=0;var code=Activity.RESULT_CANCELED
        fun checkCase(value: Boolean,label: String) {check(value) {label};checks++}
        try {
            activity=startActivitySync(Intent(targetContext,OfflineGuidanceProbeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as OfflineGuidanceProbeActivity
            val screen=activity
            fun state(): JSONObject {var value=JSONObject();onMain {value=screen.stateForTest()};return value}
            fun click(action: String) {onMain {screen.clickForTest(action)};waitForIdleSync()}
            checkCase(state().getString("state")=="READY" && state().getInt("synthetic_subscriptions")==0,"load_must_not_start")
            click("replay");repeat(20) {click("advance")}
            checkCase(state().getString("state")=="REPLAY_FINISHED","replay_terminal")
            checkCase(state().getString("completion_kind")=="REPLAY" && !state().getBoolean("synthetic_registered"),"replay_not_live_arrival")
            click("replay");checkCase(state().getString("state")=="REPLAY_FINISHED","terminal_cannot_restart")
            sendStatus(0,Bundle().apply {putString("phase","replay_verified")})
            click("load");click("live")
            checkCase(state().getString("state")=="STARTING" && state().isNull("next") && state().getInt("voice_events")==0,"live_start_waits_without_guidance")
            repeat(2) {click("startFix")}
            checkCase(state().getString("state")=="STARTING" && state().isNull("remaining_saved_sec"),"two_fixes_not_ready")
            click("startFix")
            checkCase(state().getString("state")=="RUNNING","three_fixes_start_guidance")
            val beforeRecovery=state().getInt("synthetic_subscriptions")
            onMain {screen.loseQualityForTest()};waitForIdleSync()
            checkCase(state().getString("state")=="LOCATION_UNCERTAIN" && state().getString("location_recovery")=="WAIT" && state().isNull("next") && state().isNull("remaining_geometry_m") && state().isNull("remaining_saved_sec"),"uncertainty_hides_guidance")
            repeat(3) {click("startFix")}
            checkCase(state().getString("state")=="RUNNING" && state().getInt("synthetic_subscriptions")==beforeRecovery,"recovery_reuses_subscription")
            repeat(6) {click("advance")}
            checkCase(state().getString("state")=="STOPPED" && state().getString("location_issue")=="POSITION_EXPIRED" && !state().getBoolean("synthetic_registered"),"expired_fix_stops_collection")
            click("startFix")
            checkCase(state().getString("state")=="STOPPED" && !state().getBoolean("synthetic_registered"),"late_fix_cannot_restart")
            click("live")
            checkCase(state().getString("state")=="STARTING" && state().getInt("synthetic_subscriptions")==beforeRecovery+1,"explicit_restart_reacquires")
            click("stop")
            checkCase(state().getString("state")=="STOPPED" && !state().getBoolean("synthetic_registered"),"starting_can_stop")
            sendStatus(0,Bundle().apply {putString("phase","live_recovery_verified")})
            click("load");click("live");repeat(3) {click("startFix")}
            click("progress")
            checkCase(state().getString("state")=="RUNNING","one_end_fix_not_arrival")
            repeat(2) {click("endFix")}
            checkCase(state().getString("state")=="ARRIVAL_ESTIMATED" && state().getString("completion_kind")=="ARRIVAL_ESTIMATE","live_condition_estimate")
            checkCase(!state().getBoolean("synthetic_registered") && state().isNull("next"),"arrival_releases_and_hides")
            sendStatus(0,Bundle().apply {putString("phase","synthetic_arrival_verified")})
            click("load");click("live");click("failCleanup")
            checkCase(state().getBoolean("cleanup_pending") && state().getBoolean("synthetic_registered"),"cleanup_failure_visible")
            val subscriptions=state().getInt("synthetic_subscriptions")
            click("replay");click("live")
            checkCase(state().getInt("synthetic_subscriptions")==subscriptions,"cleanup_blocks_new_subscription")
            click("cleanup")
            checkCase(!state().getBoolean("cleanup_pending") && !state().getBoolean("synthetic_registered"),"explicit_cleanup_recovers")
            checkCase(state().getString("state")=="STOPPED","cleanup_does_not_resume")
            sendStatus(0,Bundle().apply {putString("phase","cleanup_verified")})
            click("live")
            val stoppedBefore=screen.stoppedCount
            targetContext.startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            val deadline=SystemClock.uptimeMillis()+5000
            while(screen.stoppedCount==stoppedBefore && SystemClock.uptimeMillis()<deadline) SystemClock.sleep(50)
            waitForIdleSync()
            checkCase(screen.stoppedCount>stoppedBefore,"android_onstop_delivered")
            checkCase(state().getString("state")=="STOPPED" && !state().getBoolean("synthetic_registered"),"background_stops_resources")
            val resumedBefore=screen.resumedCount
            targetContext.startActivity(Intent(targetContext,OfflineGuidanceProbeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
            val resumeDeadline=SystemClock.uptimeMillis()+5000
            while(screen.resumedCount==resumedBefore && SystemClock.uptimeMillis()<resumeDeadline) SystemClock.sleep(50)
            waitForIdleSync()
            checkCase(screen.resumedCount>resumedBefore,"android_resume_delivered")
            checkCase(state().getString("state")=="STOPPED","resume_does_not_restart")
            click("tts")
            var voice="PENDING";val voiceDeadline=SystemClock.uptimeMillis()+10000
            while(voice=="PENDING" && SystemClock.uptimeMillis()<voiceDeadline) {
                onMain {voice=screen.voiceResultForTest()};if(voice=="PENDING") SystemClock.sleep(100)
            }
            result.putString("offline_voice",voice)
            click("stop")
            checkCase(!state().getBoolean("cleanup_pending"),"native_voice_close")
            result.putString("result","PASS");result.putInt("checks",checks)
            result.putString("scope","ANDROID_RUNTIME_SYNTHETIC_NO_MAP_NO_GPS_NO_NETWORK_NO_AUDIO_CHECK")
            code=Activity.RESULT_OK
        } catch (error: Throwable) {
            result.putString("result","FAIL");result.putString("failure",if(error is IllegalStateException) error.message?.takeIf {it.matches(Regex("[a-z_]+"))} ?: "runtime_state" else error.javaClass.simpleName)
            result.putInt("checks",checks)
        } finally {
            activity?.let {screen->onMain {screen.finish()}}
        }
        finish(code,result)
    }

    private fun runStored(nonce: String) {
        val result=Bundle();var screen: OfflineGuidanceProbeActivity?=null;var checks=0;var code=Activity.RESULT_CANCELED
        fun verify(value: Boolean,label: String) {check(value) {label};checks++}
        try {
            val activity=startActivitySync(Intent(targetContext,OfflineGuidanceProbeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as OfflineGuidanceProbeActivity
            screen=activity
            fun state(): JSONObject {var value=JSONObject();onMain {value=activity.stateForTest()};return value}
            fun click(action: String) {onMain {activity.clickForTest(action)};waitForIdleSync()}
            onMain {activity.loadStoredForTest(nonce,checkNotNull(savedDigest))}
            val saved=activity.storedSelectionForTest()
            fun same(value: JSONObject)=value.getString("search_id")==saved.searchId && value.getString("route_id")==saved.routeId && value.getLong("route_version")==saved.version
            verify(same(state()) && state().getString("state")=="READY" && state().getInt("synthetic_subscriptions")==0,"stored_ready_no_auto_start")
            click("replay")
            verify(state().getString("source")=="REPLAY" && state().getString("state")=="RUNNING","stored_replay_only")
            val plan=GuideProgressPlan.create(saved,MatchToken(1,saved.searchId,saved.routeId,saved.version,ProbeSource.REPLAY))
            val frames=kotlin.math.ceil(plan.geometryLengthM/10.0).toInt()+10
            check(frames in 1..5000) {"stored_frame_budget"}
            var identity=true;var matched=false;var nextFromSaved=false;var duplicateSafe=true;var finished=false
            for(batch in 0..(frames/16)) {
                onMain {
                    repeat(minOf(16,frames-batch*16)) {
                        if(!finished) {
                            activity.clickForTest("advance")
                            val current=activity.stateForTest();identity=identity && same(current)
                            matched=matched || current.getString("match")=="MATCHED"
                            current.optJSONObject("next")?.let {next ->
                                nextFromSaved=nextFromSaved || saved.guides.any {it.id==next.getString("id") && it.text==next.getString("text")}
                            }
                            duplicateSafe=duplicateSafe && current.getInt("voice_events")==activity.stateForTest().getInt("voice_events")
                            finished=current.getString("state")=="REPLAY_FINISHED"
                        }
                    }
                }
                waitForIdleSync();if(finished) break
            }
            verify(identity,"stored_identity_preserved")
            verify(matched,"stored_geometry_matched")
            verify(nextFromSaved,"next_uses_saved_guides")
            verify(duplicateSafe,"same_clock_voice_not_duplicated")
            verify(finished && state().getString("completion_kind")=="REPLAY","stored_finish_is_replay")
            verify(!state().getBoolean("synthetic_registered") && !state().getBoolean("cleanup_pending") && state().isNull("next"),"stored_finish_releases")
            click("replay");verify(state().getString("state")=="REPLAY_FINISHED","stored_terminal_start_blocked")
            click("savedGuides");verify(state().getBoolean("all_stored_guides_checked"),"all_saved_guides_ordered_no_duplicates")
            click("stop");verify(state().getString("completion_kind")=="REPLAY","stored_stop_preserves_kind")
            verify(state().getInt("synthetic_subscriptions")==0,"stored_never_subscribes_live")
            result.putString("result","PASS");result.putInt("checks",checks)
            result.putString("offline_voice","MUTED_NOT_TESTED")
            result.putString("scope","ANDROID_RUNTIME_PRIVATE_SAVED_ROUTE_SYNTHETIC_POSITIONS_NO_MAP_NO_GPS_NO_NETWORK_NO_AUDIO_CHECK")
            code=Activity.RESULT_OK
        } catch(error: Throwable) {
            result.putString("result","FAIL");result.putInt("checks",checks)
            result.putString("failure",if(error is IllegalStateException) error.message?.takeIf {it.matches(Regex("[a-z_]+"))} ?: "runtime_state" else error.javaClass.simpleName)
        } finally {screen?.let {activity->onMain {activity.finish()}}}
        finish(code,result)
    }
}
