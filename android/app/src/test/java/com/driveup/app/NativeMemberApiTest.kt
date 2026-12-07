package com.driveup.app

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URI
import java.util.concurrent.atomic.AtomicBoolean

class NativeMemberApiTest {
    private val base=URI("https://api.example.test/mobile-account")
    private val token="synthetic.member.token"
    private class Response(uri: URI,private val status: Int=200,private val text: String="{}",val read: ()->Unit={}) : HttpURLConnection(uri.toURL()) {
        override fun connect() {}
        override fun disconnect() {}
        override fun usingProxy()=false
        override fun getResponseCode()=status
        override fun getInputStream()=ByteArrayInputStream(text.toByteArray()).also {read()}
    }
    @Test fun fixedHttpsApiSendsOnlyBearerAndPrivateCacheHeaders()=runBlocking {
        val requests=mutableListOf<Response>()
        val api=NativeMemberApi(base,token,{true}) {Response(it,text="{\"left_turn\":2}").also(requests::add)}
        assertEquals(2,api.request("/api/v1/preferences").getInt("left_turn"))
        val request=requests.single()
        assertEquals("https://api.example.test/mobile-account/api/v1/preferences",request.url.toString())
        assertEquals("Bearer $token",request.getRequestProperty("Authorization"))
        assertNull(request.getRequestProperty("X-Demo-User"));assertNull(request.getRequestProperty("X-DriveUp-Team-Code"))
        assertEquals("no-store",request.getRequestProperty("Cache-Control"));assertFalse(request.instanceFollowRedirects)
    }
    @Test fun callerCannotRedirectTokenToAnotherOriginOrPath()=runBlocking {
        var calls=0
        val api=NativeMemberApi(base,token,{true}) {calls++;Response(it)}
        for(path in listOf("https://other.test/api/v1/preferences","//other.test/api/v1/preferences","/api/v1/../preferences","/api/v1/%2e%2e/preferences","/api/v1/preferences#secret","/auth/v1/user","/api/v1//preferences")) {
            try {api.request(path);fail()} catch(_: IllegalArgumentException) {}
        }
        assertEquals(0,calls)
    }
    @Test fun insecureOrCredentialBearingBaseIsRejected() {
        for(value in listOf("http://api.example.test","https://user:pass@api.example.test","https://api.example.test?x=1","https://api.example.test/other","https://api.example.test:443")) {
            assertThrows(IllegalArgumentException::class.java) {NativeMemberApi(URI(value),token,{true})}
        }
    }
    @Test fun accountChangeBeforeAndDuringRequestDiscardsResults()=runBlocking {
        val current=AtomicBoolean(false);var calls=0
        val api=NativeMemberApi(base,token,{current.get()}) {calls++;Response(it,read={current.set(false)})}
        try {api.request("/api/v1/preferences");fail()} catch(_: IllegalStateException) {}
        assertEquals(0,calls)
        current.set(true)
        try {api.request("/api/v1/preferences");fail()} catch(_: IllegalStateException) {}
        assertEquals(1,calls)
    }
    @Test fun largeSavedSelectionIsSupportedWithoutPrintingPrivateErrors()=runBlocking {
        val api=NativeMemberApi(base,token,{true}) {Response(it,text=JSONObject().put("geometry_fixture","x".repeat(70000)).toString())}
        assertEquals(70000,api.request("/api/v1/replay/guidance?search_id=s&route_id=r&route_version=1").getString("geometry_fixture").length)
        val denied=NativeMemberApi(base,token,{true}) {Response(it,status=401,text="private-error-must-not-leak")}
        try {denied.request("/api/v1/preferences");fail()} catch(error: IllegalStateException) {assertFalse(error.message!!.contains("private-error"))}
    }
}
