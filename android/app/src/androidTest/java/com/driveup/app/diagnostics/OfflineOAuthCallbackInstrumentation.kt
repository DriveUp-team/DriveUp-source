package com.driveup.app.diagnostics

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import com.driveup.app.BuildConfig
import com.driveup.app.DesignPreviewActivity
import com.driveup.app.NativeOAuthCallbackActivity
import com.driveup.app.NativeSocialOAuth
import com.driveup.app.cancellableJsonHttp
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

internal class OfflineOAuthCallbackInstrumentation(private val host: Instrumentation) {
    private fun findWeb(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) findWeb(view.getChildAt(i))?.let { return it }
        return null
    }

    fun run(port: Int = 0) {
        val result = Bundle()
        var checks = 0
        var code = Activity.RESULT_CANCELED
        var screen: DesignPreviewActivity? = null
        val context = host.targetContext
        fun verify(value: Boolean, label: String) {
            check(value) { label }
            checks++
        }
        fun view(url: String) = Intent(Intent.ACTION_VIEW,Uri.parse(url))
            .addCategory(Intent.CATEGORY_BROWSABLE).setPackage(context.packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        fun resolves(url: String) = context.packageManager.queryIntentActivities(view(url),0)
            .any { it.activityInfo.name == NativeOAuthCallbackActivity::class.java.name }
        try {
            check(BuildConfig.OFFLINE_GUIDANCE_PROBE)
            val expected = "https://callback.example.test/auth/android/callback"
            val redirect = NativeOAuthCallbackActivity.redirect
            if (redirect == null) {
                check(port == 0) {"synthetic_host_required"}
                verify(!resolves(expected) && !resolves("https://disabled.invalid/auth/android/callback"),"unset_host_disables_app_link")
            } else {
                check(redirect.toString() == expected) {"synthetic_host_required"}
                check(port == 0 || port in 1024..65535)
                verify(resolves(expected),"configured_app_link_resolves")
                verify(!resolves("$expected/extra") && !resolves(expected.replace("https:","http:")) &&
                    !resolves(expected.replace("callback.example.test","wrong.example.test")),"unmatched_urls_do_not_resolve")
                val exchanges = AtomicInteger()
                val rejectAccount = AtomicBoolean(false)
                val browserUrl = AtomicReference<URI>()
                val accountRequest: (suspend (String,String,String,JSONObject?) -> JSONObject)? =
                    if (port == 0) null else { token,path,method,body ->
                        cancellableJsonHttp(
                            { URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection },
                            method,body,"",token,
                        )
                    }
                val flow = NativeSocialOAuth(URI("https://project-test.supabase.co"),redirect,{ SystemClock.elapsedRealtime() },
                    exchange = { authCode, _ ->
                        check(authCode == "synthetic-code")
                        exchanges.incrementAndGet()
                        if (port == 0) "synthetic.account.token"
                        else if (browserUrl.get().rawQuery.contains("provider=google&")) "probe.account.alpha"
                        else "probe.account.beta"
                    }, verifyAccount = { token ->
                        !rejectAccount.get() && (accountRequest?.invoke(token,"/api/v1/preferences","GET",null)
                            ?.has("left_turn") ?: (token == "synthetic.account.token"))
                    })
                DesignPreviewActivity.installOfflineLogin(DesignPreviewActivity.LoginEntry(flow,accountRequest) { browserUrl.set(it) })
                val activity = host.startActivitySync(Intent(context,DesignPreviewActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as DesignPreviewActivity
                screen = activity
                fun waitFor(label: String, ready: () -> Boolean) {
                    val deadline = SystemClock.uptimeMillis() + 10_000
                    while (!ready()) {
                        check(SystemClock.uptimeMillis() < deadline) { label }
                        SystemClock.sleep(25)
                    }
                }
                var web: WebView? = null
                waitFor("login_webview_missing") {
                    host.runOnMainSync { web = findWeb(activity.window.decorView) }
                    web != null
                }
                fun js(script: String): Boolean {
                    val done = CountDownLatch(1)
                    val value = AtomicReference<String>()
                    host.runOnMainSync { web!!.evaluateJavascript(script) { value.set(it); done.countDown() } }
                    check(done.await(3,TimeUnit.SECONDS)) {"login_javascript_timeout"}
                    return value.get() == "true"
                }
                fun text(message: String) = js("document.body.innerText.includes(${JSONObject.quote(message)})")
                fun click(label: String) {
                    waitFor("login_activity_not_resumed") {
                        var resumed=false
                        host.runOnMainSync {resumed=activity.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)}
                        resumed
                    }
                    val quoted = JSONObject.quote(label)
                    check(js("(()=>{const button=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===$quoted); if(!button || button.disabled)return false;button.click();return true})()")) {"login_button_unavailable"}
                }
                val valid = "$expected?code=synthetic-code"
                fun deliver(url: String, explicit: Boolean = false) {
                    val intent = view(url)
                    if (explicit) intent.setClass(context,NativeOAuthCallbackActivity::class.java)
                    host.runOnMainSync { context.startActivity(intent) }
                    host.waitForIdleSync()
                }
                fun launchLogin(label: String, provider: String) {
                    browserUrl.set(null)
                    click(label)
                    waitFor("browser_launch_not_reached") { browserUrl.get()?.rawQuery?.contains("provider=$provider&") == true }
                }
                deliver(valid,true)
                verify(exchanges.get() == 0,"no_pending_flow_ignores_callback")
                waitFor("login_status_unavailable") { text("로그인하거나 게스트로 시작할 수 있어요.") }
                if (port != 0) check(js("""(()=>{
                    window.addEventListener('driveup-native-resume',e=>{if(e.detail?.historyScope) window.__announcedScope=e.detail.historyScope;});
                    const bridge=window.DriveUpNative, original=bridge.onmessage;
                    bridge.onmessage=function(event) {
                        original?.call(this,event);
                        const msg=JSON.parse(event.data);
                        if(msg.id==='probe-first-login-revision') window.__firstLoginRevision=msg.data?.recovery_revision;
                        if(msg.id==='probe-stale-login-lookup') window.__staleLookupRejected=msg.ok===false;
                        if(msg.id==='probe-member-status') {window.__memberActive=msg.ok===true && msg.data?.signed_in===true;window.__memberScopeMatches=window.__announcedScope===msg.data?.history_scope;}
                        if(msg.id==='probe-member-save') window.__memberSaved=msg.ok===true && msg.data?.left_turn===1;
                        if(msg.id==='probe-member-read') window.__memberRead=msg.ok===true && msg.data?.left_turn===1;
                    };
                    return true;
                })()""")) {"login_bridge_watch_missing"}
                launchLogin("Google로 로그인","google")
                verify(text("브라우저에서 로그인한 뒤 DriveUp으로 돌아와 주세요."),"google_button_starts_native_login")
                deliver("https://wrong.example.test/auth/android/callback?code=synthetic-code",true)
                verify(text("로그인 취소") && exchanges.get() == 0,"wrong_explicit_host_cannot_consume_flow")
                deliver(valid)
                waitFor("login_verified_ui_missing") { text("로그인 확인을 마쳤어요.") }
                verify(exchanges.get() == 1,"android_return_completes_pending_login")
                deliver(valid,true)
                verify(exchanges.get() == 1,"duplicate_callback_ignored")
                if (port != 0) {
                    click("이전 안내 확인")
                    waitFor("owner_recovery_missing") { text("이 계정에 이전 안내가 남아 있어요.") }
                    verify(text("이전 안내 종료"),"native_login_recovers_its_server_attempt")
                    check(js("""(DriveUpNative.postMessage(JSON.stringify({
                        id:'probe-first-login-revision',action:'auth.status',payload:{}
                    })),true)"""))
                    waitFor("first_login_revision_missing") { js("Number.isSafeInteger(window.__firstLoginRevision)") }
                }
                click("로그아웃")
                waitFor("signed_out_buttons_missing") { text("Google로 로그인") && text("카카오로 로그인") }
                if (port != 0) verify(!text("이전 안내 종료"),"signed_out_hides_previous_recovery")
                launchLogin("카카오로 로그인","kakao")
                verify(text("로그인 취소"),"kakao_button_starts_after_logout")
                click("로그인 취소")
                waitFor("cancelled_login_ui_missing") { !text("로그인 취소") }
                deliver(valid,true)
                verify(exchanges.get() == 1,"callback_after_logout_ignored")
                rejectAccount.set(true)
                launchLogin("카카오로 로그인","kakao")
                deliver(valid)
                waitFor("verification_failure_ui_missing") { text("로그인을 완료하지 못했어요.") }
                verify(exchanges.get() == 2 && !text("로그인 확인을 마쳤어요."),"rejected_account_never_opens_verified_ui")
                if (port != 0) {
                    rejectAccount.set(false)
                    launchLogin("카카오로 로그인","kakao")
                    deliver(valid)
                    waitFor("beta_login_missing") { text("이전 안내 확인") }
                    click("이전 안내 확인")
                    waitFor("beta_empty_recovery_missing") { text("남아 있는 이전 안내가 없어요.") }
                    verify(!text("이전 안내 종료"),"other_verified_account_cannot_see_retained_attempt")
                    check(js("""(DriveUpNative.postMessage(JSON.stringify({
                        id:'probe-stale-login-lookup',action:'auth.recovery.check',
                        payload:{login_revision:window.__firstLoginRevision}
                    })),true)"""))
                    waitFor("stale_login_revision_not_rejected") { js("window.__staleLookupRejected===true") }
                    verify(!text("이전 안내 종료"),"stale_login_revision_cannot_read")
                    click("로그아웃")
                    waitFor("beta_sign_out_missing") { text("Google로 로그인") }
                    launchLogin("Google로 로그인","google")
                    deliver(valid)
                    waitFor("alpha_login_missing") { text("이전 안내 확인") }
                    click("이전 안내 확인")
                    waitFor("alpha_recovery_missing") { text("이 계정에 이전 안내가 남아 있어요.") }
                    verify(text("이전 안내 종료"),"original_account_recovers_after_switch")
                    click("이전 안내 종료")
                    waitFor("alpha_close_missing") { text("이전 안내를 종료했어요.") }
                    verify(!text("이전 안내 종료"),"explicit_close_uses_native_login_credential")
                    click("이전 안내 확인")
                    waitFor("alpha_empty_recovery_missing") { text("남아 있는 이전 안내가 없어요.") }
                    verify(!text("이전 안내 종료"),"confirmed_close_clears_server_recovery")
                    click("로그인한 계정으로 시작하기")
                    waitFor("member_home_missing") {js("document.querySelector('button[aria-label=\"출발지\"]')!==null")}
                    verify(!text("로그인 없이 시작하기"),"verified_member_enters_home")
                    check(js("""(DriveUpNative.postMessage(JSON.stringify({id:'probe-member-status',action:'auth.status',payload:{}})),true)"""))
                    waitFor("member_session_lost") {js("window.__memberActive===true")}
                    verify(js("window.__memberActive===true"),"continue_does_not_sign_out")
                    verify(js("window.__memberScopeMatches===true"),"member_history_scope_announced_before_home")
                    check(js("""(DriveUpNative.postMessage(JSON.stringify({id:'probe-member-save',action:'preferences.write',payload:{left_turn:1,uturn:3,congestion:2,max_extra_minutes:10}})),true)"""))
                    waitFor("member_save_failed") {js("window.__memberSaved===true")}
                    verify(js("window.__memberSaved===true"),"native_member_preferences_reach_authenticated_server")
                    check(js("""(DriveUpNative.postMessage(JSON.stringify({id:'probe-member-read',action:'preferences',payload:{}})),true)"""))
                    waitFor("member_read_failed") {js("window.__memberRead===true")}
                    verify(js("window.__memberRead===true"),"member_preferences_roundtrip_preserves_identity")

                }
            }
            result.putString("result","PASS")
            code = Activity.RESULT_OK
        } catch (error: Throwable) {
            result.putString("result","FAIL")
            result.putString("failure",error.message?.takeIf { it.matches(Regex("[a-z_]{1,80}")) } ?: "oauth_callback_runtime")
        } finally {
            screen?.let { activity -> host.runOnMainSync { activity.finish() } }
            DesignPreviewActivity.installOfflineLogin(null)
            result.putInt("checks",checks)
            host.finish(code,result)
        }
    }
}
