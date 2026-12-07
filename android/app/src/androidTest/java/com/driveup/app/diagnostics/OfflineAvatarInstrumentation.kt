package com.driveup.app.diagnostics

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import com.driveup.app.BuildConfig
import com.driveup.app.DesignPreviewActivity
import com.driveup.app.NativeOAuthCallbackActivity
import com.driveup.app.NativeSocialOAuth
import com.driveup.app.cancellableJsonHttp
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** Bundled Android UI and native bridge against the isolated member fixture. */
internal class OfflineAvatarInstrumentation(private val host: Instrumentation) {
    private fun findWebView(view: View): WebView? = when (view) {
        is WebView -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { findWebView(view.getChildAt(it)) }
        else -> null
    }

    private fun await(label: String, ready: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + 10_000
        while (!ready()) {
            check(SystemClock.uptimeMillis() < end) { label }
            SystemClock.sleep(50)
        }
    }

    fun run(port: Int, homeMapAbort: Boolean = false) {
        val result = Bundle()
        val finishStarted = CountDownLatch(1)
        val allowFinish = CompletableDeferred<Unit>()
        var screen: DesignPreviewActivity? = null
        var success = false
        try {
            val context = host.targetContext
            check(BuildConfig.OFFLINE_GUIDANCE_PROBE && context.packageName.endsWith(".probe"))
            require(port in 1024..65535)
            val base = "http://127.0.0.1:$port"
            val health = URL("$base/health").openConnection() as HttpURLConnection
            try {
                health.connectTimeout = 5000
                check(health.responseCode == 200 && health.getHeaderField("X-DriveUp-Test-Fixture") == "synthetic-only")
            } finally {
                health.disconnect()
            }
            val redirect = checkNotNull(NativeOAuthCallbackActivity.redirect)
            check(redirect.toString() == "https://callback.example.test/auth/android/callback")
            val browserRequest = AtomicReference<URI?>()
            val request: suspend (String, String, String, JSONObject?) -> JSONObject = { token, path, method, body ->
                if (homeMapAbort && method == "POST" && path.endsWith("/finish")) {
                    finishStarted.countDown()
                    allowFinish.await()
                }
                cancellableJsonHttp({ URL("$base$path").openConnection() as HttpURLConnection }, method, body, "", token)
            }
            val flow = NativeSocialOAuth(
                URI("https://project-test.supabase.co"), redirect, SystemClock::elapsedRealtime,
                exchange = { code, _ ->
                    check(code == "synthetic-avatar-test")
                    if (browserRequest.get()?.rawQuery?.startsWith("provider=google&") == true) "a.b.c" else "d.e.f"
                },
                verifyAccount = { token -> request(token, "/api/v1/preferences", "GET", null).has("left_turn") },
            )
            DesignPreviewActivity.installOfflineLogin(DesignPreviewActivity.LoginEntry(flow, request) { browserRequest.set(it) })
            val activity = host.startActivitySync(Intent(context, DesignPreviewActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as DesignPreviewActivity
            screen = activity
            var web: WebView? = null
            await("avatar_webview_missing") {
                host.runOnMainSync { web = findWebView(activity.window.decorView) }
                web != null
            }
            fun evaluate(expression: String): String {
                val latch = CountDownLatch(1)
                val done = AtomicReference<String>()
                host.runOnMainSync {
                    checkNotNull(web).evaluateJavascript(expression) {
                        done.set(it)
                        latch.countDown()
                    }
                }
                check(latch.await(4, TimeUnit.SECONDS)) { "avatar_ui_script_timeout" }
                return done.get()
            }
            fun js(expression: String) = evaluate("Boolean($expression)") == "true"
            fun text(label: String) = js("document.body.innerText.includes(${JSONObject.quote(label)})")
            fun click(label: String) {
                val name = JSONObject.quote(label)
                await("avatar_control_unavailable: $label") {
                    js("""(()=>{const button=[...document.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||b.innerText.trim())===$name&&b.getClientRects().length&&!b.disabled);if(!button)return false;button.click();return true})()""")
                }
            }
            fun swipeAvatar(fromRight: Boolean) {
                val bounds = JSONArray(evaluate("""(() => {
                    const { left, top, width, height } = document.querySelector('.avatar-carousel-stage').getBoundingClientRect();
                    return [left, top, width, height, devicePixelRatio];
                })()"""))
                val origin = IntArray(2)
                host.runOnMainSync {
                    check(activity.hasWindowFocus()) { "avatar_touch_target_not_focused" }
                    checkNotNull(web).getLocationOnScreen(origin)
                }
                val scale = bounds.getDouble(4)
                val left = origin[0] + bounds.getDouble(0) * scale
                val width = bounds.getDouble(2) * scale
                val y = (origin[1] + (bounds.getDouble(1) + bounds.getDouble(3) / 2) * scale).toInt()
                val start = (left + width * if (fromRight) 0.72 else 0.28).toInt()
                val end = (left + width * if (fromRight) 0.28 else 0.72).toInt()
                val input = host.uiAutomation.executeShellCommand("input touchscreen swipe $start $y $end $y 240")
                ParcelFileDescriptor.AutoCloseInputStream(input).use { it.readBytes() }
            }
            fun login(provider: String) {
                browserRequest.set(null)
                click(provider)
                await("avatar_login_not_started") { browserRequest.get() != null }
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse("$redirect?code=synthetic-avatar-test"))
                    .setClass(context, NativeOAuthCallbackActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                host.runOnMainSync { context.startActivity(intent) }
            }
            fun art(kind: String, level: Int) = js("""document.querySelector('[data-avatar-kind="$kind"][data-avatar-level="$level"]')?.getClientRects().length""")
            fun capture(name: String) {
                val frame = CountDownLatch(1)
                host.runOnMainSync {
                    val view = checkNotNull(web)
                    view.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
                        override fun onComplete(requestId: Long) {
                            view.postOnAnimation { view.postOnAnimation { frame.countDown() } }
                        }
                    })
                }
                check(frame.await(4, TimeUnit.SECONDS)) { "avatar_screenshot_draw_timeout: $name" }
                val image = AtomicReference<Bitmap>()
                val drawn = CountDownLatch(1)
                host.runOnMainSync {
                    val window = activity.window
                    val bounds = window.decorView
                    val bitmap = Bitmap.createBitmap(bounds.width, bounds.height, Bitmap.Config.ARGB_8888)
                    PixelCopy.request(window, bitmap, { status ->
                        if (status == PixelCopy.SUCCESS) image.set(bitmap) else bitmap.recycle()
                        drawn.countDown()
                    }, Handler(Looper.getMainLooper()))
                }
                check(drawn.await(4, TimeUnit.SECONDS)) { "avatar_screenshot_copy_timeout: $name" }
                checkNotNull(image.get()) { "avatar_screenshot_copy_failed: $name" }.let { bitmap ->
                    try {
                        File(context.cacheDir, name).outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
                    } finally {
                        bitmap.recycle()
                    }
                }
            }
            fun validate(token: String, kind: String, xp: Int, level: Int) {
                val (choice, growth) = runBlocking {
                    request(token, "/api/v1/avatar", "GET", null) to request(token, "/api/v1/growth", "GET", null)
                }
                check(choice.getString("avatar_kind") == kind && growth.getString("avatar_kind") == kind)
                check(growth.getInt("xp") == xp && growth.getInt("level") == level)
            }

            if (homeMapAbort) {
                await("home_map_bridge_missing") { js("typeof window.DriveUpNative?.onmessage === 'function'") }
                check(js("""(() => {
                    const bridge = DriveUpNative;
                    const original = bridge.onmessage;
                    bridge.onmessage = event => {
                        const response = JSON.parse(event.data);
                        const data = response.data;
                        if (response.ok && data && Object.keys(data).length === 1 && Number.isSafeInteger(data.revision)) {
                            window.homeMapAccountRevision = data.revision;
                        }
                        if (response.id === 'home-map-probe-status') window.homeMapProbe = response;
                        original.call(bridge, event);
                    };
                    return true;
                })()"""))
                login("카카오로 로그인")
                await("home_abort_dialog_missing") { text("종료하지 않은 안내가 있어요") }
                val revision = checkNotNull(evaluate("window.homeMapAccountRevision").toLongOrNull()) {
                    "home_map_account_revision_missing"
                }
                fun mapVisible(): Boolean {
                    val request = JSONObject().put("id", "home-map-probe-status")
                        .put("action", "map.status").put("account_revision", revision)
                    check(js("(window.homeMapProbe = null, DriveUpNative.postMessage(${JSONObject.quote(request.toString())}), true)"))
                    await("home_map_status_missing") { js("window.homeMapProbe !== null") }
                    val reply = JSONObject(evaluate("window.homeMapProbe"))
                    check(reply.getBoolean("ok")) { "home_map_status_rejected" }
                    return reply.getJSONObject("data").getBoolean("visible")
                }
                check(js("document.querySelector('.native-home .native-map-slot')")) { "home_map_slot_missing" }
                await("home_map_not_visible_before_abort") { mapVisible() }
                click("안내 종료")
                check(finishStarted.await(5, TimeUnit.SECONDS)) { "home_abort_not_sent" }
                check(mapVisible()) { "home_map_hidden_while_abort_is_pending" }
                allowFinish.complete(Unit)
                await("home_abort_did_not_close_dialog") { !text("종료하지 않은 안내가 있어요") }
                check(mapVisible()) { "home_map_hidden_after_abort" }
                check(runBlocking { request("d.e.f", "/api/v1/navigation/sessions/active", "GET", null).isNull("attempt") })
                result.putString("home_map_qa", "Map remained visible before, during, and after abort on Home")
                success = true
                return
            }

            login("Google로 로그인")
            await("avatar_full_screen_layout_mismatch") {
                js("""(() => {
                    const root = document.querySelector('.member-avatar-picker');
                    const carousel = root?.querySelector('.avatar-carousel');
                    const center = carousel?.querySelector('[data-distance="0"]');
                    const footer = root?.querySelector('.avatar-picker-actions');
                    const height = visualViewport?.height || innerHeight;
                    return carousel?.dataset.avatarKind === 'chick' && center && footer &&
                        Math.abs(root.getBoundingClientRect().height - height) < 3 &&
                        Math.abs(footer.getBoundingClientRect().bottom - height) < 35 &&
                        carousel.querySelectorAll('.avatar-carousel-indicators button').length === 3;
                })()""")
            }
            capture("avatar-carousel.png")
            swipeAvatar(fromRight = false)
            await("avatar_carousel_did_not_wrap") {
                js("document.querySelector('.avatar-carousel')?.dataset.avatarKind === 'penguin'")
            }
            swipeAvatar(fromRight = true)
            await("avatar_carousel_did_not_return_to_chick") {
                js("document.querySelector('.avatar-carousel')?.dataset.avatarKind === 'chick'")
            }
            swipeAvatar(fromRight = true)
            await("avatar_carousel_did_not_select_parrot") {
                js("document.querySelector('.avatar-carousel')?.dataset.avatarKind === 'parrot'")
            }
            click("이 친구와 시작하기")
            await("avatar_confirmation_missing") { text("앵무새와 함께 달릴까요?") }
            capture("avatar-confirmation.png")
            click("다시 고르기")
            await("avatar_dialog_did_not_close") { js("!document.querySelector('dialog[open]')") }
            click("이 친구와 시작하기")
            click("선택 확정")
            await("avatar_choice_did_not_open_driving_survey") { text("설문 시작하기") }
            click("나중에 설정할게요")
            click("내 정보")
            await("first_login_avatar_not_visible") { art("parrot", 1) }
            validate("a.b.c", "parrot", 0, 1)
            click("로그아웃")

            login("Google로 로그인")
            click("내 정보")
            await("relogin_avatar_not_visible") { art("parrot", 1) }
            check(!text("함께 달릴 친구를 골라주세요"))
            click("로그아웃")

            login("카카오로 로그인")
            await("existing_member_avatar_action_missing") { text("함께 달릴 친구 고르기") }
            check(!text("함께 달릴 친구를 골라주세요"))
            click("함께 달릴 친구 고르기")
            click("펭귄")
            click("이 친구와 시작하기")
            click("선택 확정")
            click("내 정보")
            await("existing_xp_avatar_stage_not_visible") { art("penguin", 3) }
            click("내 아바타 상세 보기")
            await("existing_xp_achievements_not_visible") {
                text("320 XP") && text("획득한 업적") && text("이용 완료 10회")
            }
            capture("avatar-existing-xp.png")
            validate("d.e.f", "penguin", 320, 3)
            validate("a.b.c", "parrot", 0, 1)
            result.putString("avatar_qa", "touch carousel, confirmation, first login, relogin, XP, achievements, and account isolation passed")
            success = true
        } catch (error: Throwable) {
            result.putString("error", error.message ?: error.javaClass.simpleName)
        } finally {
            allowFinish.complete(Unit)
            screen?.let { activity -> host.runOnMainSync { activity.finish() } }
            DesignPreviewActivity.installOfflineLogin(null)
            host.finish(if (success) Activity.RESULT_OK else Activity.RESULT_CANCELED, result)
        }
    }
}
