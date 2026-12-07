package com.driveup.app

import android.annotation.SuppressLint
import android.content.Intent
import android.os.Bundle
import android.view.ViewGroup
import androidx.core.view.WindowCompat
import android.webkit.WebView
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.lifecycle.lifecycleScope
import androidx.compose.runtime.*
import kotlinx.coroutines.launch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import java.net.SocketTimeoutException
import org.json.JSONObject
import java.net.URLEncoder
import java.net.URI
import android.net.Uri
import android.os.SystemClock

private const val NAVIGATION_ATTEMPTS_PATH = "/api/v1/debug/navigation-attempts"
private val navigationAttemptId = Regex("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")

internal fun bridgeActionFits(action: String, characters: Int, utf8Bytes: Int): Boolean =
    when (action) {
        "map.routes" -> utf8Bytes <= NativeRouteState.MAX_BYTES
        "map.academies" -> utf8Bytes <= 256 * 1024
        else -> characters <= 32_768
    }

/** Bundled UI prototype; original native integrations remain in MainActivity. */
class DesignPreviewActivity : ComponentActivity() {
    internal class LoginEntry(
        val flow: NativeSocialOAuth,
        val recover: (suspend (token: String, path: String, method: String, body: JSONObject?) -> JSONObject)? = null,
        val openBrowser: (URI) -> Unit,
    )

    companion object {
        private const val BACK_ACK_WINDOW_MS = 1500L
        private val BUNDLED_PAGES = setOf("/assets/ui-preview/index.html", "/assets/ui-preview/qa/handoff-routes.html", "/assets/ui-preview/qa/vehicle-heading.html")
        @Volatile private var probeLogin: LoginEntry? = null
        internal fun installOfflineLogin(entry: LoginEntry?) {
            check(BuildConfig.DEBUG && BuildConfig.OFFLINE_GUIDANCE_PROBE)
            probeLogin = entry
        }
    }

    private val socialLogin by lazy {
        if (!BuildConfig.DEBUG || BuildConfig.REPLAY_MODE) null
        else if (BuildConfig.OFFLINE_GUIDANCE_PROBE) probeLogin
        else NativeOAuthCallbackActivity.redirect?.takeIf { BuildConfig.ANDROID_OAUTH_ORIGIN.isNotEmpty() }?.let {
            runCatching {
                val flow = NativeSocialOAuth.forHttps(
                    URI(BuildConfig.ANDROID_OAUTH_ORIGIN), BuildConfig.ANDROID_OAUTH_KEY,
                    URI(BuildConfig.ANDROID_OAUTH_ACCOUNT_BASE), it, SystemClock::elapsedRealtime, localRelay=BuildConfig.DEBUG && BuildConfig.ANDROID_OAUTH_LOCAL_RELAY,
                    vault = if (BuildConfig.ANDROID_OAUTH_LOCAL_RELAY) null else NativeSessionVault(applicationContext),
                )
                LoginEntry(flow) { url ->
                    val destination=if(BuildConfig.DEBUG && BuildConfig.ANDROID_OAUTH_LOCAL_RELAY) "http://127.0.0.1:5173/auth/native-start?authorize="+URLEncoder.encode(url.toASCIIString(),"UTF-8") else url.toASCIIString()
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(destination)).addCategory(Intent.CATEGORY_BROWSABLE))
                }
            }.getOrNull()
        }
    }
    private var loginHistoryScope = java.util.UUID.randomUUID().toString()
    private var socialLoginRequest: String? = null
    private var socialLoginRevision = 0L
    private val loginRecoveryWork = NativeGuidanceWork()
    private enum class LoginClearReason { BEGIN, SIGN_OUT, HTTP401, PAGE_STARTED, DESTROY }
    private var lastLoginClearReason: LoginClearReason? = null
    private enum class LoginClearAction { PREFERENCES, STATUS, GROWTH, AVATAR, PLACES, ANALYZE, NAVIGATION, OTHER }
    private var lastLoginClearAction: LoginClearAction? = null
    private fun loginClearAction(pathOrAction: String): LoginClearAction = when (pathOrAction.substringBefore('?')) {
        "/api/v1/preferences", "preferences", "preferences.write", "auth.continue", "navigation.account.sync",
        "/api/v1/onboarding", "onboarding.read", "onboarding.write" -> LoginClearAction.PREFERENCES
        "/api/v1/preview-status", "status" -> LoginClearAction.STATUS
        "/api/v1/growth", "growth.read" -> LoginClearAction.GROWTH
        "/api/v1/avatar", "avatar.read", "avatar.write" -> LoginClearAction.AVATAR
        "/api/v1/places", "places" -> LoginClearAction.PLACES
        "/api/v1/routes/analyze", "analyze" -> LoginClearAction.ANALYZE
        else -> if (pathOrAction.startsWith("/api/v1/navigation/") || pathOrAction.startsWith("/api/v1/replay/") ||
            pathOrAction.startsWith("/api/v1/debug/navigation-attempts") || pathOrAction.startsWith("navigation.") ||
            pathOrAction.startsWith("member.") || pathOrAction.startsWith("auth.recovery.")) LoginClearAction.NAVIGATION else LoginClearAction.OTHER
    }
    private var loginClearCount = 0L

    private fun clearSocialLogin(reason: LoginClearReason, action: LoginClearAction? = null) {
        lastLoginClearReason = reason
        lastLoginClearAction = action
        ++loginClearCount
        navigationAccountActive = false
        resetNavigationContext()
        loginHistoryScope = java.util.UUID.randomUUID().toString()
        ++socialLoginRevision
        loginRecoveryWork.cancelAll()
        socialLoginRequest = null
        socialLogin?.flow?.signOut(forget = reason == LoginClearReason.BEGIN || reason == LoginClearReason.SIGN_OUT)
    }

    private fun socialLoginStatus(): JSONObject {
        val signedIn = socialLogin?.flow?.accessToken != null
        return JSONObject().put("enabled", socialLogin != null).put("signed_in", signedIn)
            .put("history_scope",if(signedIn) loginHistoryScope else PreviewConnection.historyScope())
            .put("recovery_revision", if (signedIn && socialLogin?.recover != null) socialLoginRevision else JSONObject.NULL)
            .also { status -> if (BuildConfig.DEBUG) {
                status.put("account_active", navigationAccountActive).put("account_revision", navigationAccountRevision)
                    .put("page_generation", pageGeneration).put("lifecycle", lifecycle.currentState.name)
                    .put("last_clear_reason", lastLoginClearReason?.name ?: JSONObject.NULL)
                    .put("last_clear_action", lastLoginClearAction?.name ?: JSONObject.NULL)
                    .put("clear_count", loginClearCount).put("login_pending", socialLoginRequest != null)
                    .put("navigation_finish_stage",finishStage.name).put("navigation_finish_failed",finishFailed)
            } }
    }

    private fun accountApi(revision: Long): Api {
        val login=socialLogin ?: return Api(revision)
        val token=login.flow.accessToken ?: return Api(revision)
        val loginRevision=socialLoginRevision
        val page=pageGeneration
        val current={ !isDestroyed && page==pageGeneration && loginRevision==socialLoginRevision &&
            login.flow.accessToken==token && revision==navigationAccountRevision }
        val member=if(BuildConfig.OFFLINE_GUIDANCE_PROBE) null else
            NativeMemberApi(URI(BuildConfig.ANDROID_OAUTH_ACCOUNT_BASE),token,current)
        return Api(revision) {path,method,body ->
            check(current())
            val result=try {
                if(BuildConfig.OFFLINE_GUIDANCE_PROBE) checkNotNull(login.recover)(token,path,method,body)
                else checkNotNull(member).request(path,method,body)
            } catch(error: MemberHttpException) {
                if(error.status==401 && current()) {
                    clearSocialLogin(LoginClearReason.HTTP401, loginClearAction(path))
                    preview?.evaluateJavascript("window.dispatchEvent(new Event('driveup-auth-expired'))",null)
                }
                throw error
            }
            check(current())
            result
        }
    }

    private var guidancePreview: NativeGuidancePreview?=null
    private fun guidanceEngine(): NativeGuidancePreview {
        check(BuildConfig.DEBUG && socialLogin?.flow?.accessToken==null)
        return guidancePreview ?: (Class.forName("com.driveup.app.diagnostics.AndroidGuidancePreview")
            .getConstructor(android.content.Context::class.java).newInstance(applicationContext) as NativeGuidancePreview).also {guidancePreview=it}
    }
    private val replayHandoff = NativeReplayHandoff()
    private val guidancePreparation = NativeGuidancePreparation()
    private val guidanceWork = NativeNavigationWork()
    private enum class FinishStage { IDLE, READING_STATE, STOPPING, RECOVERING, CAPTURING_EVIDENCE, WRITING_RECORD, CLOSING, COMPLETE }
    private var finishStage = FinishStage.IDLE
    private var finishFailed = false
    private val recoveryWork = NativeGuidanceWork()
    private var memberNavigation: NativeMemberNavigation?=null
    private data class OriginIntent(val requestId: String,val page: Int)
    private var originIntent: OriginIntent?=null
    private var guidancePosition by mutableStateOf<GuidanceMapPosition?>(null)
    private val guidanceHost: NativeGuidanceHost? by lazy {
        if(!BuildConfig.DEBUG) null else try {
            (Class.forName("com.driveup.app.diagnostics.DebugNativeGuidanceHost")
                .getConstructor(android.content.Context::class.java).newInstance(this) as NativeGuidanceHost)
        .also { host -> host.setPositionListener { position -> runOnUiThread {
            val accepted = position?.takeIf {
                mapBounds != null && host.matchesPosition(it) &&
                    ((renderedCount == 1 && positionMatchesMap(it, renderedState)) ||
                        (mapForNavigation && it.source == "LIVE" && it.progress == null &&
                            it.owner == mapOwner && host.ownsMapOwner(mapOwner)))
            }
            if (guidancePosition == accepted && (accepted?.source != "REPLAY" || followState?.routeRevision == renderedState.revision))
                return@runOnUiThread
            guidancePosition = accepted
            if(accepted?.source=="REPLAY" && accepted.heading!=null && accepted.progress!=null && !accepted.lastKnown) {
                followState=NativeMapFollow(accepted.owner,accepted.routeId,renderedState.revision,
                    (followState?.sequence ?: 0)+1,accepted.point,accepted.heading,18,true,accepted.progress)
            } else followState=null
            invalidateBackgroundPresentation(host)
        } } }
        } catch (_: Exception) { null }
    }
    private val guidancePermission = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()) { }
    private val originPermission: NativeOriginPermission by lazy {
        NativeOriginPermission(
            launch={originPermissionLauncher.launch(arrayOf(android.Manifest.permission.ACCESS_FINE_LOCATION,android.Manifest.permission.ACCESS_COARSE_LOCATION))},
            foreground={lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)},
            generation={pageGeneration},
            precise={guidanceHost?.originStatus()?.optBoolean("precise_permission")==true},
        )
    }
    private val originPermissionLauncher: androidx.activity.result.ActivityResultLauncher<Array<String>> = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()) {originPermission.returned()}
    private var preview: WebView? = null
    private var connectionOpen by mutableStateOf(false)
    private var mapOpen by mutableStateOf(false)
    private val embeddedMapDiagnostics=NativeMapDiagnostics()
    private val dialogMapDiagnostics=NativeMapDiagnostics()
    private var mapBounds by mutableStateOf<List<Float>?>(null)
    private var mapOverlays by mutableStateOf(emptyList<NativeMapOverlay>())
    private var mapOwner = ""
    private var mapBackdrop by mutableStateOf(false)
    private var mapForAcademies by mutableStateOf(false)
    private var academyMap by mutableStateOf<NativeAcademyMap?>(null)
    private var academyPaddingBottom by mutableIntStateOf(0)
    private var mapComparison by mutableStateOf(false)
    private var comparisonPaddingBottom by mutableStateOf<Int?>(null)
    private var mapForNavigation by mutableStateOf(false)
    private var mapNight by mutableStateOf(false)
    private var mapTouchView: android.view.View? = null
    private var inFlight = 0
    private var backRequest = 0L
    private var backStarted: Long? = null
    private val webBack = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() = dispatchWebBack()
    }
    private var pageGeneration = 0
    private var navigationAccountRevision = 0L
    private var navigationAccountActive = false
    private val routeGate = NativeRouteGate()
    private val followGate = NativeMapFollowGate()
    private var followState by mutableStateOf<NativeMapFollow?>(null)
    private var routeState by mutableStateOf(NativeRouteState())
    private var renderedState = NativeRouteState()
    private var renderedCount = -1
    private var guidanceMapMinimumRevision=0L
    private fun invalidateBackgroundPresentation(host: NativeGuidanceHost) {
        if(host.backgroundOwns(mapOwner) && !host.matchesMap(mapOwner,renderedState) && routeState.routes.isNotEmpty()) {
            host.presentationReady(false)
            routeState=routeState.copy(routes=emptyList(),selectedRouteId=null)
            renderedCount=-1
            preview?.alpha=0f
            if(lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) notifyResume()
        }
    }
    private fun resetNavigationContext(keepHomeMap: Boolean = false) {
        finishStage=FinishStage.IDLE;finishFailed=false
        guidancePreview?.close()
        memberNavigation=null
        replayHandoff.invalidate()
        guidancePreparation.invalidate()
        originIntent = null
        originPermission.invalidate()
        guidanceWork.cancelAll()
        recoveryWork.cancelAll()
        guidanceHost?.dispose()
        preview?.alpha=1f
        followGate.clear(); followState=null
        guidancePosition = null
        guidanceMapMinimumRevision = 0
        mapOpen = false
        // The mounted Home WebView skips sending an unchanged map layout.
        if (keepHomeMap && mapBounds != null && mapBackdrop && !mapForNavigation && !mapComparison && !mapForAcademies) return

        routeGate.reset()
        routeState = routeGate.state
        mapBounds = null
        mapOverlays = emptyList()
        mapOwner = ""
        mapBackdrop = false
        mapForAcademies = false
        academyMap = null
        academyPaddingBottom = 0
        mapComparison = false
        mapForNavigation = false
        mapNight = false
        mapTouchView = null
        renderedState = NativeRouteState()
        renderedCount = -1
    }

    private suspend fun activeNavigationAttempt(request: suspend (String,String,JSONObject?) -> JSONObject): JSONObject? {
        val result = request("$NAVIGATION_ATTEMPTS_PATH/active","GET",null)
        val attempt = result.get("attempt")
        if (attempt == JSONObject.NULL) return null
        require(attempt is JSONObject)
        val id = attempt.getString("id")
        require(navigationAttemptId.matches(id))
        val version = attempt.get("route_version")
        require((version is Int || version is Long) && attempt.getLong("route_version") > 0)
        require(attempt.getString("state") in setOf("READY", "NAVIGATING", "REROUTING"))
        return JSONObject().put("id", id).put("route_version", version)
    }

    private suspend fun recoverNavigation(
        action: String,
        payload: JSONObject,
        request: suspend (String,String,JSONObject?) -> JSONObject,
    ): JSONObject {
        if (action.endsWith(".check")) {
            require(payload.length() == 0)
            return JSONObject().put("attempt", activeNavigationAttempt(request) ?: JSONObject.NULL)
        }
        require(payload.length() == 2)
        val attemptId = payload.getString("id")
        val version = payload.get("route_version")
        require(navigationAttemptId.matches(attemptId) && (version is Int || version is Long))
        val routeVersion = payload.getLong("route_version")
        require(routeVersion > 0)
        val result = request("$NAVIGATION_ATTEMPTS_PATH/$attemptId/finish", "POST",
            JSONObject().put("route_version", routeVersion).put("outcome", "ABORTED"))
        val returnedVersion = result.get("route_version")
        check((returnedVersion is Int || returnedVersion is Long) && result.getString("id") == attemptId &&
            result.getString("state") == "ABORTED" && result.getLong("route_version") >= routeVersion)
        return JSONObject().put("closed", true)
    }
    private fun rendered(state: NativeRouteState, count: Int) {
        runOnUiThread {
            if(state.owner == mapOwner && state.revision==routeState.revision) {
                val host=guidanceHost
                val wasReady = renderedCount == 1 && host?.matchesMap(state.owner, renderedState) == true
                renderedState=state;renderedCount=count
                val ready=count==1 && host?.matchesMap(state.owner,state)==true
                if (host?.ownsMapOwner(state.owner) == true) host.presentationReady(ready)
                // While an owner's map is swapping geometries its vehicle keeps receiving GPS.
                val replacingMemberMap = count >= 0 && mapForNavigation && memberNavigation?.owns(state.owner) == true
                if(!ready && wasReady && !replacingMemberMap && host?.backgroundOwns(state.owner)!=true) {guidanceWork.presentationLost(state.owner);if(!guidanceWork.isFinishing(state.owner)) {if(lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) host?.pause() else host?.pauseForUi()}}
                if(host!=null) invalidateBackgroundPresentation(host)
            }
        }
    }
    private fun onComparisonRouteSelected(state: NativeRouteState, id: String) {
        if (!mapComparison || !state.selectable || state.owner != mapOwner || state.revision != routeState.revision ||
            state.routes.none { it.id == id }) return
        val detail = JSONObject().put("owner", state.owner).put("revision", state.revision).put("routeId", id)
        preview?.evaluateJavascript("window.dispatchEvent(new CustomEvent('driveup-map-route-select',{detail:$detail}))", null)
    }
    private fun onAcademySelected(state: NativeAcademyMap, id: String) {
        if (!mapForAcademies || state.owner != mapOwner || academyMap?.pins?.none { it.id == id } != false) return
        val detail = JSONObject().put("owner", state.owner).put("id", id)
        preview?.evaluateJavascript("window.dispatchEvent(new CustomEvent('driveup-map-academy-select',{detail:$detail}))", null)
    }
    private fun onAcademyCallouts(owner: String, visible: Boolean) {
        runOnUiThread {
            if (mapForAcademies && owner == mapOwner) {
                val detail = JSONObject().put("owner", owner).put("visible", visible)
                preview?.evaluateJavascript("window.dispatchEvent(new CustomEvent('driveup-academy-callouts',{detail:$detail}))", null)
            }
        }
    }
    private fun onAcademyStatus(owner: String, failed: Boolean) {
        if (!mapForAcademies || owner != mapOwner) return
        val detail = JSONObject().put("owner", owner).put("failed", failed)
        preview?.evaluateJavascript("window.dispatchEvent(new CustomEvent('driveup-map-academy-status',{detail:$detail}))", null)
    }
    private fun publishNavigationHeading(heading: Int?, usingCompass: Boolean) {
        if (!mapForNavigation || mapOwner.isBlank() || guidanceHost?.ownsMapOwner(mapOwner) != true) return
        val detail = JSONObject().put("owner", mapOwner)
            .put("heading", heading ?: JSONObject.NULL).put("compass", usingCompass)
        preview?.evaluateJavascript("window.dispatchEvent(new CustomEvent('driveup-navigation-heading',{detail:$detail}))", null)
    }

    private fun notifyResume() { preview?.evaluateJavascript("window.dispatchEvent(new Event('driveup-native-resume'))", null) }
    private fun isBundledUiPage(url: String): Boolean {
        val uri = Uri.parse(url)
        return uri.scheme == "https" && uri.encodedAuthority == "appassets.androidplatform.net" &&
            uri.encodedPath in BUNDLED_PAGES
    }

    private fun fallbackBack(web: WebView?) {
        val history = web?.copyBackForwardList()
        val previousUrl = if (history != null && history.currentIndex > 0)
            history.getItemAtIndex(history.currentIndex - 1)?.url else null
        if (web != null && previousUrl != null && isBundledUiPage(previousUrl)) {
            web.goBack()
            return
        }
        webBack.isEnabled = false
        try { onBackPressedDispatcher.onBackPressed() }
        finally { webBack.isEnabled = true }
    }

    private fun dispatchWebBack() {
        val decor = window.decorView
        if (ViewCompat.getRootWindowInsets(decor)?.isVisible(WindowInsetsCompat.Type.ime()) == true) {
            WindowCompat.getInsetsController(window, decor).hide(WindowInsetsCompat.Type.ime())
            return
        }
        // Dialog windows normally receive back first. Cover a pending Compose update too.
        if (connectionOpen) { connectionOpen = false; return }
        if (mapOpen) { mapOpen = false; return }
        val web = preview
        val url = web?.url
        if (web == null || url == null || !isBundledUiPage(url) || !web.settings.javaScriptEnabled) {
            fallbackBack(web)
            return
        }
        val now = SystemClock.elapsedRealtime()
        backStarted?.let { started ->
            // Ignore repeats while JS is running. A later intentional press can still
            // leave a frozen renderer, without replaying the original JS event.
            if (now - started >= BACK_ACK_WINDOW_MS) {
                invalidateWebBack()
                fallbackBack(web)
            }
            return
        }
        val generation = pageGeneration
        val request = ++backRequest
        backStarted = now
        val deadline = System.currentTimeMillis() + BACK_ACK_WINDOW_MS
        val script = """window === window.top && location.href === ${JSONObject.quote(url)} &&
            Date.now() <= $deadline && !window.dispatchEvent(new Event('driveup-back', {cancelable:true}))"""
        try {
            web.evaluateJavascript(script) { handled ->
                if (request != backRequest) return@evaluateJavascript
                backStarted = null
                if (handled != "true" && generation == pageGeneration && web === preview && web.url == url &&
                    !isDestroyed && !isFinishing) fallbackBack(web)
            }
        } catch (_: IllegalStateException) {
            invalidateWebBack()
            if (!isDestroyed && !isFinishing) fallbackBack(null)
        }
    }

    private fun invalidateWebBack() {
        backStarted = null
        backRequest++
    }

    private fun validateMemberPreferences(payload: JSONObject) {
        val required = setOf("left_turn", "uturn", "congestion", "max_extra_minutes")
        val optional = setOf("right_turn", "complex_maneuver", "max_extra_minutes_per_100km")
        val fields = payload.keys().asSequence().toSet()
        require(fields.containsAll(required) && fields.all { it in required || it in optional })
        for (key in fields) {
            val limit = if (key == "max_extra_minutes" || key == "max_extra_minutes_per_100km") 30 else 4
            val value = payload.get(key)
            require(value is Int && value in 0..limit)
        }
    }

    private fun installBridge(web: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(web, "DriveUpNative", setOf("https://appassets.androidplatform.net")) { _, message, origin, mainFrame, reply ->
            if (!mainFrame || origin.toString() != "https://appassets.androidplatform.net") return@addWebMessageListener
            val text = message.data ?: return@addWebMessageListener
            if (text.length > NativeRouteState.MAX_BYTES) return@addWebMessageListener
            val utf8Bytes = text.toByteArray(Charsets.UTF_8).size
            if (utf8Bytes > NativeRouteState.MAX_BYTES) return@addWebMessageListener
            val request = try { JSONObject(text) } catch (_: Exception) { return@addWebMessageListener }
            val action = request.optString("action")
            if (!bridgeActionFits(action, text.length, utf8Bytes)) return@addWebMessageListener
            val id = request.optString("id")
            if (!id.matches(Regex("[a-zA-Z0-9-]{1,80}"))) return@addWebMessageListener
            val accountSync = action == "navigation.account.sync"
            val mapAction = action.startsWith("map.")
            val onboardingAction = action == "onboarding.read" || action == "onboarding.write"
            val avatarAction = action == "avatar.read" || action == "avatar.write"
            val navigationAction = !accountSync && (action.startsWith("member.") || action.startsWith("navigation.") ||
                action.startsWith("replay.guidance.") || action.startsWith("location.") || mapAction || onboardingAction || avatarAction)
            if (!accountSync && action != "auth.signOut" && inFlight >= 8) { reply.postMessage(JSONObject().put("id",id).put("ok",false).put("error","요청이 많아요. 잠시 후 다시 시도해 주세요.").toString()); return@addWebMessageListener }
            inFlight++
            val requestGeneration = pageGeneration
            val requestLoginRevision = socialLoginRevision
            val accountRevision = navigationAccountRevision
            lifecycleScope.launch {
                val response = JSONObject().put("id", id)
                try {
                    check(requestGeneration == pageGeneration)
                    val payload = request.optJSONObject("payload") ?: JSONObject()
                    val navigationApi = accountApi(accountRevision)
                    if (navigationAction && navigationAccountRevision != 0L) {
                        val supplied = request.opt("account_revision")
                        val guestMap = mapAction && socialLogin?.flow?.accessToken == null
                        check((navigationAccountActive || guestMap) && accountRevision == navigationAccountRevision &&
                            (supplied is Int || supplied is Long) && request.getLong("account_revision") == accountRevision)
                    }
                    val result = when (action) {
                        "auth.status" -> {
                            require(payload.length() == 0)
                            if (socialLoginRequest == null) {
                                socialLogin?.flow?.restoreSavedSession()
                                socialLogin?.flow?.historyScope?.let { loginHistoryScope = it }
                            }
                            socialLoginStatus()
                        }
                        "auth.begin" -> {
                            check(lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            check(socialLoginRequest == null)
                            require(payload.length() == 1)
                            val login = checkNotNull(socialLogin)
                            val provider = NativeSocialOAuth.Provider.entries.single { it.wireName == payload.getString("provider") }
                            clearSocialLogin(LoginClearReason.BEGIN)
                            socialLoginRequest = id
                            try {
                                check(login.flow.loginInBrowser(provider, login.openBrowser) &&
                                    requestGeneration == pageGeneration && socialLoginRequest == id)
                                login.flow.historyScope?.let { loginHistoryScope = it }
                                socialLoginStatus()
                            } finally {
                                if (socialLoginRequest == id) socialLoginRequest = null
                            }
                        }
                        "auth.signOut" -> {
                            require(payload.length() == 0)
                            clearSocialLogin(LoginClearReason.SIGN_OUT)
                            socialLoginStatus()
                        }
                        "auth.continue" -> {
                            require(payload.length()==0)
                            check(lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            check(socialLogin?.flow?.accessToken!=null)
                            resetNavigationContext()
                            check(guidanceHost?.originStatus()?.optBoolean("cleanup_pending")==false)
                            navigationApi.request("/api/v1/preferences")
                            JSONObject().put("ready",true).put("history_scope",loginHistoryScope)
                        }
                        "auth.recovery.check", "auth.recovery.stop" -> {
                            check(BuildConfig.OFFLINE_GUIDANCE_PROBE &&
                                lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            val version = payload.get("login_revision")
                            require(version is Int || version is Long)
                            val revision = payload.getLong("login_revision")
                            check(revision == socialLoginRevision)
                            payload.remove("login_revision")
                            val login = checkNotNull(socialLogin)
                            val token = checkNotNull(login.flow.accessToken)
                            val recover = checkNotNull(login.recover)
                            val result = loginRecoveryWork.run(id, replace = false) {
                                recoverNavigation(action,payload) { path,method,body -> recover(token,path,method,body) }
                            }
                            check(revision == socialLoginRevision)
                            result
                        }
                        "navigation.account.sync" -> {
                            check(BuildConfig.DEBUG && (BuildConfig.OFFLINE_GUIDANCE_PROBE || socialLogin?.flow?.accessToken!=null || payload.optBoolean("active")==false))
                            require(payload.length() == 2)
                            val revision = payload.get("revision")
                            val active = payload.get("active")
                            require((revision is Int || revision is Long) && active is Boolean)
                            val next = payload.getLong("revision")
                            check(next > navigationAccountRevision)
                            navigationAccountRevision = next
                            navigationAccountActive = false
                            resetNavigationContext()
                            check(guidanceHost?.originStatus()?.optBoolean("cleanup_pending") == false)
                            if (active) {
                                recoveryWork.run(id) { accountApi(next).request("/api/v1/preferences") }
                                check(next == navigationAccountRevision && requestGeneration == pageGeneration)
                            }
                            navigationAccountActive = active
                            JSONObject().put("revision", next)
                        }
                        "location.settings" -> {
                            check(BuildConfig.DEBUG && !BuildConfig.REPLAY_MODE && !BuildConfig.OFFLINE_GUIDANCE_PROBE && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            require(payload.keys().asSequence().toSet()==setOf("target"))
                            val settings=when(payload.getString("target")) {
                                "device" -> Intent(android.provider.Settings.ACTION_LOCATION_SOURCE_SETTINGS)
                                "app" -> Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.fromParts("package",packageName,null))
                                else -> error("Unknown location settings target")
                            }
                            originIntent=null;originPermission.invalidate();guidancePreparation.invalidate();guidanceWork.cancelAll()
                            requireNotNull(guidanceHost).pause()
                            startActivity(settings)
                            JSONObject().put("opened",true)
                        }
                        "location.begin" -> {
                            check(BuildConfig.DEBUG && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            require(payload.keys().asSequence().toSet()==setOf("request_id"))
                            val requestId=payload.getString("request_id")
                            require(requestId.matches(Regex("[a-zA-Z0-9-]{1,80}")))
                            val host=requireNotNull(guidanceHost)
                            originPermission.invalidate()
                            originIntent?.let {host.cancelOrigin(it.requestId)}
                            originIntent=null
                            val status=host.originStatus()
                            if(status.getBoolean("supported")) originIntent=OriginIntent(requestId,pageGeneration)
                            status.put("request_id",requestId)
                        }
                        "location.status" -> {
                            check(BuildConfig.DEBUG && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            requireNotNull(guidanceHost).originStatus()
                        }
                        "location.permission" -> {
                            check(BuildConfig.DEBUG && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            require(payload.keys().asSequence().toSet()==setOf("request_id"))
                            val host=requireNotNull(guidanceHost)
                            check(host.originStatus().getBoolean("supported"))
                            val requestId=payload.getString("request_id")
                            val intent=requireNotNull(originIntent)
                            require(intent.requestId==requestId && intent.page==pageGeneration)
                            originPermission.request(requestId)
                            check(requestGeneration==pageGeneration && originIntent===intent)
                            host.originStatus().put("request_id",requestId)
                        }
                        "location.current" -> {
                            check(BuildConfig.DEBUG && !BuildConfig.REPLAY_MODE && !BuildConfig.OFFLINE_GUIDANCE_PROBE && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            require(payload.keys().asSequence().toSet()==setOf("request_id"))
                            val intent=requireNotNull(originIntent)
                            require(intent.requestId==payload.getString("request_id") && intent.page==pageGeneration)
                            try {
                                val position=requireNotNull(guidanceHost).captureOrigin(intent.requestId)
                                check(originIntent===intent && requestGeneration==pageGeneration && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                                position
                            } finally {if(originIntent===intent) originIntent=null}
                        }
                        "location.cancel" -> {
                            check(BuildConfig.DEBUG)
                            val requestId=payload.getString("request_id")
                            require(requestId.matches(Regex("[a-zA-Z0-9-]{1,80}")))
                            if(originIntent?.requestId==requestId) originIntent=null
                            originPermission.cancel(requestId)
                            guidanceHost?.cancelOrigin(requestId)
                            JSONObject().put("cancelled",true)
                        }
                        "preferences" -> navigationApi.request("/api/v1/preferences")
                        "preferences.write" -> {
                            check(socialLogin?.flow?.accessToken!=null)
                            validateMemberPreferences(payload)
                            navigationApi.request("/api/v1/preferences","PUT",payload)
                        }
                        "onboarding.read" -> {
                            check(socialLogin?.flow?.accessToken != null)
                            require(payload.length() == 0)
                            navigationApi.request("/api/v1/onboarding")
                        }
                        "onboarding.write" -> {
                            check(socialLogin?.flow?.accessToken != null)
                            when (payload.getString("action")) {
                                "skip" -> require(payload.keys().asSequence().toSet() == setOf("action"))
                                "complete" -> {
                                    require(payload.keys().asSequence().toSet() == setOf("action", "preferences"))
                                    val preferences = payload.getJSONObject("preferences")
                                    validateMemberPreferences(preferences)
                                    require(preferences.has("max_extra_minutes_per_100km"))
                                }
                                else -> error("Invalid onboarding action")
                            }
                            navigationApi.request("/api/v1/onboarding", "PUT", payload)
                        }
                        "avatar.read" -> {
                            check(socialLogin?.flow?.accessToken != null)
                            require(payload.length() == 0)
                            navigationApi.request("/api/v1/avatar")
                        }
                        "avatar.write" -> {
                            check(socialLogin?.flow?.accessToken != null)
                            require(payload.keys().asSequence().toSet() == setOf("avatar_kind"))
                            require(payload.getString("avatar_kind") in setOf("chick", "parrot", "penguin"))
                            navigationApi.request("/api/v1/avatar", "PUT", payload)
                        }
                        "places" -> {
                            val q = payload.getString("q").trim()
                            require(q.length in 1..80)
                            navigationApi.request("/api/v1/places?q=" + URLEncoder.encode(q, "UTF-8"))
                        }
                        "analyze" -> {
                            require(payload.keys().asSequence().toSet() == setOf("origin","destination","preferences"))
                            navigationApi.request("/api/v1/routes/analyze", "POST", payload)
                        }
                        "status" -> navigationApi.request("/api/v1/preview-status")
                        "history.scope" -> JSONObject().put("id", if(socialLogin?.flow?.accessToken != null) loginHistoryScope else PreviewConnection.historyScope())
                        "growth.read" -> navigationApi.request("/api/v1/growth")
                        "notifications.read" -> NotificationPreferences.read(applicationContext, payload)
                        "notifications.write" -> NotificationPreferences.write(applicationContext, payload)
                        "handoff.routes" -> {
                            check(BuildConfig.DEBUG && BuildConfig.SAVED_ROUTE_PREVIEW)
                            assets.open("route-handoff.json").bufferedReader(Charsets.UTF_8).use { JSONObject(it.readText()) }
                        }
                        "replay.samples" -> {
                            check(BuildConfig.DEBUG && BuildConfig.REPLAY_MODE)
                            Api().request("/api/v1/replay/samples")
                        }
                        "replay.status" -> {
                            check(BuildConfig.DEBUG)
                            val supported = navigationApi.request("/api/v1/preview-status").optBoolean("saved_real_guidance", false)
                            JSONObject().put("mode",if(BuildConfig.REPLAY_MODE) "REPLAY" else "REAL").put("saved_real_guidance",supported).put("embedded_guidance",supported && guidanceHost!=null)
                                .put("navigation_recovery", BuildConfig.OFFLINE_GUIDANCE_PROBE)
                        }
                        "navigation.recovery.check", "navigation.recovery.stop" -> {
                            check(BuildConfig.DEBUG && BuildConfig.OFFLINE_GUIDANCE_PROBE &&
                                lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            check(socialLogin?.flow?.accessToken == null)
                            recoveryWork.run(id, replace = false) {
                                recoverNavigation(action,payload,navigationApi::request)
                            }
                        }
                        "navigation.currentAddress" -> {
                            check(navigationAccountActive && socialLogin?.flow?.accessToken != null)
                            require(payload.length() == 2 && (payload.get("route_version") is Int || payload.get("route_version") is Long))
                            val member = checkNotNull(memberNavigation)
                            member.currentAddress(payload.getString("owner"), payload.getLong("route_version"), {
                                guidancePosition?.takeIf { memberNavigation === member && guidanceHost?.matchesPosition(it) == true }
                            }, SystemClock::elapsedRealtime)
                        }
                        "member.history", "member.get", "member.active", "member.finish" -> {
                            check(socialLogin?.flow?.accessToken!=null)
                            val path=NativeMemberNavigation.PATH
                            when(action) {
                                "member.history" -> {
                                    val limit=payload.optInt("limit",20);require(limit in 1..100)
                                    val before=if(payload.has("before")) "&before=${payload.getLong("before").also {require(it>0)}}" else ""
                                    navigationApi.request("$path?limit=$limit$before")
                                }
                                "member.active" -> navigationApi.request("$path/active")
                                else -> {
                                    val target=payload.getString("id");require(navigationAttemptId.matches(target))
                                    if(action=="member.get") navigationApi.request("$path/$target")
                                    else {
                                        require(payload.getString("outcome")=="ABORTED")
                                        resetNavigationContext(keepHomeMap = true)
                                        check(guidanceHost?.originStatus()?.optBoolean("cleanup_pending")==false)
                                        navigationApi.request("$path/$target/finish","POST",JSONObject().put("route_version",payload.getLong("route_version")).put("outcome","ABORTED"))
                                    }
                                }
                            }
                        }
                        "navigation.finish" -> {
                            check(socialLogin?.flow?.accessToken!=null)
                            val owner=payload.getString("owner");val member=checkNotNull(memberNavigation);check(member.owns(owner))
                            val host=checkNotNull(guidanceHost)
                            finishStage=FinishStage.READING_STATE;finishFailed=false
                            try { guidanceWork.finish(owner) {
                                if(member.attempt?.optString("state") in setOf("ARRIVAL_ESTIMATED","REPLAY_FINISHED","ABORTED") && !host.originStatus().optBoolean("cleanup_pending")) {
                                    if (host.ownsMapOwner(owner)) {
                                        val closed = host.command(owner, "close", payload)
                                        check(closed.optBoolean("closed") && !closed.optBoolean("cleanup_pending"))
                                    }
                                    finishStage=FinishStage.COMPLETE
                                    return@finish JSONObject().put("closed",true).put("attempt",member.attempt)
                                }
                                val state=host.command(owner,"status",payload)
                                val outcome=member.chooseFinish(owner,state.optString("completion_kind"))
                                finishStage=FinishStage.STOPPING
                                host.pause();check(host.originStatus().optBoolean("cleanup_pending")==false)
                                finishStage=FinishStage.RECOVERING
                                val existing=member.ended()
                                val result=if(existing!=null) existing else {
                                    val evidence=if(outcome=="ARRIVAL_ESTIMATED") {
                                        finishStage=FinishStage.CAPTURING_EVIDENCE
                                        host.finishEvidence(owner)
                                    } else null
                                    finishStage=FinishStage.WRITING_RECORD
                                    member.finish(owner,evidence)
                                }
                                finishStage=FinishStage.CLOSING
                                val closed=host.command(owner,"close",payload)
                                check(closed.optBoolean("closed") && !closed.optBoolean("cleanup_pending"))
                                finishStage=FinishStage.COMPLETE
                                JSONObject().put("closed",true).put("attempt",result)
                            } } catch(error: Exception) {finishFailed=true;throw error}
                        }
                        "navigation.prepare" -> {
                            if(socialLogin?.flow?.accessToken!=null) {
                                check(lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                                val owner=payload.getString("owner");val host=checkNotNull(guidanceHost)
                                val generation=guidancePreparation.begin(owner)
                                originIntent=null;originPermission.invalidate()
                                guidanceWork.run(owner) {
                                    host.dispose();guidanceMapMinimumRevision=0
                                    val member=NativeMemberNavigation(navigationApi::request)
                                    val bundle=member.prepare(owner,payload)
                                    check(guidancePreparation.current(owner,generation))
                                    memberNavigation=member
                                    val prepared=host.load(owner,bundle)
                                    if (member.attempt?.let { it.optBoolean("supports_distance_samples") || it.optBoolean("supports_passage_samples") } == true) {
                                        host.configureMemberSamples { version, fix ->
                                            if (memberNavigation === member) member.observeSample(owner, version, fix, lifecycleScope)
                                        }
                                    }
                                    host.configureMemberMatch { version,fix -> member.matched(owner,version,fix) }
                                    host.configureMemberArrival { version, fixes ->
                                        check(memberNavigation === member && member.owns(owner) &&
                                            member.attempt?.getLong("route_version")==version)
                                        member.chooseFinish(owner, "ARRIVAL_ESTIMATE")
                                        member.finish(owner, fixes)
                                    }
                                    prepared.put("map_ready",false).put("member_attempt",member.attempt)
                                }
                            } else {
                            check(BuildConfig.DEBUG && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            val host=requireNotNull(guidanceHost)
                            val owner=payload.getString("owner")
                            val search=payload.getString("search_id");val route=payload.getString("route_id")
                            require(payload.get("route_version") is Int || payload.get("route_version") is Long)
                            val version=payload.getLong("route_version")
                            require(search.matches(Regex("[a-zA-Z0-9-]{1,80}")) && route.matches(Regex("[a-zA-Z0-9_.:-]{1,128}")) && version==1L)
                            val generation=guidancePreparation.begin(owner)
                            originIntent=null
                            originPermission.invalidate()
                            guidanceWork.run(owner) {
                                if (BuildConfig.OFFLINE_GUIDANCE_PROBE) {
                                    check(activeNavigationAttempt(navigationApi::request) == null) { "이전 안내를 먼저 종료해 주세요." }
                                }
                                host.dispose()
                                guidanceMapMinimumRevision=0
                                val bundle=navigationApi.request("/api/v1/replay/guidance?search_id=$search&route_id=$route&route_version=$version")
                                check(guidancePreparation.current(owner,generation) && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                                require(bundle.getString("search_id")==search && bundle.getString("route_id")==route && bundle.getLong("route_version")==version)
                                host.load(owner,bundle).put("map_ready",false)
                            }
                            }
                        }
                        "navigation.close" -> {
                            val owner=payload.getString("owner");guidancePreparation.cancel(owner);guidanceWork.cancel(owner)
                            try { preview?.alpha=1f;guidanceHost?.command(owner,"close",payload) ?: JSONObject().put("closed",true) }
                            catch (_: IllegalArgumentException) { JSONObject().put("closed",true) }
                        }
                        "navigation.reroute" -> {
                            check(BuildConfig.DEBUG && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            val owner=payload.getString("owner");val requestId=payload.getString("request_id")
                            val host=requireNotNull(guidanceHost)
                            val current=host.command(owner,"status",JSONObject())
                            require(payload.get("route_version") is Int || payload.get("route_version") is Long)
                            require(payload.getLong("route_version")==current.getLong("route_version") && payload.getString("search_id")==current.getString("search_id") && payload.getString("route_id")==current.getString("route_id"))
                            // The origin comes from the native confirmed fix, never the WebView payload.
                            if(payload.has("retry")) require(payload.get("retry") is Boolean)
                            guidanceWork.run(owner,replace=false) {
                                val member=memberNavigation?.takeIf { it.owns(owner) }
                                val body=if(member!=null || payload.optBoolean("retry",false))
                                    host.refreshReroute(owner,requestId,payload) else host.beginReroute(owner,requestId)
                                val startedAt = SystemClock.elapsedRealtime()
                                try {
                                    val result = withTimeoutOrNull(65000) {
                                        if (member != null) member.reroute(owner, body)
                                        else navigationApi.request("/api/v1/replay/reroute", "POST", body)
                                    } ?: throw SocketTimeoutException()
                                    check(requestGeneration==pageGeneration && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                                    val prepared=host.completeReroute(owner,requestId,result)
                                    guidanceMapMinimumRevision=routeState.revision+1;renderedCount=-1
                                    prepared.put("map_ready",false).put("request_id",requestId)
                                        .put("base_search_id",body.getString("search_id")).put("base_route_id",body.getString("route_id"))
                                        .put("base_route_version",body.getLong("route_version"))
                                } catch (error: CancellationException) {
                                    host.failReroute(owner, requestId)
                                    throw error
                                } catch (error: Exception) {
                                    host.failReroute(owner, requestId)
                                    if (member != null) logNavigationReconnect("reroute", error, SystemClock.elapsedRealtime() - startedAt)
                                    error("새 경로 요청에 실패했습니다.")
                                }
                            }
                        }
                        "navigation.start", "navigation.stop", "navigation.status", "navigation.mute", "navigation.permission", "navigation.cleanup", "navigation.visibility", "navigation.notifications", "navigation.sync", "navigation.present" -> {
                            check(BuildConfig.DEBUG && (lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED) || request.getString("action")=="navigation.visibility"))
                            val action=request.getString("action").substringAfter('.')
                            val host=requireNotNull(guidanceHost);val owner=payload.getString("owner")
                            val ready=mapBounds!=null && renderedCount==1 && renderedState.revision>=guidanceMapMinimumRevision && host.matchesMap(owner,renderedState)
                            if(action=="start") { check(ready);require(payload.has("route_version"));if(memberNavigation?.owns(owner)==true) require(payload.getString("source")=="LIVE") }
                            if(action=="cleanup") require(payload.has("route_version"))
                            if(payload.has("background")) require(payload.get("background") is Boolean)
                            if(action=="start" && payload.optBoolean("background",false)) host.configureBackgroundReroute { body ->
                                check(!isDestroyed && requestGeneration==pageGeneration && accountRevision==navigationAccountRevision)
                                val responseBody=memberNavigation?.takeIf {it.owns(owner)}?.reroute(owner,body) ?: navigationApi.request("/api/v1/replay/reroute","POST",body)
                                check(!isDestroyed && requestGeneration==pageGeneration && accountRevision==navigationAccountRevision)
                                responseBody
                            }
                            val result=if(action=="start" && payload.optBoolean("background",false)) host.startBackground(owner,payload)
                                else host.command(owner,if(action in setOf("permission","notifications")) "status" else action,payload)
                            if(action=="present") preview?.alpha=1f
                            if(action=="notifications" && android.os.Build.VERSION.SDK_INT>=33) guidancePermission.launch(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS))
                            if(action=="stop") {guidancePreparation.cancel(owner);guidanceWork.cancel(owner)}
                            if(action=="permission") guidancePermission.launch(arrayOf(android.Manifest.permission.ACCESS_FINE_LOCATION,android.Manifest.permission.ACCESS_COARSE_LOCATION))
                            result.put("map_ready",ready).put("location_settings_supported",!BuildConfig.REPLAY_MODE && !BuildConfig.OFFLINE_GUIDANCE_PROBE)
                        }
                        "replay.guidance.prepare" -> {
                            check(BuildConfig.DEBUG && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            val search = payload.getString("search_id")
                            val route = payload.getString("route_id")
                            val version = payload.getLong("route_version")
                            require(search.matches(Regex("[a-zA-Z0-9-]{1,80}")) && route.matches(Regex("[a-zA-Z0-9_.:-]{1,128}")) && version == 1L)
                            val generation = replayHandoff.begin()
                            val bundle = navigationApi.request("/api/v1/replay/guidance?search_id=$search&route_id=$route&route_version=$version")
                            val ticket = java.util.UUID.randomUUID().toString()
                            check(replayHandoff.prepare(generation, ticket, search, route, version, bundle))
                            JSONObject().put("ticket", ticket)
                        }
                        "replay.guidance.cancel" -> { replayHandoff.invalidate(); JSONObject() }
                        "guidance.preview.open" -> {
                            check(socialLogin?.flow?.accessToken==null && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            val selected=replayHandoff.consume(payload.getString("ticket")) ?: error("Expired preview")
                            guidanceEngine().load(selected).put("live_available",false)
                        }
                        "guidance.preview.status", "guidance.preview.replay", "guidance.preview.pause", "guidance.preview.mute", "guidance.preview.close" -> {
                            check(socialLogin?.flow?.accessToken==null)
                            checkNotNull(guidancePreview).command(action.substringAfterLast('.'),payload)
                        }
                        "replay.guidance.open" -> {
                            check(BuildConfig.DEBUG && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            val text = replayHandoff.consume(payload.getString("ticket")) ?: error("Expired replay preparation")
                            val file = java.io.File(cacheDir, "selected_replay.json")
                            file.writeText(text, Charsets.UTF_8)
                            startActivity(Intent().setClassName(packageName, "com.driveup.app.diagnostics.ReplayGuidanceActivity")
                                .putExtra("selected_replay", true))
                            JSONObject().put("opened", true)
                        }
                        "map.status" -> {
                            check(BuildConfig.DEBUG)
                            JSONObject().put("ready",renderedCount>=0).put("routeCount",renderedCount)
                                .put("visible",mapBounds != null)
                                .put("sdk",embeddedMapDiagnostics.snapshot()).put("dialog_open",mapOpen).put("dialog_sdk",dialogMapDiagnostics.snapshot())
                                .put("revision",renderedState.revision).put("owner",renderedState.owner)
                                .put("selectedRouteId",renderedState.selectedRouteId ?: JSONObject.NULL).put("source",renderedState.source)
                        }
                        "open.connection" -> { connectionOpen = true; JSONObject() }
                        "map.layout" -> {
                            val owner = payload.getString("owner")
                            require(owner.length <= 80)
                            if (!payload.optBoolean("visible")) {
                                if (mapOwner == owner) {
                                    guidanceWork.presentationLost(owner)
                                    if(!guidanceWork.isFinishing(owner) && guidanceHost?.ownsMapOwner(owner)==true) guidanceHost?.pauseForUi()
                                    followGate.clear(); followState=null
                                    mapBounds = null
                                    mapForNavigation = false
                                    mapNight = false
                                    mapComparison = false
                                    mapForAcademies = false
                                    academyMap = null
                                    academyPaddingBottom = 0
                                    mapOverlays = emptyList()
                                    routeGate.hide(owner); routeState = routeGate.state
                                    renderedCount = -1
                                }
                            } else {
                                val x = payload.getDouble("x").toFloat()
                                val y = payload.getDouble("y").toFloat()
                                val w = payload.getDouble("width").toFloat()
                                val h = payload.getDouble("height").toFloat()
                                val density = resources.displayMetrics.density
                                require(listOf(x,y,w,h).all { it.isFinite() })
                                require(x >= 0 && y >= 0 && w >= 1 && h >= 60)
                                require(x+w <= web.width/density+2 && y+h <= web.height/density+2)
                                val overlays = NativeMapTouchGuard.overlays(payload, web.width/density, web.height/density)
                                if(mapOwner!=owner) {
                                    followGate.clear();followState=null;guidanceWork.cancel(mapOwner)
                                    academyMap = null
                                    if(guidanceHost?.ownsMapOwner(mapOwner)==true) guidanceHost?.pause()
                                }
                                mapOwner = owner
                                routeGate.activate(owner); routeState = routeGate.state
                                mapBackdrop = payload.optBoolean("backdrop")
                                mapComparison = payload.optBoolean("comparison")
                                comparisonPaddingBottom = if (mapComparison && payload.has("comparisonPaddingBottom")) {
                                    val covered = payload.getDouble("comparisonPaddingBottom")
                                    require(covered.isFinite() && covered >= 0 && covered <= h)
                                    (covered * density).toInt()
                                } else null
                                mapForAcademies = payload.optBoolean("academy")
                                academyPaddingBottom = if (mapForAcademies) {
                                    val padding = payload.optDouble("academyPaddingBottom", 0.0)
                                    require(padding.isFinite() && padding >= 0 && padding < h)
                                    (padding * density).toInt()
                                } else 0
                                mapForNavigation = payload.optBoolean("navigation")
                                mapNight = mapForNavigation && payload.optBoolean("night")
                                mapBounds = listOf(x,y,w,h)
                                mapOverlays = overlays
                            }
                            JSONObject()
                        }
                        "map.academies" -> {
                            require(mapForAcademies && mapBounds != null && payload.optString("owner") == mapOwner)
                            academyMap = NativeAcademyMap.parse(payload)
                            JSONObject().put("accepted", true)
                        }
                        "map.follow" -> {
                            val memberReplay = routeGate.state.source == "REPLAY" && socialLogin?.flow?.accessToken != null
                            check(BuildConfig.DEBUG && (BuildConfig.SAVED_ROUTE_PREVIEW || guidancePreview?.routeId != null || memberReplay) &&
                                mapBounds != null && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                            val next = NativeMapFollow.parse(payload)
                            check(followGate.accept(next, routeGate.state,guidancePreview?.routeId==next.routeId))
                            followState = followGate.state
                            JSONObject().put("accepted",true)
                        }
                        "map.routes" -> {
                            require(payload.optString("owner") == mapOwner && mapBounds != null)
                            val next = NativeRouteState.parse(payload)
                            val accepted = routeGate.accept(next)
                            if (accepted) {
                                followGate.clear(); followState=null
                                routeState = routeGate.state
                                if(guidanceHost?.ownsMapOwner(next.owner)==true && guidanceHost?.matchesMap(next.owner,next)!=true) {
                                    guidanceHost?.presentationReady(false)
                                    if(guidanceHost?.backgroundOwns(next.owner)==true) {
                                        routeState=routeState.copy(routes=emptyList(),selectedRouteId=null);renderedCount=-1
                                    } else if(renderedCount==1 && guidanceHost?.matchesMap(next.owner,renderedState)==true) {
                                        guidanceWork.presentationLost(next.owner)
                                        if(!guidanceWork.isFinishing(next.owner)) guidanceHost?.pause()
                                    }
                                }
                            }
                            JSONObject().put("accepted", accepted).put("revision", routeGate.state.revision)
                        }
                        "open.map" -> { mapOpen = true; JSONObject() }
                        "open.preferences", "open.growth" -> {
                            check(socialLogin?.flow?.accessToken==null)
                            val tab = if (request.optString("action") == "open.preferences") 1 else 2
                            startActivity(Intent(this@DesignPreviewActivity, MainActivity::class.java).putExtra("initial_tab",tab))
                            JSONObject()
                        }
                        "open.download" -> {
                            startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(PreviewConnection.url()+"/download")))
                            JSONObject()
                        }
                        else -> error("Unsupported action")
                    }
                    response.put("ok",true).put("data",result)
                } catch (e: CancellationException) { throw e }
                catch (e: Exception) {
                    if (e is MemberHttpException && (action == "growth.read" || action == "navigation.prepare" || onboardingAction || avatarAction || e.status == 401)) {
                        response.put("status", e.status)
                    }
                    if(e is MemberHttpException && e.status==401) {
                        // A delayed 401 from an older login must not sign out a newer account.
                        if (requestGeneration == pageGeneration && requestLoginRevision == socialLoginRevision) {
                            clearSocialLogin(LoginClearReason.HTTP401, loginClearAction(action))
                            preview?.evaluateJavascript("window.dispatchEvent(new Event('driveup-auth-expired'))",null)
                        }
                    }
                    val message = when {
                        action.startsWith("location.") ->
                            "현재 위치를 확인하지 못했어요. 정확한 위치 권한과 GPS 설정을 확인하고 다시 시도해 주세요."
                        action == "navigation.start" && request.optJSONObject("payload")?.optBoolean("background") == true ->
                            "화면 꺼짐 안내를 시작하지 못했어요. 안내 알림·정확한 위치 권한과 GPS 사용을 확인한 뒤 다시 시작해 주세요."
                        action == "navigation.prepare" && e is MemberHttpException && e.status in setOf(404,409) ->
                            "선택한 경로의 안내를 시작할 수 없어요. 경로를 다시 확인해 주세요."
                        action == "navigation.prepare" && e !is MemberHttpException ->
                            "선택한 경로의 안내 정보를 확인하지 못했어요. 경로를 다시 찾아 주세요."
                        e.message?.startsWith("REPLAY ") == true -> e.message
                        else -> "서버 요청에 실패했어요. 연결 상태를 확인한 뒤 다시 시도해 주세요."
                    }
                    response.put("ok", false).put("error", message)
                }
                finally { inFlight-- }
                if (!isDestroyed && requestGeneration == pageGeneration) {
                    if (navigationAction && accountRevision != navigationAccountRevision) {
                        response.remove("data")
                        response.put("ok", false).put("error", "계정이 바뀌어 이전 안내 요청을 취소했어요.")
                    }
                    reply.postMessage(response.toString())
                }
            }
        }
    }
    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        onBackPressedDispatcher.addCallback(this, webBack)
        PreviewConnection.initialize(applicationContext)
        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = true
        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = true
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this)).build()
        setContent {
            val navigationNight = mapForNavigation && mapNight
            SideEffect {
                val insets = WindowCompat.getInsetsController(window, window.decorView)
                insets.isAppearanceLightStatusBars = !navigationNight
                insets.isAppearanceLightNavigationBars = !navigationNight
            }
            MaterialTheme {
                if(connectionOpen) ConnectionDialog(onClose={connectionOpen=false},onSaved={connectionOpen=false;notifyResume()})
                if(mapOpen) AlertDialog(onDismissRequest={mapOpen=false},title={Text("카카오 지도")},text={Column { KakaoMapPanel(routeState = routeState,diagnostics=dialogMapDiagnostics); Text("선택 경로선 표시입니다. GPS·음성 길안내는 연결 전입니다.") }},confirmButton={TextButton(onClick={mapOpen=false}){Text("닫기")}})
                Surface(Modifier.fillMaxSize(), color = if (navigationNight) androidx.compose.ui.graphics.Color(0xFF202B3D) else androidx.compose.ui.graphics.Color.White) {
                    Column(Modifier.fillMaxSize().systemBarsPadding().imePadding()) {
                        if (BuildConfig.DEBUG && BuildConfig.SAVED_ROUTE_PREVIEW) {
                            Row(
                                Modifier.fillMaxWidth().height(40.dp).padding(horizontal = 12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text("DriveUp", modifier = Modifier.padding(top = 10.dp), style = MaterialTheme.typography.labelMedium)
                                TextButton(onClick = {
                                    preview?.loadUrl("https://appassets.androidplatform.net/assets/ui-preview/qa/handoff-routes.html?native=1")
                                }) { Text("저장 경로 시연") }
                                TextButton(onClick = {
                                    startActivity(Intent(this@DesignPreviewActivity, MainActivity::class.java))
                                }) { Text("기존 기능") }
                            }
                        }
                        Box(Modifier.fillMaxWidth().weight(1f)) {
                        if (mapBounds != null && mapBackdrop) {
                            val compareBounds = mapBounds?.takeIf { mapComparison || mapForAcademies }
                            val mapModifier = if (compareBounds != null)
                                Modifier.offset(compareBounds[0].dp, compareBounds[1].dp).size(compareBounds[2].dp, compareBounds[3].dp)
                            else Modifier.fillMaxSize()
                            KakaoMapPanel(mapModifier, embedded = true, onTouchView = { mapTouchView = it }, routeState = routeState, onRendered = ::rendered, position = guidancePosition, followState = followState,diagnostics=embeddedMapDiagnostics,onRouteSelected=::onComparisonRouteSelected, navigation=mapForNavigation, night=mapNight, onNavigationHeading=::publishNavigationHeading, navigationOverlays=mapOverlays, comparisonPaddingBottom=comparisonPaddingBottom, academy = academyMap, academyPaddingBottom = academyPaddingBottom, onAcademySelected = ::onAcademySelected, onAcademyStatus = ::onAcademyStatus, onAcademyCallouts = ::onAcademyCallouts)
                        }
                        AndroidView(modifier = Modifier.fillMaxSize(), factory = { context ->
                            object : WebView(context) {
                                private var mapGesture = false
                                override fun dispatchTouchEvent(event: android.view.MotionEvent): Boolean {
                                    if (event.actionMasked == android.view.MotionEvent.ACTION_DOWN) {
                                        val bounds = mapBounds
                                        val d = resources.displayMetrics.density
                                        mapGesture = mapBackdrop && bounds != null && mapTouchView != null &&
                                            NativeMapTouchGuard.mapReceives(event.x/d, event.y/d, bounds, mapOverlays)
                                    }
                                    if (mapGesture) {
                                        val bounds = mapBounds
                                        if ((mapComparison || mapForAcademies) && bounds != null) {
                                            val density = resources.displayMetrics.density
                                            val local = android.view.MotionEvent.obtain(event)
                                            try {
                                                local.offsetLocation(-bounds[0]*density, -bounds[1]*density)
                                                mapTouchView?.dispatchTouchEvent(local)
                                            } finally { local.recycle() }
                                        } else mapTouchView?.dispatchTouchEvent(event)
                                        if(event.actionMasked == android.view.MotionEvent.ACTION_UP || event.actionMasked == android.view.MotionEvent.ACTION_CANCEL) mapGesture = false
                                        return true
                                    }
                                    return super.dispatchTouchEvent(event)
                                }
                            }.apply {
                                setBackgroundColor(android.graphics.Color.TRANSPARENT)
                                preview = this
                                WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
                                layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                                addOnLayoutChangeListener { view, _, _, _, _, _, _, _, _ ->
                                    if (view.height > 0) {
                                        val cssHeight = view.height / resources.displayMetrics.density
                                        evaluateJavascript("document.documentElement.style.setProperty('--app-viewport-height','${cssHeight}px')", null)
                                    }
                                }
                                settings.javaScriptEnabled = true
                                settings.domStorageEnabled = true
                                settings.allowFileAccess = false
                                settings.allowContentAccess = false
                                settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
                                webViewClient = object : WebViewClient() {
                                    override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                                        super.onPageStarted(view, url, favicon)
                                        // A full document navigation does not run React effect cleanup.
                                        invalidateWebBack()
                                        pageGeneration++
                                        clearSocialLogin(LoginClearReason.PAGE_STARTED)
                                        navigationAccountRevision = 0
                                        navigationAccountActive = false
                                        resetNavigationContext()
                                    }
                                    override fun onPageFinished(view: WebView, url: String) {
                                        val cssHeight = view.height / resources.displayMetrics.density
                                        if(cssHeight > 0) view.evaluateJavascript("document.documentElement.style.setProperty('--app-viewport-height','${cssHeight}px')", null)
                                    }
                                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = loader.shouldInterceptRequest(request.url)
                                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                                        request.url.scheme != "https" || request.url.host != "appassets.androidplatform.net"
                                }
                                installBridge(this)
                                val entry = if (BuildConfig.DEBUG && BuildConfig.SAVED_ROUTE_PREVIEW && intent.getBooleanExtra("saved_route_preview", false)) "qa/handoff-routes.html" else "index.html"
                                loadUrl("https://appassets.androidplatform.net/assets/ui-preview/$entry?native=1")
                            }
                        })
                        mapBounds?.takeIf { !mapBackdrop }?.let { bounds ->
                            Surface(Modifier.offset(bounds[0].dp,bounds[1].dp).size(bounds[2].dp,bounds[3].dp)) {
                                KakaoMapPanel(Modifier.fillMaxSize(), embedded = true, routeState = routeState, onRendered = ::rendered, position = guidancePosition, followState = followState,diagnostics=embeddedMapDiagnostics)
                            }
                        }
                        }
                    }
                }
            }
        }
    }
    override fun onPause() { guidancePreview?.pause();invalidateWebBack();followGate.clear();followState=null;replayHandoff.invalidate(); guidancePreparation.invalidate();guidanceWork.cancelAll();recoveryWork.cancelAll();loginRecoveryWork.cancelAll();guidanceHost?.uiVisibility(false);guidanceHost?.pauseForUi();preview?.onPause(); super.onPause() }
    override fun onResume() {
        super.onResume()
        guidanceHost?.let {host ->
            host.uiVisibility(true)
            host.presentationReady(mapBounds!=null && renderedCount==1 && host.matchesMap(mapOwner,renderedState))
            invalidateBackgroundPresentation(host)
        }
        preview?.onResume();notifyResume()
    }
    override fun onPostResume() {super.onPostResume();originPermission.resumed()}
    override fun onStop() {originIntent=null;originPermission.invalidate();super.onStop()}
    override fun onDestroy() {
        clearSocialLogin(LoginClearReason.DESTROY)
        guidancePreparation.invalidate();originIntent=null;originPermission.invalidate();guidanceWork.cancelAll();recoveryWork.cancelAll();guidanceHost?.dispose()
        preview?.let { web ->
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) WebViewCompat.removeWebMessageListener(web, "DriveUpNative")
            web.stopLoading(); web.destroy()
        }
        preview = null; mapTouchView = null; routeState = NativeRouteState()
        super.onDestroy()
    }
}
