package com.driveup.app.diagnostics

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import com.driveup.app.Api
import com.driveup.app.BuildConfig
import com.driveup.app.DesignPreviewActivity
import com.driveup.app.cancellableJsonHttp
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.CancellationException
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/** Real bundled WebView and native bridge with an in-memory fixture or the isolated loopback server. */
class OfflineWebBridgeInstrumentation(private val host: Instrumentation) {
    private val targetContext get()=host.targetContext
    private fun onMain(block: ()->Unit) {
        var failure: Throwable?=null
        host.runOnMainSync {try {block()} catch(error: Throwable) {failure=error}}
        failure?.let {throw it}
    }
    private fun findWeb(view: View): WebView? {
        if(view is WebView) return view
        if(view is ViewGroup) for(i in 0 until view.childCount) findWeb(view.getChildAt(i))?.let {return it}
        return null
    }
    fun run(nonce: String,digest: String) =
        runBridge { OfflineStoredInput.read(targetContext.cacheDir,nonce,digest) }

    private fun loopbackTransport(port: Int, bearer: String? = null): suspend (String,String,JSONObject?)->JSONObject =
        { path,method,body ->
            check(BuildConfig.OFFLINE_GUIDANCE_PROBE && port in 1024..65535)
            cancellableJsonHttp(
                { URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection },
                method,body,"",bearer,
            )
        }

    private fun guidancePath(search: String, route: String): String {
        require(search.matches(Regex("[a-zA-Z0-9-]{1,80}")) && route.matches(Regex("[a-zA-Z0-9_.:-]{1,128}")))
        return "/api/v1/replay/guidance?search_id=$search&route_id=$route&route_version=1"
    }

    fun runRecovery(port: Int,search: String,route: String) {
        val transport = loopbackTransport(port)
        runBridge(transport) {
            runBlocking { transport(guidancePath(search,route),"GET",null) }.toString()
        }
    }

    fun runAccountRecovery(port: Int,search: String,route: String) {
        val alpha = loopbackTransport(port,"probe.account.alpha")
        val beta = loopbackTransport(port,"probe.account.beta")
        val rejected = loopbackTransport(port,"probe.account.revoked")
        runBridge(loopback = loopbackTransport(port), accounts = { revision,path,method,body ->
            val transport = when (revision) {
                1L, 5L -> alpha
                3L -> beta
                7L -> rejected
                else -> error("unknown_account_scope")
            }
            transport(path,method,body)
        }) {
            runBlocking { beta(guidancePath(search,route),"GET",null) }.toString()
        }
    }

    private fun runBridge(
        loopback: (suspend (String,String,JSONObject?)->JSONObject)? = null,
        accounts: (suspend (Long,String,String,JSONObject?)->JSONObject)? = null,
        input: ()->String,
    ) {
        var screen: DesignPreviewActivity?=null;var checks=0;var code=Activity.RESULT_CANCELED
        val result=Bundle();val delayed=AtomicReference(CompletableDeferred<Unit>());val holdNext=AtomicBoolean(false);val reads=AtomicInteger(0);val cancelled=AtomicInteger(0)
        val holdRecovery=AtomicBoolean(false)
        val recoveryWaiting=CountDownLatch(1)
        val recoveryCancelled=AtomicBoolean(false)
        fun verify(value: Boolean,label: String) {check(value) {label};checks++}
        try {
            val text=input()
            val saved=SavedReplaySelection.parse(text)
            check(saved.version==1L) {"bridge_requires_stored_version_one"}
            Api.installOfflineProbeTransport(null)
            Api.installOfflineAccountTransport(null)
            val fallbackBlocked=try {runBlocking {Api().request("/api/v1/preferences")};false}
                catch(error: IllegalStateException) {error.message=="offline_probe_transport_required"}
            val attemptsPath="/api/v1/debug/navigation-attempts"
            val previous = runBlocking {
                val snapshot = if (accounts != null) accounts(1,"$attemptsPath/active","GET",null)
                    else loopback?.invoke("$attemptsPath/active","GET",null)
                snapshot?.getJSONObject("attempt")
            }
            if (previous != null) check(previous.getString("state")=="NAVIGATING") {"retained_attempt_not_running"}
            val previousId=previous?.getString("id") ?: "11111111-1111-4111-8111-111111111111"
            val previousVersion=previous?.getLong("route_version") ?: 2L
            val previousActive=AtomicBoolean(true)
            val memoryTransport: suspend (String,String,JSONObject?)->JSONObject = fixture@{path,method,body ->
                if (path=="/api/v1/debug/navigation-attempts/$previousId/finish") {
                    check(method=="POST" && body?.getString("outcome")=="ABORTED" &&
                        body.getLong("route_version")==2L) {"recovery_finish_payload"}
                    previousActive.set(false)
                    return@fixture JSONObject().put("id",previousId)
                        .put("state","ABORTED").put("route_version",2)
                }
                check(method=="GET" && body==null) {"offline_probe_method_rejected"}
                when {
                    path=="/api/v1/debug/navigation-attempts/active" -> {
                        if (holdRecovery.compareAndSet(true,false)) {
                            recoveryWaiting.countDown()
                            try { delayed.get().await() } catch (error: CancellationException) { recoveryCancelled.set(true); throw error }
                        }
                        JSONObject().put("attempt", if (previousActive.get()) JSONObject().put("id",previousId).put("state","NAVIGATING")
                            .put("route_version",2).put("private_test_field",true)
                        else JSONObject.NULL)
                    }
                    path=="/api/v1/preferences" -> JSONObject("""{"left_turn":2,"uturn":3,"congestion":2,"max_extra_minutes":10}""")
                    path=="/api/v1/preview-status" -> JSONObject("""{"server_version":"offline-probe","summary":"Offline fixture","latest_app_version_code":12,"saved_real_guidance":true}""")
                    path.startsWith("/api/v1/replay/guidance?") -> {
                        val uri=Uri.parse(path)
                        check(uri.getQueryParameter("search_id")==saved.searchId && uri.getQueryParameter("route_id")==saved.routeId && uri.getQueryParameter("route_version")=="1") {"offline_probe_selection_rejected"}
                        reads.incrementAndGet()
                        if(holdNext.compareAndSet(true,false)) try {delayed.get().await()} catch(error: CancellationException) {cancelled.incrementAndGet();throw error}
                        JSONObject(text)
                    }
                    else -> error("offline_probe_path_rejected")
                }
            }
            Api.installOfflineProbeTransport(loopback ?: memoryTransport)
            val accountFallbackBlocked = try {runBlocking {Api(1).request("/api/v1/preferences")};false}
                catch(error: IllegalStateException) {error.message=="offline_account_transport_required"}
            Api.installOfflineAccountTransport(accounts ?: { _,path,method,body -> memoryTransport(path,method,body) })
            val activity=host.startActivitySync(Intent(targetContext,DesignPreviewActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as DesignPreviewActivity
            screen=activity
            var web: WebView?=null
            val viewDeadline=SystemClock.uptimeMillis()+10000
            while(web==null && SystemClock.uptimeMillis()<viewDeadline) {onMain {web=findWeb(activity.window.decorView)};if(web==null) SystemClock.sleep(30)}
            val browser=checkNotNull(web) {"webview_missing"}
            fun js(script: String): String {
                val done=CountDownLatch(1);val value=AtomicReference<String>()
                onMain {browser.evaluateJavascript(script) {value.set(it);done.countDown()}}
                check(done.await(5,TimeUnit.SECONDS)) {"javascript_timeout"}
                return value.get()
            }
            fun truth(expression: String)=js("Boolean($expression)")=="true"
            fun waitTruth(expression: String,label: String) {
                val deadline=SystemClock.uptimeMillis()+10000
                while(!truth(expression) && SystemClock.uptimeMillis()<deadline) SystemClock.sleep(30)
                check(truth(expression)) {label}
            }
            waitTruth("document.querySelector('#root')?.childElementCount>0","bundled_react_root_ready")
            waitTruth("typeof window.DriveUpNative?.postMessage==='function'","native_webmessage_available")
            verify(fallbackBlocked && accountFallbackBlocked,"isolated_bundled_webview_ready")
            val identity=JSONObject().put("search_id",saved.searchId).put("route_id",saved.routeId).put("route_version",saved.version)
            // Only booleans are returned to the runner. Raw guides, geometry and fixture IDs are never logged.
            js("""(()=>{
                const bridge=window.DriveUpNative, previous=bridge.onmessage, expected=$identity;
                const oldId=${JSONObject.quote(previousId)}, oldVersion=$previousVersion;
                const results=window.__offlineBridgeResults=Object.create(null);let geometry=null;
                bridge.onmessage=function(event){
                    previous?.call(this,event);let m;try{m=JSON.parse(event.data)}catch{return}
                    if(!String(m.id).startsWith('wb-'))return;
                    const d=m.data||{};if(m.ok && Array.isArray(d.geometry))geometry=d.geometry;
                    results[m.id]={ok:m.ok===true,
                        prepared:m.ok===true && d.search_id===expected.search_id && d.route_id===expected.route_id && d.route_version===expected.route_version && d.state==='READY' && d.map_ready===false && Array.isArray(d.geometry) && d.geometry.length>=2 && !('raw_route' in d) && !('guides' in d) && !('request_snapshot' in d),
                        idle:d.source==='NONE' && d.voice_events===0 && d.next===null && d.map_ready===false,
                        ready:d.state==='READY',notRunning:d.state!=='RUNNING',accepted:d.accepted===true,
                        mapBlocked:d.ready===false && d.routeCount===-1 && d.visible===true,
                        embedded:d.embedded_guidance===true,closed:d.closed===true,
                        recovery:d.navigation_recovery===true,
                        pending:d.attempt?.id===oldId && d.attempt.route_version===oldVersion && Object.keys(d.attempt).length===2,
                        cleared:d.attempt===null,revision:d.revision};
                };
                window.__offlineSend=(id,action,payload,account_revision)=>bridge.postMessage(JSON.stringify({id,action,payload,account_revision}));
                window.__offlineMap=()=>window.__offlineSend('wb-map','map.routes',{owner:'webview-owner-a',revision:1,source:'REAL',origin:null,destination:null,
                    routes:[{id:expected.route_id,geometry}],fastestRouteId:null,recommendedRouteId:null,selectedRouteId:expected.route_id});
            })();void 0""")
            fun send(id: String,action: String,payload: JSONObject=JSONObject(),account: Int?=null) {
                js("window.__offlineSend(${JSONObject.quote(id)},${JSONObject.quote(action)},$payload,${account ?: "undefined"});void 0")
            }
            fun received(id: String) {waitTruth("window.__offlineBridgeResults?.[${JSONObject.quote(id)}]!==undefined","bridge_reply_timeout")}
            fun flag(id: String,key: String)=truth("window.__offlineBridgeResults[${JSONObject.quote(id)}].$key")
            fun request(id: String,action: String,payload: JSONObject=JSONObject()) {send(id,action,payload);received(id)}
            fun selection(owner: String)=JSONObject(identity.toString()).put("owner",owner)
            fun owner(value: String)=JSONObject().put("owner",value)
            fun syncAccount(id: String, revision: Int, active: Boolean) {
                request(id,"navigation.account.sync",JSONObject().put("revision",revision).put("active",active))
                check(truth("window.__offlineBridgeResults[${JSONObject.quote(id)}].revision===$revision")) {"account_sync_ack"}
            }
            fun scoped(id: String,action: String,payload: JSONObject,revision: Int) {
                send(id,action,payload,revision);received(id)
            }
            if (accounts != null) {
                request("wb-anonymous","navigation.recovery.check")
                verify(!flag("wb-anonymous","ok"),"server_requires_account")
                syncAccount("wb-auth-a",1,true)
                scoped("wb-auth-a-lookup","navigation.recovery.check",JSONObject(),1)
                verify(flag("wb-auth-a-lookup","pending"),"owner_recovers_saved_attempt")
                syncAccount("wb-auth-signout",2,false)
                scoped("wb-auth-signed-out","navigation.recovery.check",JSONObject(),2)
                verify(!flag("wb-auth-signed-out","ok"),"logged_out_lookup_blocked")
                syncAccount("wb-auth-b",3,true)
                scoped("wb-auth-b-lookup","navigation.recovery.check",JSONObject(),3)
                verify(flag("wb-auth-b-lookup","cleared"),"other_account_cannot_read_attempt")
                val old = JSONObject().put("id",previousId).put("route_version",previousVersion)
                scoped("wb-auth-b-stop-a","navigation.recovery.stop",old,3)
                scoped("wb-auth-stale-stop","navigation.recovery.stop",old,1)
                verify(!flag("wb-auth-b-stop-a","ok") && !flag("wb-auth-stale-stop","ok"),"other_account_cannot_stop_attempt")
                val foreignSelection = selection("account-a-route").put("search_id",checkNotNull(previous).getString("search_id"))
                scoped("wb-auth-foreign-route","navigation.prepare",foreignSelection,3)
                scoped("wb-auth-own-route","navigation.prepare",selection("account-b-route"),3)
                verify(!flag("wb-auth-foreign-route","ok") && flag("wb-auth-own-route","prepared"),"account_prepares_only_own_saved_route")
                syncAccount("wb-auth-signout-b",4,false)
                syncAccount("wb-auth-a-again",5,true)
                scoped("wb-auth-a-retained","navigation.recovery.check",JSONObject(),5)
                verify(flag("wb-auth-a-retained","pending"),"owner_attempt_survives_account_switch")
                scoped("wb-auth-a-stop","navigation.recovery.stop",old,5)
                scoped("wb-auth-a-clear","navigation.recovery.check",JSONObject(),5)
                verify(flag("wb-auth-a-stop","closed") && flag("wb-auth-a-clear","cleared"),"owner_explicitly_closes_attempt")
                syncAccount("wb-auth-signout-a",6,false)
                request("wb-auth-revoked","navigation.account.sync",JSONObject().put("revision",7).put("active",true))
                scoped("wb-auth-revoked-lookup","navigation.recovery.check",JSONObject(),7)
                verify(!flag("wb-auth-revoked","ok") && !flag("wb-auth-revoked-lookup","ok"),"rejected_credential_cannot_activate_scope")
                result.putString("result","PASS");result.putInt("checks",checks)
                code=Activity.RESULT_OK
                return
            }
            request("wb-cap","replay.status");verify(flag("wb-cap","embedded"),"native_host_available")
            request("wb-recovery","navigation.recovery.check")
            verify(flag("wb-cap","recovery") && flag("wb-recovery","pending"),"recovery_only_exposes_summary")
            request("wb-recovery-block","navigation.prepare",selection("webview-owner-a"))
            verify(!flag("wb-recovery-block","ok") && reads.get()==0,"previous_attempt_blocks_native_prepare")
            request("wb-recovery-invalid","navigation.recovery.stop",JSONObject().put("id","invalid").put("route_version",previousVersion))
            request("wb-recovery-retained","navigation.recovery.check")
            verify(!flag("wb-recovery-invalid","ok") && flag("wb-recovery-retained","pending"),"invalid_recovery_id_blocked")
            val closePrevious=JSONObject().put("id",previousId).put("route_version",previousVersion)
            request("wb-recovery-close","navigation.recovery.stop",closePrevious)
            request("wb-recovery-clear","navigation.recovery.check")
            verify(flag("wb-recovery-close","closed") && flag("wb-recovery-clear","cleared"),"explicit_recovery_close_confirmed")
            request("wb-prepare","navigation.prepare",selection("webview-owner-a"));verify(flag("wb-prepare","prepared"),"private_preparation_boundary")
            request("wb-idle","navigation.status",owner("webview-owner-a"));verify(flag("wb-idle","ready") && flag("wb-idle","idle"),"prepare_does_not_start")
            if (loopback != null) {
                request("wb-no-auto-start","navigation.recovery.check")
                verify(flag("wb-no-auto-start","cleared"),"preparation_does_not_create_attempt")
                runBlocking {
                    val fresh = loopback(attemptsPath,"POST",JSONObject()
                        .put("request_id","after-exit").put("location_source","REPLAY")
                        .put("search_id",saved.searchId).put("route_id",saved.routeId))
                    val freshId=fresh.getString("id")
                    verify(freshId!=previousId && fresh.getString("state")=="READY" && fresh.getLong("route_version")==1L,
                        "fresh_attempt_starts_after_force_stop")
                    request("wb-late-stop","navigation.recovery.stop",closePrevious)
                    verify(flag("wb-late-stop","closed") && loopback("$attemptsPath/active","GET",null)
                        .getJSONObject("attempt").getString("id")==freshId,"late_stop_preserves_new_attempt")
                    val finished=loopback("$attemptsPath/$freshId/finish","POST",JSONObject()
                        .put("route_version",1).put("outcome","ABORTED"))
                    verify(finished.getString("state")=="ABORTED" && loopback("$attemptsPath/active","GET",null).isNull("attempt"),
                        "force_stop_probe_leaves_no_active_attempt")
                }
                result.putString("result","PASS");result.putInt("checks",checks);result.putInt("pid",Process.myPid())
                code=Activity.RESULT_OK
                return
            }
            request("wb-start0","navigation.start",selection("webview-owner-a").put("source","REPLAY"));verify(!flag("wb-start0","ok"),"start_requires_real_map")
            request("wb-layout","map.layout",owner("webview-owner-a").put("visible",true).put("x",0).put("y",0).put("width",100).put("height",100).put("backdrop",false))
            js("window.__offlineMap();void 0");received("wb-map");verify(flag("wb-layout","ok") && flag("wb-map","accepted"),"saved_geometry_reaches_native_map_gate")
            request("wb-map-status","map.status");verify(flag("wb-map-status","mapBlocked"),"missing_sdk_not_acknowledged")
            request("wb-start1","navigation.start",selection("webview-owner-a").put("source","REPLAY"))
            request("wb-held","navigation.status",owner("webview-owner-a"));verify(!flag("wb-start1","ok") && flag("wb-held","idle") && flag("wb-held","notRunning"),"geometry_is_not_map_readiness")
            holdNext.set(true);val before=reads.get()
            send("wb-late","navigation.prepare",selection("webview-late"))
            val pendingDeadline=SystemClock.uptimeMillis()+5000
            while(reads.get()==before && SystemClock.uptimeMillis()<pendingDeadline) SystemClock.sleep(20)
            check(reads.get()>before) {"fixture_request_not_started"}
            request("wb-cancel","navigation.close",owner("webview-late"));verify(flag("wb-cancel","closed"),"cancel_pending_preparation")
            received("wb-late");verify(cancelled.get()==1 && !flag("wb-late","ok"),"close_cancels_fixture_wait_before_release")
            request("wb-new","navigation.prepare",selection("webview-owner-b"));verify(flag("wb-new","prepared"),"new_owner_prepared")
            delayed.get().complete(Unit);received("wb-late");verify(!flag("wb-late","ok"),"late_preparation_discarded")
            request("wb-old-close","navigation.close",owner("webview-late"))
            request("wb-new-status","navigation.status",owner("webview-owner-b"));verify(flag("wb-new-status","ok") && flag("wb-new-status","ready"),"old_close_preserves_new_owner")
            request("wb-wrong","navigation.prepare",selection("webview-wrong").put("route_version",2))
            request("wb-preserved","navigation.status",owner("webview-owner-b"));verify(!flag("wb-wrong","ok") && flag("wb-preserved","ready"),"wrong_version_preserves_selection")
            request("wb-close","navigation.close",owner("webview-owner-b"))
            request("wb-closed-status","navigation.status",owner("webview-owner-b"));verify(flag("wb-close","closed") && !flag("wb-closed-status","ok"),"closed_owner_cannot_revive")
            delayed.set(CompletableDeferred());holdNext.set(true);val pauseBefore=reads.get()
            send("wb-background","navigation.prepare",selection("webview-background"))
            val pauseDeadline=SystemClock.uptimeMillis()+5000
            while(reads.get()==pauseBefore && SystemClock.uptimeMillis()<pauseDeadline) SystemClock.sleep(20)
            check(reads.get()>pauseBefore) {"background_fixture_not_started"}
            targetContext.startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            val cancelDeadline=SystemClock.uptimeMillis()+5000
            while(cancelled.get()<2 && SystemClock.uptimeMillis()<cancelDeadline) SystemClock.sleep(20)
            verify(cancelled.get()==2,"android_pause_cancels_pending_preparation")
            targetContext.startActivity(Intent(targetContext,DesignPreviewActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
            var resumed=false;val resumeDeadline=SystemClock.uptimeMillis()+5000
            while(!resumed && SystemClock.uptimeMillis()<resumeDeadline) {
                onMain {resumed=activity.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)}
                if(!resumed) SystemClock.sleep(20)
            }
            check(resumed) {"android_resume_timeout"}
            request("wb-resume-prepare","navigation.prepare",selection("webview-resumed"))
            request("wb-resume-idle","navigation.status",owner("webview-resumed"))
            verify(flag("wb-resume-prepare","prepared") && flag("wb-resume-idle","idle"),"resume_requires_new_preparation_no_auto_start")
            syncAccount("wb-account-a",1,true)
            scoped("wb-old-owner","navigation.status",owner("webview-resumed"),1)
            verify(!flag("wb-old-owner","ok"),"account_switch_retires_loaded_owner")
            scoped("wb-account-a-prepare","navigation.prepare",selection("account-owner-a"),1)
            verify(flag("wb-account-a-prepare","prepared"),"account_a_explicit_prepare")
            delayed.set(CompletableDeferred());holdRecovery.set(true)
            send("wb-delayed-recovery","navigation.recovery.check",JSONObject(),1)
            check(recoveryWaiting.await(5,TimeUnit.SECONDS)) {"account_recovery_not_started"}
            syncAccount("wb-signed-out",2,false)
            received("wb-delayed-recovery")
            verify(recoveryCancelled.get() && !flag("wb-delayed-recovery","ok"),"logout_cancels_previous_recovery")
            scoped("wb-signed-out-prepare","navigation.prepare",selection("signed-out"),2)
            verify(!flag("wb-signed-out-prepare","ok"),"signed_out_cannot_prepare")
            syncAccount("wb-account-b",3,true)
            scoped("wb-stale-prepare","navigation.prepare",selection("account-owner-a"),1)
            request("wb-stale-sync","navigation.account.sync",JSONObject().put("revision",1).put("active",true))
            verify(!flag("wb-stale-prepare","ok") && !flag("wb-stale-sync","ok"),"stale_account_requests_rejected")
            scoped("wb-a-after-switch","navigation.status",owner("account-owner-a"),3)
            scoped("wb-b-prepare","navigation.prepare",selection("account-owner-b"),3)
            scoped("wb-b-idle","navigation.status",owner("account-owner-b"),3)
            verify(!flag("wb-a-after-switch","ok") && flag("wb-b-prepare","prepared") && flag("wb-b-idle","idle"),
                "new_account_explicit_preparation_stays_idle")
            result.putString("result","PASS");result.putInt("checks",checks);result.putString("offline_voice","NOT_INITIALIZED")
            result.putString("scope","REAL_ANDROID_WEBVIEW_NATIVE_BRIDGE_PRIVATE_SAVED_API_FIXTURE_NO_MAP_NO_GPS_NO_NETWORK")
            code=Activity.RESULT_OK
        } catch(error: Throwable) {
            result.putString("result","FAIL");result.putInt("checks",checks)
            result.putString("failure",if(error is IllegalStateException) error.message?.takeIf {it.matches(Regex("[a-z_]+"))} ?: "runtime_state" else error.javaClass.simpleName)
        } finally {
            delayed.get().cancel();screen?.let {activity->onMain {activity.finish()}}
            Api.installOfflineProbeTransport(null)
            Api.installOfflineAccountTransport(null)
            host.finish(code,result)
        }
    }
}
