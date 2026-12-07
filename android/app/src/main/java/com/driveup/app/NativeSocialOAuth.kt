package com.driveup.app

import androidx.annotation.MainThread
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/** PKCE uses the system browser; session credentials stay in the native process. */
internal class NativeSocialOAuth(
    supabaseOrigin: URI,
    private val redirect: URI,
    private val elapsedMillis: () -> Long,
    private val exchange: suspend (code: String, verifier: String) -> String,
    private val verifyAccount: suspend (accessToken: String) -> Boolean,
    private val localRelay: Boolean = false,
    private val persistVerified: (String) -> String? = { null },
    private val restoreVerified: suspend (() -> Boolean) -> Pair<String, String>? = { null },
    private val forgetSaved: () -> Unit = {},
) {
    enum class Provider(val wireName: String) { GOOGLE("google"), KAKAO("kakao") }

    private class Pending(val verifier: String, val started: Long)
    private val authorize: URI
    private var pending: Pending? = null
    private var generation = 0L
    private var verification: Job? = null
    var accessToken: String? = null
        private set
    var historyScope: String? = null
        private set

    init {
        require(httpsEndpoint(supabaseOrigin) &&
            supabaseOrigin.host.endsWith(".supabase.co") &&
            supabaseOrigin.rawPath in listOf("", "/"))
        require((httpsEndpoint(redirect) && redirect.rawPath.startsWith("/") && redirect.rawPath != "/") ||
            (localRelay && redirect.toASCIIString()=="driveup-local://auth/callback"))
        authorize = supabaseOrigin.resolve("/auth/v1/authorize")
    }

    @MainThread
    fun begin(provider: Provider): URI {
        signOut()
        val bytes = ByteArray(32).also(random::nextBytes)
        val verifier = base64.encodeToString(bytes)
        val challenge = base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))
        pending = Pending(verifier, elapsedMillis())
        val encodedRedirect = URLEncoder.encode(if(localRelay) "http://127.0.0.1:5173/auth/callback" else redirect.toASCIIString(), "UTF-8")
        return URI("$authorize?provider=${provider.wireName}&redirect_to=$encodedRedirect&code_challenge=$challenge&code_challenge_method=s256")
    }

    @MainThread
    fun signOut(forget: Boolean = true) {
        ++generation
        pending = null
        accessToken = null
        historyScope = null
        verification?.cancel()
        verification = null
        if (forget) forgetSaved()
    }

    @MainThread
    suspend fun restoreSavedSession() {
        if (accessToken != null || pending != null) return
        val attempt = generation
        val job = currentCoroutineContext()[Job]
        fun current() = attempt == generation && job?.isActive != false && pending == null
        restoreLock.withLock {
            if (accessToken != null || !current()) return@withLock
            val recovered = withTimeoutOrNull(15_000) {
                val refreshJob = currentCoroutineContext()[Job]
                restoreVerified { current() && refreshJob?.isActive != false }
            } ?: return@withLock
            if (!current() || !validToken(recovered.first)) return@withLock
            accessToken = recovered.first
            historyScope = recovered.second
        }
    }

    /** The host supplies an ACTION_VIEW launcher for the system browser. */
    @MainThread
    suspend fun loginInBrowser(provider: Provider, openBrowser: (URI) -> Unit): Boolean {
        if (redirect != NativeOAuthCallbackActivity.redirect) return false
        val authorizeUrl = begin(provider)
        val attempt = generation
        try {
            val callback = withTimeoutOrNull(MAX_AGE_MS) {
                verification = currentCoroutineContext()[Job]
                NativeOAuthCallbackActivity.awaitReturn { openBrowser(authorizeUrl) }
            } ?: return false
            if (attempt != generation) return false
            return complete(callback)
        } catch (error: CancellationException) {
            currentCoroutineContext().ensureActive()
            if (attempt == generation) throw error
            return false
        } finally {
            if (attempt == generation) {
                pending = null
                verification = null
            }
        }
    }

    /** A return to the configured App Link consumes the verifier before any network operation. */
    @MainThread
    suspend fun complete(callback: URI): Boolean {
        if (callback.scheme != redirect.scheme || callback.rawAuthority != redirect.rawAuthority ||
            callback.rawPath != redirect.rawPath) return false
        val flow = pending ?: return false
        pending = null
        val age = elapsedMillis() - flow.started
        if (age !in 0 until MAX_AGE_MS) return false
        val code = callbackCode(callback) ?: return false
        val attempt = generation
        val verifiedToken = try {
            withTimeoutOrNull(15_000) {
                verification = currentCoroutineContext()[Job]
                val token = exchange(code, flow.verifier)
                token.takeIf { attempt == generation && validToken(it) && verifyAccount(it) }
            }
        } catch (error: CancellationException) {
            currentCoroutineContext().ensureActive()
            if (attempt == generation) throw error
            null
        } catch (_: Exception) {
            null
        } finally {
            if (attempt == generation) verification = null
        } ?: return false
        currentCoroutineContext().ensureActive()
        if (attempt != generation) return false
        historyScope = persistVerified(verifiedToken)
        accessToken = verifiedToken
        return true
    }

    private fun callbackCode(callback: URI): String? {
        val query = callback.rawQuery ?: return null
        if (callback.rawFragment != null || query.length > 8192) return null
        return try {
            val fields = mutableMapOf<String, String>()
            for (field in query.split('&')) {
                val pair = field.split('=', limit = 2)
                if (pair.size != 2) return null
                val key = URLDecoder.decode(pair[0], "UTF-8")
                if (fields.put(key, URLDecoder.decode(pair[1], "UTF-8")) != null) return null
            }
            if (fields.keys != setOf("code")) return null
            fields["code"]?.takeIf { it.matches(Regex("[A-Za-z0-9_-]{1,4096}")) }
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    companion object {
        /** Bind to fixed HTTPS endpoints supplied by the app, never by a callback or WebView. */
        fun forHttps(
            supabaseOrigin: URI,
            publishableKey: String,
            accountBase: URI,
            redirect: URI,
            elapsedMillis: () -> Long,
            localRelay: Boolean = false,
            vault: MemberSessionStore? = null,
            open: (URI) -> HttpURLConnection = { it.toURL().openConnection() as HttpURLConnection },
        ): NativeSocialOAuth {
            require(publishableKey.matches(Regex("sb_publishable_[A-Za-z0-9_-]+")))
            require((httpsEndpoint(accountBase) || (localRelay && accountBase.toASCIIString()=="http://127.0.0.1:8031")) &&
                accountBase.rawPath in listOf("", "/", "/account", "/account/", "/mobile-account", "/mobile-account/"))
            val base = accountBase.toASCIIString().trimEnd('/')
            val health = URI("$base/health")
            val preferences = URI("$base/api/v1/preferences")
            val tokenEndpoint = supabaseOrigin.resolve("/auth/v1/token?grant_type=pkce")
            val refreshEndpoint = supabaseOrigin.resolve("/auth/v1/token?grant_type=refresh_token")
            val namespace = supabaseOrigin.host + "/" + base
            var verifiedCandidate: Pair<String, PersistedMemberSession>? = null
            suspend fun verifyAccount(token: String): Boolean {
                val mode = cancellableJsonHttp({ open(health) },"GET",null,emptyMap())
                return if (mode.opt("authentication") != "SUPABASE_USER") false else {
                    val value = cancellableJsonHttp({ open(preferences) },"GET",null,mapOf("Authorization" to "Bearer $token"))
                    validPreferences(value)
                }
            }
            fun extract(response: JSONObject): Pair<String, PersistedMemberSession>? {
                val access = response.opt("access_token") as? String ?: return null
                val refresh = response.opt("refresh_token") as? String ?: return null
                val subject = response.optJSONObject("user")?.optString("id").orEmpty()
                if (!validToken(access) || refresh.length !in 1..4096 || refresh.any { it.isWhitespace() || it.isISOControl() } ||
                    !subject.matches(Regex("[a-fA-F0-9-]{36}"))) return null
                val digest = MessageDigest.getInstance("SHA-256").digest("$namespace/$subject".toByteArray(Charsets.UTF_8))
                return access to PersistedMemberSession(refresh, "member-" + base64.encodeToString(digest))
            }
            return NativeSocialOAuth(supabaseOrigin, redirect, elapsedMillis, localRelay=localRelay, exchange = { code, verifier ->
                val body = JSONObject().put("auth_code",code).put("code_verifier",verifier)
                val response = cancellableJsonHttp({ open(tokenEndpoint) },"POST",body,mapOf("apikey" to publishableKey))
                verifiedCandidate = if (vault == null) null else extract(response)
                response.opt("access_token") as? String ?: error("로그인 토큰을 확인하지 못했어요.")
            }, verifyAccount = ::verifyAccount, persistVerified = { token ->
                val record = verifiedCandidate?.takeIf { it.first == token }?.second
                verifiedCandidate = null
                if (record != null) runCatching { vault?.write(namespace, record) }
                record?.scope
            }, restoreVerified = recover@{ current ->
                val previous = vault?.read(namespace) ?: return@recover null
                val response = try {
                    val body = JSONObject().put("refresh_token", previous.refreshToken)
                    cancellableJsonHttp({ open(refreshEndpoint) }, "POST", body, mapOf("apikey" to publishableKey))
                } catch (failure: MemberHttpException) {
                    if (failure.status !in setOf(400, 401, 403)) throw failure
                    if (current() && vault.read(namespace) == previous) vault.clear()
                    return@recover null
                }
                val (token, rotated) = extract(response) ?: return@recover null
                if (!current() || rotated.scope != previous.scope || vault.read(namespace) != previous) return@recover null
                // Save the rotated token before slow account verification so another startup can retry it.
                vault.write(namespace, rotated)
                try {
                    if (verifyAccount(token) && current() && vault.read(namespace) == rotated) token to rotated.scope else null
                } catch (failure: MemberHttpException) {
                    if (failure.status != 401) throw failure
                    if (current() && vault.read(namespace) == rotated) vault.clear()
                    null
                }
            }, forgetSaved = {
                verifiedCandidate = null
                vault?.clear()
            })
        }

        private val restoreLock = Mutex()
        private const val MAX_AGE_MS = 10 * 60 * 1000L
        private val random = SecureRandom()
        private val base64 = Base64.getUrlEncoder().withoutPadding()

        private fun httpsEndpoint(uri: URI) = uri.scheme == "https" && uri.host != null && uri.port == -1 &&
            uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null

        private fun validToken(value: String) = value.length <= 8192 &&
            value.matches(Regex("[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+"))

        private fun validPreferences(value: JSONObject): Boolean {
            fun inRange(key: String, range: IntRange): Boolean = (value.opt(key) as? Int)?.let { it in range } == true
            return listOf("left_turn","uturn","congestion").all { inRange(it,0..4) } &&
                inRange("max_extra_minutes",0..30)
        }
    }
}
