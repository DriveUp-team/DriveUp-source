package com.driveup.app.diagnostics

import android.Manifest
import androidx.activity.result.contract.ActivityResultContracts
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity

/** Saved-route REPLAY/TTS and separate foreground GPS matching diagnostics; no rewards. */
class ReplayGuidanceActivity : ComponentActivity() {
    private var offset = 0L
    private val live by lazy { AndroidRouteLocation(applicationContext,voice.gate) }
    private data class PendingLive(val bundle: SavedReplaySelection, val speech: Boolean)
    private var pendingLive: PendingLive? = null
    private val locationPermission = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val pending = pendingLive; pendingLive = null
        if (pending != null && pending.bundle === saved.selection && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)) launchLive(pending)
        render()
    }
    private fun launchLive(pending: PendingLive) {
        if (pending.speech) voice.initialize()
        live.start(pending.bundle,pending.speech)
        if (pending.speech && !live.speechEnabled) voice.close()
    }
    private fun startLive(withSpeech: Boolean = false) {
        val bundle = saved.selection ?: run { savedMessage = "저장 경로를 먼저 선택해 주세요"; return }
        saved.pause(); autoPlayer.stop(); voice.close(); driver.close(); live.stop()
        val pending = PendingLive(bundle,withSpeech)
        if (live.precise()) launchLive(pending)
        else { pendingLive = pending; locationPermission.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)) }
    }
    private val voice by lazy { AndroidReplayVoice(applicationContext) }
    private val saved by lazy { SavedReplayDriver(voice.gate) { SystemClock.elapsedRealtime() } }
    private val autoGuidance by lazy { ReplayAutoGuidance(voice.gate) }
    private val autoPlayer by lazy { ReplayAutoPlayer(autoGuidance) { SystemClock.elapsedRealtime() } }
    private var loadGeneration = 0L
    private var savedIndex = 0
    private var savedMessage = "저장 선택 경로 미입력"
    private val openSaved = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            try {
                val text = contentResolver.openInputStream(uri)!!.bufferedReader().use { reader ->
                    val chars = CharArray(16 * 1024 * 1024 + 1)
                    var count = 0
                    while (count < chars.size) {
                        val read = reader.read(chars, count, chars.size-count)
                        if (read < 0) break
                        count += read
                    }
                    require(count < chars.size)
                    String(chars, 0, count)
                }
                savedMessage = if (saved.load(loadGeneration, text)) "저장 경로 입력 완료 · 위치는 모의 · 저장 안내 TTS" else "오래된 입력 차단"
            } catch (_: Exception) { savedMessage = "입력 실패: 전체 안내·거리·좌표가 유효한 저장 파일 필요" }
            render()
        }
    }
    private val driver = ReplayScenarioDriver { SystemClock.elapsedRealtime() + offset }
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var status: TextView
    private lateinit var history: TextView
    private val ticker = object : Runnable {
        override fun run() { driver.tick(); saved.controller.tick(SystemClock.elapsedRealtime()); live.tick(); autoPlayer.tick(); render(); handler.postDelayed(this, 1000) }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(24, 48, 24, 32) }
        fun text(value: String) = TextView(this).apply { text = value; textSize = 16f; content.addView(this) }
        fun button(label: String, keepAuto: Boolean = false, keepLive: Boolean = false, block: () -> Unit) {
            content.addView(Button(this).apply { text = label; setOnClickListener {
                if (!keepAuto) autoPlayer.stop()
                if (!keepLive) { pendingLive = null; live.stop() }
                block(); render()
            } })
        }
        text("REPLAY 세션·경로 버전 시험")
        text("실제 GPS + 저장 안내 음성은 화면이 열린 동안의 제한 시험입니다. 정확한 위치가 선택 경로의 출발 구간에 연속 매칭될 때만 안내합니다. 도착·재탐색·보상은 없으며 화면을 나가면 수집과 음성을 멈춥니다.")
        button("실제 GPS 수신·선택 경로 매칭 시험") { startLive() }
        button("실제 GPS + 한국어 저장 안내 시험") { startLive(true) }
        button("실제 GPS 수신 중지") { pendingLive = null; live.stop(); voice.close() }
        text("합성 위치 자동 REPLAY는 저장 geometry를 따라 시험 속도 10m/s로 진행하며 사전·근접 음성을 요청합니다. 실제 GPS·도로거리·도착 인증이 아닙니다.")
        button("합성 위치 자동 REPLAY 시작", keepAuto = true) {
            saved.pause(); driver.close()
            val bundle = saved.selection
            if (bundle == null) savedMessage = "저장 경로를 먼저 선택해 주세요" else autoPlayer.start(bundle)
        }
        button("합성 위치 자동 REPLAY 중지", keepAuto = true) { autoPlayer.stop() }
        button("한국어 음성 준비 / 실패 시 다시 준비") { saved.pause(); voice.initialize() }
        button("음소거 전환 / 지난 안내 자동 재생 없음", keepAuto = true, keepLive = true) { voice.gate.mute(!voice.gate.muted) }
        button("저장된 선택 경로 파일 열기") {
            driver.close(); loadGeneration = saved.beginLoad(); savedIndex = 0
            openSaved.launch(arrayOf("application/json", "text/plain"))
        }
        button("저장 경로 REPLAY 시작") { driver.close(); saved.start(); savedIndex = 0 }
        button("저장 안내 다음 지점 재생") { if (saved.step(savedIndex)) savedIndex++ }
        button("저장 안내 직전 지점 반복 / 중복 차단") { saved.step((savedIndex-1).coerceAtLeast(0)) }
        button("저장 경로 중단·종료") { saved.stop(); voice.close() }
        text("저장 파일 모드는 실제 저장 경로·전체 안내를 사용합니다. 기존 시나리오의 경로와 위치·권한 입력은 합성 이벤트입니다. 저장 경로 모드는 한국어 음성 준비 후 실제 TTS로 읽습니다. 합성 시나리오는 소리가 없고 보상을 지급하지 않습니다. 화면을 나가면 시험을 중지합니다.")
        status = text("")
        button("1. 새 REPLAY 세션 시작") { saved.stop(); driver.dispatch(ReplayAction.START) }
        button("2. 신선한 모의 위치 입력") { driver.dispatch(ReplayAction.LOCATION) }
        button("3. 안내 g1 선택") { driver.dispatch(ReplayAction.GUIDE_ONE) }
        button("사전 안내 요청 / 반복 시 차단") { driver.dispatch(ReplayAction.PREPARE) }
        button("근접 안내 요청") { driver.dispatch(ReplayAction.NEAR) }
        button("다음 안내 g2 선택") { driver.dispatch(ReplayAction.GUIDE_TWO) }
        button("모의 시간 +6초 / 위치 만료") { offset += 6000; driver.tick() }
        button("정확도 부족 모의 위치") { driver.dispatch(ReplayAction.BAD_LOCATION) }
        button("모의 권한 철회") { driver.dispatch(ReplayAction.DENY) }
        button("모의 권한 허용 / 위치 재입력 필요") { driver.dispatch(ReplayAction.ALLOW) }
        button("재탐색 요청 / 두 번 누르면 경합") { driver.dispatch(ReplayAction.REROUTE) }
        button("첫 요청 결과 도착") { driver.dispatch(ReplayAction.OLD_RESPONSE) }
        button("최신 요청 결과 도착") { driver.dispatch(ReplayAction.LATEST_RESPONSE) }
        button("최신 요청 통신 실패 재현") { driver.dispatch(ReplayAction.FAILURE) }
        button("중지") { driver.dispatch(ReplayAction.STOP) }
        button("이전 token의 늦은 위치·음성") { driver.dispatch(ReplayAction.LATE_INPUT) }
        button("돌아가기") { saved.stop(); driver.close(); finish() }
        history = text("")
        setContentView(ScrollView(this).apply { addView(content) })
        if (savedInstanceState == null && intent.getBooleanExtra("selected_replay", false)) {
            try {
                val file = java.io.File(cacheDir, "selected_replay.json")
                require(file.length() in 1..(8L * 1024 * 1024))
                check(saved.load(saved.beginLoad(), file.readText(Charsets.UTF_8)))
                saved.start()
                savedMessage = "앱 선택 경로 연결 완료 · REPLAY / 실제 GPS 아님 · 저장 안내 TTS"
            } catch (_: Exception) { savedMessage = "선택 경로 안내 준비 실패 · 다시 경로를 선택해 주세요" }
        }
        voice.initialize()
        render()
    }
    private fun render() {
        val bundle = saved.selection
        val guide = saved.currentGuide
        val upcoming = live.upcoming
        val liveText = "${live.status}\n${live.mappingStatus}\n다음 저장 안내: ${upcoming?.text ?: "보류"}\n" +
            "안내까지 geometry 거리: ${upcoming?.geometryRemainingM?.toInt() ?: "보류"}m · 공급자 도로거리 아님\n" +
            "LIVE 음성 ${if(live.speechEnabled) "제한 시험 켜짐" else "꺼짐"} · 요청 ${live.voiceEvents}회\n" +
            "매칭 ${live.probe.result.state}: ${live.probe.result.reason}\ngeometry 진행 ${live.probe.result.progressM?.toInt() ?: "보류"}m"
        status.text = "${autoPlayer.status}\n${autoGuidance.status}\n자동 다음 안내: ${autoGuidance.upcoming?.text ?: "보류"}\ngeometry 남은 거리: ${autoGuidance.upcoming?.geometryRemainingM?.toInt() ?: "보류"}m\n자동 음성 요청 ${autoGuidance.voiceEvents}회 · ${if(autoPlayer.running) "REPLAY 합성 위치 / 실제 GPS 아님" else "재생 중지"}\n\n$liveText\n\n$savedMessage\n저장 REPLAY ${saved.controller.state} · 버전 ${bundle?.version ?: 0}\n" +
            "공급자 관측 ${bundle?.observedDate ?: "미확인"} · 수신 ${bundle?.receivedAt ?: "미확인"} (현재 교통 아님)\n전체 안내 ${bundle?.guides?.size ?: 0} · 경로 점 ${bundle?.geometry?.size ?: 0} · 모의 구독 ${saved.subscribed}\n" +
            "안내 ${guide?.sourceIndex ?: "없음"} · 누적 ${guide?.distanceM ?: 0}m\n" +
            "${guide?.text ?: ""}\n${voice.gate.status}\n안내 요청 ${saved.voiceEvents}회 · ${saved.lastVoice}\n\n" + driver.summary()
        history.text = driver.history()
    }
    override fun onResume() { super.onResume(); handler.post(ticker) }
    override fun onStop() { autoPlayer.stop(); pendingLive = null; live.stop(); handler.removeCallbacks(ticker); saved.pause(); voice.close(); driver.close(); render(); super.onStop() }
    override fun onDestroy() { autoPlayer.stop(); pendingLive = null; live.stop(); handler.removeCallbacks(ticker); saved.stop(); voice.close(); driver.close(); super.onDestroy() }
}
