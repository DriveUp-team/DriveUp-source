package com.driveup.app

import android.content.Context
import android.content.SharedPreferences
import java.net.URI
import java.util.UUID

object PreviewConnection {
    private lateinit var prefs: SharedPreferences
    fun initialize(context: Context) {
        prefs = context.getSharedPreferences("preview_connection", Context.MODE_PRIVATE)
        val previous = BuildConfig.PREVIOUS_PREVIEW_ORIGIN
        if (previous.isNotEmpty() && prefs.getString("url", null) == previous) {
            // A team code belongs to its former server. Member history uses its own account scope.
            prefs.edit().remove("url").remove("code").remove("history_scope").apply()
        }
    }
    fun url(): String = prefs.getString("url",BuildConfig.API_BASE_URL) ?: BuildConfig.API_BASE_URL
    fun code(): String = prefs.getString("code","") ?: ""
    /** Non-secret local namespace for this connection; never expose the URL or team code to JavaScript. */
    @Synchronized fun historyScope(): String = prefs.getString("history_scope", null)
        ?: UUID.randomUUID().toString().also { prefs.edit().putString("history_scope", it).apply() }
    @Synchronized fun save(url: String, code: String) {
        val address=url.trim().trimEnd('/')
        val parsed=URI(address)
        require(parsed.host!=null && parsed.userInfo==null && parsed.query==null && parsed.fragment==null && parsed.path.isNullOrEmpty()) { "서버 주소만 입력해 주세요." }
        val local=parsed.host in listOf("127.0.0.1","localhost","10.0.2.2")
        require(parsed.scheme=="https" || (parsed.scheme=="http" && local)) { "팀 서버는 https 주소를 사용해 주세요." }
        require(local || code.trim().length>=24) { "담당자가 준 팀 접속 코드를 입력해 주세요." }
        require(code.trim().all { it.code in 33..126 }) { "팀 접속 코드를 확인해 주세요." }
        val edit = prefs.edit().putString("url",address).putString("code",code.trim())
        if (this.url() != address || this.code() != code.trim()) {
            edit.putString("history_scope", UUID.randomUUID().toString())
        }
        edit.apply()
    }
}
