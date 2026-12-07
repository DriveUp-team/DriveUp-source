package com.driveup.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.Base64

class NativeSocialOAuthTest {
    private val origin = URI("https://project-test.supabase.co")
    private val redirect = URI("https://app.example.test/auth/android/callback")
    private val callback = URI("$redirect?code=synthetic-code")
    private var clock = 10L
    private var exchanges = 0
    private val validToken = "synthetic.account.token"
    private val accountBase = URI("https://api.example.test/mobile-account")
    private val publishableKey = "sb_publishable_test_only"

    private class Response(uri: URI, private val status: Int, private val body: String) :
        HttpURLConnection(uri.toURL()) {
        val written = ByteArrayOutputStream()
        override fun connect() {}
        override fun disconnect() {}
        override fun usingProxy() = false
        override fun getResponseCode() = status
        override fun getOutputStream() = written
        override fun getInputStream() = ByteArrayInputStream(body.toByteArray())
    }

    private fun httpClient(
        requests: MutableList<Response>,
        tokenResponse: Pair<Int,String> = 200 to """{"access_token":"$validToken","refresh_token":"ignored"}""",
        health: String = """{"authentication":"SUPABASE_USER"}""",
        preferences: Pair<Int,String> = 200 to """{"left_turn":2,"uturn":3,"congestion":2,"max_extra_minutes":10}""",
    ) = NativeSocialOAuth.forHttps(origin,publishableKey,accountBase,redirect,{ clock }) { uri ->
        val (status,body) = when (uri.path) {
            "/auth/v1/token" -> tokenResponse
            "/mobile-account/health" -> 200 to health
            "/mobile-account/api/v1/preferences" -> preferences
            else -> error("Unexpected endpoint")
        }
        Response(uri,status,body).also(requests::add)
    }

    private fun client(
        exchange: suspend (String, String) -> String = { _, _ -> validToken },
        verify: suspend (String) -> Boolean = { it == validToken },
    ) = NativeSocialOAuth(origin, redirect, { clock }, { code, verifier ->
        exchanges++
        exchange(code, verifier)
    }, verify)

    @Test fun verifiedSessionSurvivesRestartAndLogoutErasesRotatedCredential() = runBlocking {
        var stored: PersistedMemberSession? = null
        val store = object : MemberSessionStore {
            override fun read(namespace: String) = stored
            override fun write(namespace: String, session: PersistedMemberSession) { stored = session }
            override fun clear() { stored = null }
        }
        val requests = mutableListOf<Response>()
        fun fresh() = NativeSocialOAuth.forHttps(origin, publishableKey, accountBase, redirect, { clock }, vault = store) { uri ->
            val body = when (uri.path) {
                "/auth/v1/token" -> JSONObject().put("access_token", validToken)
                    .put("refresh_token", if (uri.query.endsWith("pkce")) "first-credential" else "rotated-credential")
                    .put("user", JSONObject().put("id", "11111111-1111-4111-8111-111111111111")).toString()
                "/mobile-account/health" -> """{"authentication":"SUPABASE_USER"}"""
                else -> """{"left_turn":2,"uturn":2,"congestion":2,"max_extra_minutes":10}"""
            }
            Response(uri, 200, body).also(requests::add)
        }
        val before = fresh()
        before.begin(NativeSocialOAuth.Provider.GOOGLE)
        assertTrue(before.complete(callback))
        assertEquals("first-credential", stored?.refreshToken)
        val scope = before.historyScope
        before.signOut(forget = false)
        assertNull(before.accessToken)

        val after = fresh()
        after.restoreSavedSession()
        assertEquals(validToken, after.accessToken)
        assertNotNull(scope)
        assertEquals(scope, after.historyScope)
        assertEquals("rotated-credential", stored?.refreshToken)
        val refresh = requests.single { it.url.query == "grant_type=refresh_token" }
        assertEquals("first-credential", JSONObject(refresh.written.toString("UTF-8")).getString("refresh_token"))

        after.signOut()
        assertNull(stored)
        val signedOut = fresh()
        signedOut.restoreSavedSession()
        assertNull(signedOut.accessToken)
    }

    @Test fun bothProvidersUseS256AndEachCallbackIsOneUse() = runBlocking {
        var verifier = ""
        val client = client(exchange = { code, proof ->
            assertEquals("synthetic-code", code)
            verifier = proof
            validToken
        })
        val challenges = mutableSetOf<String>()
        for (provider in NativeSocialOAuth.Provider.entries) {
            val url = client.begin(provider)
            assertNull(client.accessToken)
            assertEquals(origin.host, url.host)
            assertEquals("/auth/v1/authorize", url.path)
            val fields = url.rawQuery.split('&').associate {
                val (key, value) = it.split('=', limit = 2)
                key to URLDecoder.decode(value, "UTF-8")
            }
            assertEquals(provider.wireName, fields["provider"])
            assertEquals(redirect.toString(), fields["redirect_to"])
            assertEquals("s256", fields["code_challenge_method"])
            assertTrue(client.complete(callback))
            assertEquals(validToken, client.accessToken)
            assertTrue(verifier.matches(Regex("[A-Za-z0-9_-]{43}")))
            val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
            assertEquals(Base64.getUrlEncoder().withoutPadding().encodeToString(digest), fields["code_challenge"])
            assertTrue(challenges.add(checkNotNull(fields["code_challenge"])))
            assertFalse(client.complete(callback))
        }
        assertEquals(2, exchanges)
    }

    @Test fun unrelatedUrisCannotConsumeThePendingLogin() = runBlocking {
        val client = client()
        client.begin(NativeSocialOAuth.Provider.GOOGLE)
        for (uri in listOf(
            "http://app.example.test/auth/android/callback?code=x",
            "https://app.example.test.attacker.test/auth/android/callback?code=x",
            "https://caller@app.example.test/auth/android/callback?code=x",
            "https://app.example.test:443/auth/android/callback?code=x",
            "https://app.example.test/auth/android/callback/extra?code=x",
        )) assertFalse(client.complete(URI(uri)))
        assertEquals(0, exchanges)
        assertTrue(client.complete(callback))
    }

    @Test fun matchingMalformedCallbackConsumesTheFlowWithoutExchange() = runBlocking {
        val client = client()
        for (suffix in listOf(
            "", "?error=access_denied", "?code=a&code=b", "?code=a&%63ode=b",
            "?code=a#fragment", "?code=a&access_token=b", "?code=%0A", "?code=",
        )) {
            client.begin(NativeSocialOAuth.Provider.GOOGLE)
            assertFalse(client.complete(URI("$redirect$suffix")))
            assertFalse(client.complete(callback))
        }
        assertEquals(0, exchanges)
        assertNull(client.accessToken)
    }

    @Test fun expiredAndSignedOutFlowsDoNotExchange() = runBlocking {
        val client = client()
        assertFalse(client.complete(callback))
        client.begin(NativeSocialOAuth.Provider.KAKAO)
        clock += 600_000
        assertFalse(client.complete(callback))
        client.begin(NativeSocialOAuth.Provider.KAKAO)
        client.signOut()
        assertFalse(client.complete(callback))
        assertEquals(0, exchanges)
    }

    @Test fun tokenNeedsValidShapeAndBackendConfirmation() = runBlocking {
        var verifications = 0
        var token = "malformed"
        val client = client(exchange = { _, _ -> token }, verify = { verifications++; false })
        client.begin(NativeSocialOAuth.Provider.KAKAO)
        assertFalse(client.complete(callback))
        assertEquals(0, verifications)
        token = validToken
        client.begin(NativeSocialOAuth.Provider.KAKAO)
        assertFalse(client.complete(callback))
        assertEquals(1, verifications)
        assertNull(client.accessToken)
    }

    @Test fun newerAttemptWinsEvenWhenPriorExchangeReturnsLater() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<String>()
        val client = client(exchange = { code, _ ->
            if (code == "synthetic-code") {
                started.complete(Unit)
                release.await()
            } else validToken
        })
        client.begin(NativeSocialOAuth.Provider.GOOGLE)
        val old = async { client.complete(callback) }
        started.await()
        client.begin(NativeSocialOAuth.Provider.KAKAO)
        assertTrue(client.complete(URI("$redirect?code=new-code")))
        release.complete("stale.account.token")
        assertFalse(old.await())
        assertEquals(validToken, client.accessToken)
    }

    @Test fun signOutDuringVerificationPreventsLateSessionActivation() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Boolean>()
        val client = client(verify = { started.complete(Unit); release.await() })
        client.begin(NativeSocialOAuth.Provider.KAKAO)
        val pending = async { client.complete(callback) }
        started.await()
        client.signOut()
        release.complete(true)
        assertFalse(pending.await())
        assertNull(client.accessToken)
    }

    @Test fun httpsExchangeAndAccountCheckUseSeparateCredentialsAndDestinations() = runBlocking {
        val requests = mutableListOf<Response>()
        val client = httpClient(requests)
        val authorize = client.begin(NativeSocialOAuth.Provider.GOOGLE)
        assertTrue(client.complete(callback))
        assertEquals(validToken,client.accessToken)
        val (token,health,account) = requests
        assertEquals("$origin/auth/v1/token?grant_type=pkce",token.url.toString())
        assertEquals("POST",token.requestMethod)
        assertEquals(publishableKey,token.getRequestProperty("apikey"))
        assertNull(token.getRequestProperty("Authorization"))
        val body = JSONObject(token.written.toString("UTF-8"))
        assertEquals(setOf("auth_code","code_verifier"),body.keys().asSequence().toSet())
        assertEquals("synthetic-code",body.getString("auth_code"))
        val hash = MessageDigest.getInstance("SHA-256").digest(body.getString("code_verifier").toByteArray())
        assertTrue(authorize.rawQuery.contains("code_challenge=" + Base64.getUrlEncoder().withoutPadding().encodeToString(hash) + "&"))
        assertEquals("$accountBase/health",health.url.toString())
        assertNull(health.getRequestProperty("Authorization"))
        assertEquals("$accountBase/api/v1/preferences",account.url.toString())
        assertEquals("Bearer $validToken",account.getRequestProperty("Authorization"))
        assertNull(account.getRequestProperty("apikey"))
        for (request in requests) {
            assertFalse(request.instanceFollowRedirects)
            assertFalse(request.useCaches)
            assertEquals("no-store",request.getRequestProperty("Cache-Control"))
            assertNull(request.getRequestProperty("X-Demo-User"))
            assertNull(request.getRequestProperty("X-DriveUp-Team-Code"))
        }
    }

    @Test fun exchangeRedirectDoesNotAttemptAccountVerification() = runBlocking {
        val requests = mutableListOf<Response>()
        val client = httpClient(requests,tokenResponse = 302 to """{"access_token":"$validToken"}""")
        client.begin(NativeSocialOAuth.Provider.KAKAO)
        assertFalse(client.complete(callback))
        assertNull(client.accessToken)
        assertEquals(1,requests.size)
        assertFalse(requests.single().instanceFollowRedirects)
    }

    @Test fun teamOrDemoServerNeverReceivesBearer() = runBlocking {
        for (mode in listOf("TEAM_PREVIEW_CODE","DEMO_ONLY")) {
            val requests = mutableListOf<Response>()
            val client = httpClient(requests,health = """{"authentication":"$mode"}""")
            client.begin(NativeSocialOAuth.Provider.KAKAO)
            assertFalse(client.complete(callback))
            assertNull(client.accessToken)
            assertEquals(2,requests.size)
            assertTrue(requests.all { it.getRequestProperty("Authorization") == null })
        }
    }

    @Test fun unauthorizedOrMalformedAccountResponseCannotActivateLogin() = runBlocking {
        for (response in listOf(401 to """{"detail":"invalid"}""", 200 to """{"left_turn":"2"}""")) {
            val requests = mutableListOf<Response>()
            val client = httpClient(requests,preferences = response)
            client.begin(NativeSocialOAuth.Provider.GOOGLE)
            assertFalse(client.complete(callback))
            assertNull(client.accessToken)
            assertEquals(3,requests.size)
        }
    }

    @Test fun localRelayUsesFixedRedirectAndNativeOnlyPkceExchange() = runBlocking {
        val requests=mutableListOf<Response>()
        val localRedirect=URI("driveup-local://auth/callback")
        val client=NativeSocialOAuth.forHttps(origin,publishableKey,URI("http://127.0.0.1:8031"),localRedirect,{clock},localRelay=true) {uri ->
            val body=when(uri.path) {
                "/auth/v1/token" -> """{"access_token":"$validToken"}"""
                "/health" -> """{"authentication":"SUPABASE_USER"}"""
                "/api/v1/preferences" -> """{"left_turn":2,"uturn":3,"congestion":2,"max_extra_minutes":10}"""
                else -> error("Unexpected local endpoint")
            }
            Response(uri,200,body).also(requests::add)
        }
        val authorize=client.begin(NativeSocialOAuth.Provider.KAKAO)
        val fields=authorize.rawQuery.split('&').associate { val pair=it.split('=',limit=2);pair[0] to URLDecoder.decode(pair[1],"UTF-8") }
        assertEquals("http://127.0.0.1:5173/auth/callback",fields["redirect_to"])
        assertEquals("s256",fields["code_challenge_method"])
        assertFalse(client.complete(URI("driveup-local://evil/callback?code=synthetic-code")))
        assertTrue(client.complete(URI("$localRedirect?code=synthetic-code")))
        assertEquals(3,requests.size)
        assertEquals("https",requests[0].url.protocol)
        val proof=JSONObject(requests[0].written.toString("UTF-8")).getString("code_verifier")
        val digest=MessageDigest.getInstance("SHA-256").digest(proof.toByteArray())
        assertEquals(Base64.getUrlEncoder().withoutPadding().encodeToString(digest),fields["code_challenge"])
        assertEquals("http://127.0.0.1:8031/health",requests[1].url.toString())
        assertNull(requests[1].getRequestProperty("Authorization"))
        assertEquals("Bearer $validToken",requests[2].getRequestProperty("Authorization"))
        assertFalse(client.complete(URI("$localRedirect?code=synthetic-code")))
    }

    @Test fun localRelayDoesNotAllowArbitraryHttpAccountsOrCallbackTargets() {
        for(base in listOf("http://localhost:8031","http://127.0.0.1:8032","http://192.168.1.2:8031",
            "http://127.0.0.1:8031/evil","http://user@127.0.0.1:8031")) {
            assertTrue(runCatching {NativeSocialOAuth.forHttps(origin,publishableKey,URI(base),URI("driveup-local://auth/callback"),{clock},localRelay=true)}.isFailure)
        }
        for(target in listOf("driveup-local://evil/callback","driveup-local://auth/other","http://127.0.0.1:5173/auth/callback")) {
            assertTrue(runCatching {NativeSocialOAuth.forHttps(origin,publishableKey,URI("http://127.0.0.1:8031"),URI(target),{clock},localRelay=true)}.isFailure)
        }
        assertTrue(runCatching {NativeSocialOAuth.forHttps(origin,publishableKey,URI("http://127.0.0.1:8031"),URI("driveup-local://auth/callback"),{clock})}.isFailure)
    }
}
