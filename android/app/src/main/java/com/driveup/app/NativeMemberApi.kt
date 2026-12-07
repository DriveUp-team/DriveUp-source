package com.driveup.app

import java.net.URI
import java.net.HttpURLConnection
import org.json.JSONObject

/** Fixed app-configured HTTPS destination. Verified tokens never enter the WebView or preferences. */
internal class NativeMemberApi(
    base: URI,
    private val token: String,
    private val current: () -> Boolean,
    private val open: (URI) -> HttpURLConnection = {it.toURL().openConnection() as HttpURLConnection},
) {
    private val base: String
    init {
        require(((base.scheme=="https" && base.host!=null && base.port==-1) ||
            (BuildConfig.DEBUG && BuildConfig.ANDROID_OAUTH_LOCAL_RELAY && base.toASCIIString()=="http://127.0.0.1:8031")) && base.rawUserInfo==null &&
            base.rawQuery==null && base.rawFragment==null && base.rawPath in listOf("","/","/account","/account/","/mobile-account","/mobile-account/"))
        require(token.length<=8192 && token.matches(Regex("[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+")))
        this.base=base.toASCIIString().trimEnd('/')
    }
    suspend fun request(path: String,method: String="GET",body: JSONObject?=null): JSONObject {
        check(current()) {"계정이 바뀌어 이전 요청을 취소했어요."}
        require(method in setOf("GET","PUT","POST"))
        require(path.length<=32768 && path.matches(Regex("/api/v1/[A-Za-z0-9_/-]+(?:\\?[^#\\\\\\r\\n]*)?")) && !path.substringBefore('?').contains("//"))
        val endpoint=URI(base+path)
        val result=cancellableJsonHttp({open(endpoint)},method,body,mapOf("Authorization" to "Bearer $token"),
            privateResponse=true,maxResponseChars=8*1024*1024)
        check(current()) {"계정이 바뀌어 이전 요청을 취소했어요."}
        return result
    }
}
