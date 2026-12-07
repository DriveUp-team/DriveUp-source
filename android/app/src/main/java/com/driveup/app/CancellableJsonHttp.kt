package com.driveup.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal class MemberHttpException(val status: Int, val navigationReason: String? = null):
    IllegalStateException("회원 서버 요청에 실패했어요.")

private val navigationRejectionReasons = setOf(
    "POSITION_INVALID", "POSITION_STALE", "POSITION_OFF_ROUTE", "ROUTE_STATE",
    "TIMEOUT", "PROVIDER_UNAVAILABLE", "ROUTE_UNAVAILABLE", "RETRY_LATER", "NOT_FOUND", "INVALID_REQUEST",
)

/** Blocking connection runs off Main; cancellation releases the waiter and disconnects its socket. */
internal suspend fun cancellableJsonHttp(open: ()->HttpURLConnection, method: String,body: JSONObject?,teamCode: String, bearer: String? = null): JSONObject {
    val headers = if (bearer != null) {
        check(BuildConfig.OFFLINE_GUIDANCE_PROBE && teamCode.isEmpty())
        mapOf("Authorization" to "Bearer $bearer")
    } else buildMap {
        put("X-Demo-User","demo1")
        put("ngrok-skip-browser-warning","DriveUp")
        if(teamCode.isNotEmpty()) put("X-DriveUp-Team-Code",teamCode)
    }
    return cancellableJsonHttp(open,method,body,headers,privateResponse = false)
}

internal suspend fun cancellableJsonHttp(
    open: () -> HttpURLConnection,
    method: String,
    body: JSONObject?,
    headers: Map<String,String>,
    privateResponse: Boolean = true,
    maxResponseChars: Int = 65_536,
): JSONObject = suspendCancellableCoroutine {continuation ->
    require(maxResponseChars in 1..8*1024*1024)
    val connection=AtomicReference<HttpURLConnection?>(null)
    continuation.invokeOnCancellation {
        // disconnect may itself wait for a platform lock: never run it on the UI thread.
        Dispatchers.IO.dispatch(EmptyCoroutineContext,Runnable {try {connection.getAndSet(null)?.disconnect()} catch(_: Exception) { }})
    }
    Dispatchers.IO.dispatch(EmptyCoroutineContext,Runnable {
        if(!continuation.isActive) return@Runnable
        var conn: HttpURLConnection?=null
        try {
            conn=open();connection.set(conn)
            if(!continuation.isActive) return@Runnable
            conn.instanceFollowRedirects=false
            conn.requestMethod=method;conn.connectTimeout=10000;conn.readTimeout=60000
            conn.setRequestProperty("Content-Type","application/json; charset=utf-8")
            for ((name,value) in headers) conn.setRequestProperty(name,value)
            if (privateResponse) {
                conn.useCaches = false
                conn.setRequestProperty("Cache-Control","no-store")
            }
            if(body!=null) {conn.doOutput=true;conn.outputStream.use {it.write(body.toString().toByteArray(Charsets.UTF_8))}}
            val status = conn.responseCode
            val ok = status in 200..299
            if (privateResponse && !ok) throw MemberHttpException(
                status, conn.getHeaderField("X-DriveUp-Navigation-Reason")?.takeIf { it in navigationRejectionReasons },
            )
            val stream=if(ok) conn.inputStream else conn.errorStream
            val text=stream?.bufferedReader(Charsets.UTF_8)?.use {
                if (!privateResponse) it.readText() else {
                    val limit = maxResponseChars
                    val result = StringBuilder()
                    val buffer = CharArray(4096)
                    while (true) {
                        val count = it.read(buffer)
                        if (count < 0) break
                        check(count <= limit - result.length) { "인증 응답이 너무 커요." }
                        result.append(buffer,0,count)
                    }
                    result.toString()
                }
            } ?: "{}"
            val result=JSONObject(text)
            if(!ok) throw IllegalStateException(result.optString("detail","서버 요청에 실패했습니다."))
            if(continuation.isActive) continuation.resume(result)
        } catch(error: Exception) {
            val safe=if(error is MemberHttpException) error
                else if(privateResponse && error is SocketTimeoutException) SocketTimeoutException("서버 응답 시간이 초과됐어요.")
                else if(privateResponse && error is java.io.IOException) java.io.IOException("인증 서버에 연결하지 못했어요.")
                else if (privateResponse) IllegalStateException("인증 서버 요청에 실패했어요.")
                else if(error is java.io.IOException) IllegalStateException("서버에 연결할 수 없습니다. PC 서버가 켜져 있는지 확인해 주세요.",error) else error
            if(continuation.isActive) continuation.resumeWithException(safe)
        } finally {
            connection.compareAndSet(conn,null)
            try {conn?.disconnect()} catch(_: Exception) { }
        }
    })
}
