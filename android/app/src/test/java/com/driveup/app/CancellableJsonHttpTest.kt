package com.driveup.app

import kotlinx.coroutines.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.net.HttpURLConnection
import java.net.URL
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class CancellableJsonHttpTest {
    private class Connection(val blocked: Boolean=false,val status: Int=200): HttpURLConnection(URL("http://127.0.0.1/fixture")) {
        val entered=CountDownLatch(1);val released=CountDownLatch(1);val disconnected=AtomicBoolean(false)
        val written=ByteArrayOutputStream()
        override fun connect() {}
        override fun usingProxy()=false
        override fun disconnect() {disconnected.set(true);released.countDown()}
        override fun getResponseCode(): Int {entered.countDown();if(blocked) check(released.await(5,TimeUnit.SECONDS));return status}
        override fun getOutputStream()=written
        override fun getInputStream()=ByteArrayInputStream("{\"fixture\":true}".toByteArray())
        override fun getErrorStream()=ByteArrayInputStream("{\"detail\":\"fixture failure\"}".toByteArray())
    }
    @Test fun privateNetworkFailureRemainsRetryableWithoutReturningTransportDetail()=runBlocking {
        val error = runCatching {
            cancellableJsonHttp({ throw java.io.IOException("private endpoint detail") },
                "GET", null, emptyMap(), privateResponse=true)
        }.exceptionOrNull()
        assertTrue(error is java.io.IOException)
        // Coroutine stack recovery can wrap the sanitized IOException on the JVM.
        for (cause in generateSequence(error) { it.cause }) {
            assertEquals("인증 서버에 연결하지 못했어요.", cause.message)
        }
    }
    @Test fun responseAndHeadersArePreservedAndConnectionClosed()=runBlocking {
        val c=Connection();val value=cancellableJsonHttp({c},"POST",JSONObject().put("test",true),"fixture-code")
        assertTrue(value.getBoolean("fixture"));assertEquals("POST",c.requestMethod)
        assertEquals("demo1",c.getRequestProperty("X-Demo-User"));assertEquals("fixture-code",c.getRequestProperty("X-DriveUp-Team-Code"))
        assertFalse(c.instanceFollowRedirects);assertEquals(60000,c.readTimeout)
        assertTrue(JSONObject(c.written.toString("UTF-8")).getBoolean("test"))
        assertTrue(c.released.await(1,TimeUnit.SECONDS));assertTrue(c.disconnected.get())
    }
    @Test fun cancelledRequestDisconnectsBlockedConnectionWithoutReturningItsLateBody()=runBlocking {
        val c=Connection(blocked=true);var returned=false
        val job=launch(Dispatchers.Default) {cancellableJsonHttp({c},"GET",null,"");returned=true}
        assertTrue(c.entered.await(2,TimeUnit.SECONDS));withTimeout(1000) {job.cancelAndJoin()}
        assertTrue(c.released.await(2,TimeUnit.SECONDS));assertTrue(c.disconnected.get());assertFalse(returned)
    }
    @Test fun cancellationDuringOpenClosesConnectionPublishedAfterCancellation()=runBlocking {
        val c=Connection();val opening=CountDownLatch(1);val releaseOpen=CountDownLatch(1)
        val job=launch(Dispatchers.Default) {cancellableJsonHttp({opening.countDown();check(releaseOpen.await(5,TimeUnit.SECONDS));c},"GET",null,"")}
        assertTrue(opening.await(2,TimeUnit.SECONDS));withTimeout(1000) {job.cancelAndJoin()};releaseOpen.countDown()
        assertTrue(c.released.await(2,TimeUnit.SECONDS));assertEquals(1L,c.entered.count)
    }
    @Test fun failedResponseStillClosesConnection()=runBlocking {
        val c=Connection(status=409)
        assertEquals("fixture failure",runCatching {cancellableJsonHttp({c},"GET",null,"")}.exceptionOrNull()?.message)
        assertTrue(c.released.await(1,TimeUnit.SECONDS));assertTrue(c.disconnected.get())
    }
}
