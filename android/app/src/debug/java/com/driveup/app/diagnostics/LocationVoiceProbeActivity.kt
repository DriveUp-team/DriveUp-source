package com.driveup.app.diagnostics

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Looper
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import java.util.Locale

/** Debug-only, foreground diagnostic. No coordinates, persistence or networking. */
@Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
class LocationVoiceProbeActivity : ComponentActivity() {
    private val gate = ProbeGate()
    private lateinit var manager: LocationManager
    private lateinit var locationStatus: TextView
    private lateinit var voiceStatus: TextView
    private var listener: LocationListener? = null
    private var tts: TextToSpeech? = null
    private var languageReady = false
    private var destroyed = false
    private var visible = false
    private var received = 0
    private val permission = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (visible && !destroyed) beginLocation()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        manager = getSystemService(LOCATION_SERVICE) as LocationManager
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 48, 32, 32)
        }
        fun text(value: String) = TextView(this).apply { text = value; textSize = 17f; content.addView(this) }
        fun button(label: String, action: () -> Unit) {
            content.addView(Button(this).apply { text = label; setOnClickListener { action() } })
        }
        text("DriveUp 디버그 · 위치·음성 개별 시험")
        text("정지 상태에서 사용하세요. 길안내 기능이 아닙니다. 위치 좌표를 표시·기록·전송하지 않습니다. 화면을 나가면 수신과 발화를 중지합니다.")
        locationStatus = text("위치: 시작 전")
        voiceStatus = text("음성: 한국어 엔진 준비 중")
        button("위치 수신 시작 / 권한 요청") {
            if (fine() || coarse()) beginLocation()
            else permission.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        }
        button("한국어 시험 문구 한 번 듣기") { speak() }
        button("전체 중지 / 음성 반복 시험 초기화") { stopProbe() }
        button("REPLAY 세션·경로·저장 안내 음성 시험") {
            stopProbe()
            startActivity(Intent(this, ReplayGuidanceActivity::class.java))
        }
        button("통합 안내 오프라인 시험 / 합성 입력") {
            stopProbe();startActivity(Intent(this,OfflineGuidanceProbeActivity::class.java))
        }
        button("시험 화면 종료") { stopProbe(); finish() }
        setContentView(ScrollView(this).apply { addView(content) })
        tts = TextToSpeech(applicationContext) { result ->
            runOnUiThread {
                if (!destroyed) {
                    val language = if (result == TextToSpeech.SUCCESS) tts?.setLanguage(Locale.KOREAN) else null
                    languageReady = language != null && language >= TextToSpeech.LANG_AVAILABLE
                    voiceStatus.text = if (languageReady) "음성: 한국어 준비됨 (아직 발화하지 않음)" else "음성: 초기화 실패 또는 한국어 데이터 미지원"
                }
            }
        }
        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String?) = reportVoice(id, "시험 문구 발화 시작")
            override fun onDone(id: String?) = reportVoice(id, "엔진 발화 완료 · 실제 청취 여부는 직접 확인")
            @Deprecated("Android callback")
            override fun onError(id: String?) = reportVoice(id, "엔진 발화 오류", true)
            override fun onError(id: String?, code: Int) = reportVoice(id, "엔진 발화 오류", true)
        })
    }

    private fun fine() = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    private fun coarse() = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun beginLocation() {
        stopProbe()
        if (!visible || destroyed) return
        if (!fine() && !coarse()) { locationStatus.text = "위치: 권한 거절 · 수신 시작 안 함"; return }
        val token = gate.start()
        received = 0
        val precise = fine()
        val providers = try { listOfNotNull(
            LocationManager.GPS_PROVIDER.takeIf { precise && manager.isProviderEnabled(it) },
            LocationManager.NETWORK_PROVIDER.takeIf { manager.isProviderEnabled(it) }
        ) } catch (_: SecurityException) {
            gate.stop(); locationStatus.text = "위치: 권한 변경으로 공급자 확인 실패"; return
        }
        if (providers.isEmpty()) { gate.stop(); locationStatus.text = "위치: 사용 가능한 공급자 없음 · 기기 위치 설정 확인"; return }
        val callback = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                if (!gate.accepts(token) || !visible) return
                if (!fine() && !coarse()) { stopProbe(); locationStatus.text = "위치: 권한 철회 · 수신 중지"; return }
                val age = (SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos) / 1_000_000
                val accuracy = if (location.hasAccuracy()) location.accuracy else Float.NaN
                val quality = fine() && ProbeGate.fresh(age, accuracy)
                received++
                val mocked = if (android.os.Build.VERSION.SDK_INT >= 31) location.isMock else location.isFromMockProvider
                locationStatus.text = "위치: ${if (fine()) "정확 위치 허용" else "대략적 위치만 허용"}\n수신 ${received}회 · 정확도 ${if (accuracy.isFinite()) "%.1fm".format(accuracy) else "미확인"} · 위치 나이 ${age}ms\n시험 품질 ${if (quality) "충족" else "미충족"} · 모의 입력 $mocked\n표시 시점의 진단이며 길안내·실주행 인증이 아닙니다."
            }
            override fun onProviderDisabled(provider: String) {
                if (gate.accepts(token)) { stopProbe(); locationStatus.text = "위치: 공급자 비활성 · 중지됨, 수동 재시작 필요" }
            }
            override fun onProviderEnabled(provider: String) = Unit
            @Deprecated("Android callback")
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
        }
        listener = callback
        try {
            for (provider in providers) manager.requestLocationUpdates(provider, 1000L, 0f, callback, Looper.getMainLooper())
            locationStatus.text = "위치: ${if (precise) "정확 위치" else "대략적 위치"} 권한 · 새 위치 대기 중"
        } catch (_: SecurityException) {
            stopProbe(); locationStatus.text = "위치: 권한 변경으로 시작 실패"
        } catch (_: IllegalArgumentException) {
            stopProbe(); locationStatus.text = "위치: 공급자 사용 불가"
        }
    }

    private fun speak() {
        if (!visible || destroyed || !languageReady) { voiceStatus.text = "음성: 한국어 초기화 완료 후 다시 시도"; return }
        if (!gate.active) gate.start()
        val token = gate.generation
        if (!gate.claimSpeech(token)) { voiceStatus.text = "음성: 같은 시험 중 중복 발화 차단 · 전체 중지 후 재시험 가능"; return }
        val result = tts?.speak("드라이브업 한국어 음성 시험입니다. 정지 상태에서 확인해 주세요.", TextToSpeech.QUEUE_FLUSH, null, "probe-$token")
        if (result != TextToSpeech.SUCCESS) { gate.speechFailed(token); voiceStatus.text = "음성: 발화 요청 실패" }
    }

    private fun reportVoice(id: String?, message: String, failed: Boolean = false) {
        val token = id?.removePrefix("probe-")?.toLongOrNull() ?: return
        runOnUiThread {
            if (!destroyed && visible && gate.accepts(token)) {
                if (failed) gate.speechFailed(token)
                voiceStatus.text = "음성: $message"
            }
        }
    }

    private fun stopProbe() {
        gate.stop()
        listener?.let { try { manager.removeUpdates(it) } catch (_: SecurityException) { /* Permission already revoked. */ } }
        listener = null
        tts?.stop()
        locationStatus.text = "위치: 중지 · 재개 시 수동 시작 필요"
        voiceStatus.text = "음성: 중지 · 대기 발화 취소"
    }

    override fun onResume() { super.onResume(); visible = true }
    override fun onStop() { visible = false; stopProbe(); super.onStop() }
    override fun onDestroy() {
        destroyed = true
        stopProbe()
        tts?.shutdown(); tts = null
        super.onDestroy()
    }
}
