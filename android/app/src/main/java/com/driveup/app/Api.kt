package com.driveup.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class Api(private val accountRevision: Long = 0, private val verifiedAccount: (suspend (String,String,JSONObject?)->JSONObject)? = null) {
    companion object {
        @Volatile private var offlineTransport: (suspend (String,String,JSONObject?)->JSONObject)?=null
        @Volatile private var offlineAccountTransport: (suspend (Long,String,String,JSONObject?)->JSONObject)?=null
        /** In-memory fixture port. The separate offline probe may never fall back to a real URL. */
        fun installOfflineProbeTransport(value: (suspend (String,String,JSONObject?)->JSONObject)?) {
            check(BuildConfig.DEBUG && BuildConfig.OFFLINE_GUIDANCE_PROBE)
            offlineTransport=value
        }
        internal fun installOfflineAccountTransport(value: (suspend (Long,String,String,JSONObject?)->JSONObject)?) {
            check(BuildConfig.DEBUG && BuildConfig.OFFLINE_GUIDANCE_PROBE)
            offlineAccountTransport = value
        }
    }
    suspend fun request(path: String, method: String = "GET", body: JSONObject? = null): JSONObject {
        check(BuildConfig.DEBUG)
        verifiedAccount?.let {return it(path,method,body)}
        return withContext(Dispatchers.IO) {
        check(BuildConfig.DEBUG) { "시작앱은 debug 전용입니다. 실제 인증과 배포를 먼저 구현하세요." }
        if (accountRevision != 0L) {
            check(BuildConfig.OFFLINE_GUIDANCE_PROBE)
            val transport = checkNotNull(offlineAccountTransport) { "offline_account_transport_required" }
            return@withContext transport(accountRevision,path,method,body)
        }
        if(BuildConfig.OFFLINE_GUIDANCE_PROBE) {
            val transport=checkNotNull(offlineTransport) {"offline_probe_transport_required"}
            return@withContext transport(path,method,body)
        }
        if (BuildConfig.REPLAY_MODE) {
            check((!path.startsWith("/api/v1/sessions") && method == "GET") || (method == "POST" && path in setOf("/api/v1/routes/analyze","/api/v1/replay/reroute"))) { "REPLAY에서는 주행 보상과 쓰기를 허용하지 않습니다." }
            val health = perform("http://127.0.0.1:8000", "/health", "GET", null)
            check(health.optString("mode") == "replay") { "REPLAY 서버가 아닙니다. 실제 API로 전환하지 않습니다." }
            perform("http://127.0.0.1:8000", path, method, body)
        } else perform(PreviewConnection.url(), path, method, body)
        }
    }
    private suspend fun perform(base: String,path: String,method: String,body: JSONObject?): JSONObject =
        cancellableJsonHttp({URL(base+path).openConnection() as HttpURLConnection},method,body,PreviewConnection.code())
}
