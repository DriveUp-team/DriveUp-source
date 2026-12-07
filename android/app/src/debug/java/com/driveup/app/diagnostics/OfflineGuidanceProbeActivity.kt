package com.driveup.app.diagnostics

import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import com.driveup.app.R
import org.json.JSONObject

/** Offline Android runtime harness. Synthetic fixes/clock; no maps, GPS subscription or server. */
class OfflineGuidanceProbeActivity : ComponentActivity() {
    private class Locations : LiveRouteLocationSource {
        var failRemoval=false
        var subscriptions=0
        var registered=false
        var callback: ((CapturedFix)->Unit)?=null
        override fun precise()=true
        override fun subscribe(onFix: (CapturedFix)->Unit,onUnavailable: ()->Unit) {
            check(!registered);registered=true;subscriptions++;callback=onFix
        }
        override fun unsubscribe() { check(!failRemoval);registered=false }
    }
    private val locations=Locations()
    private val voice by lazy { AndroidReplayVoice(applicationContext) }
    private var time=0L
    private lateinit var controller: EmbeddedGuidanceController
    private lateinit var status: TextView
    private lateinit var title: TextView
    private var storedSelection: SavedReplaySelection?=null
    private var storedText: String?=null
    private var allStoredGuidesChecked=false
    private val buttons=mutableMapOf<String,Button>()
    @Volatile var stoppedCount=0;private set
    @Volatile var resumedCount=0;private set

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Muting consumes guide stages without requiring installed speech data or audible output.
        voice.gate.mute(true)
        controller=EmbeddedGuidanceController(locations,voice.gate,{},voice::close,voice.gate::mute,
            {JSONObject().put("ready",voice.gate.ready).put("muted",voice.gate.muted)
                .put("status",voice.gate.status).put("cleanup_pending",voice.gate.cleanupPending)}) {time}
        val content=LinearLayout(this).apply {orientation=LinearLayout.VERTICAL;setPadding(24,48,24,24)}
        title=TextView(this).apply {
            setText(R.string.offline_probe_title)
            textSize=17f
        };content.addView(title)
        fun button(action: String,label: String) {
            val view=Button(this).apply {text=label;setOnClickListener {act(action);render()} }
            buttons[action]=view;content.addView(view)
        }
        button("load","합성 경로 새로 준비")
        button("replay","합성 REPLAY 시작")
        button("live","합성 LIVE 조건 시험 시작 / 실제 GPS 아님")
        button("advance","합성 시각 +1초")
        button("startFix","합성 출발점 위치")
        button("progress","합성 경로 순서대로 진행")
        button("endFix","합성 경로 끝 위치")
        button("failCleanup","위치 해제 실패 재현")
        button("cleanup","실패 해제 후 자원 정리 재시도")
        button("stop","안내 중지")
        button("tts","기기 오프라인 한국어 음성 준비 확인 / 발화 없음")
        button("savedGuides","저장 전체 안내 순서·중복 검증 / 음소거")
        status=TextView(this).apply {textSize=16f};content.addView(status)
        setContentView(ScrollView(this).apply {addView(content)})
        act("load");render()
    }
    private fun act(action: String) {
        check(storedSelection==null || action !in setOf("live","startFix","endFix","progress")) {"stored_replay_only"}
        when(action) {
            "load" -> {
                controller.load("offline-view",syntheticBundle());storedSelection=null;storedText=null;allStoredGuidesChecked=false
                title.setText(R.string.offline_probe_title)
                listOf("live","startFix","endFix","progress").forEach {buttons[it]?.isEnabled=true}
                buttons["savedGuides"]?.isEnabled=false
            }
            "replay","live" -> controller.command("offline-view","start",JSONObject().put("source",if(action=="live") "LIVE" else "REPLAY"))
            "advance" -> {time+=1000;controller.command("offline-view","status",JSONObject())}
            "startFix","endFix" -> {
                time+=1000
                val latitude=if(action=="startFix") 37.0 else 37.0009
                locations.callback?.invoke(CapturedFix(latitude,127.0,time,1f,0f,null,false))
                controller.command("offline-view","status",JSONObject())
            }
            "failCleanup" -> {locations.failRemoval=true;controller.command("offline-view","stop",JSONObject())}
            "progress" -> advanceAlongRoute()
            "cleanup" -> {locations.failRemoval=false;controller.command("offline-view","cleanup",JSONObject())}
            "stop" -> controller.command("offline-view","stop",JSONObject())
            "tts" -> {controller.pause();voice.gate.mute(false);voice.initialize()}
            "savedGuides" -> verifyStoredGuides()
            else -> error("Unknown offline action")
        }
    }
    /** Tests click the same Buttons as the diagnostic UI; no exported IPC or real-location injection. */
    fun clickForTest(action: String) {checkNotNull(buttons[action]).performClick()}
    fun loseQualityForTest() {
        check(storedSelection==null)
        time+=1000
        locations.callback?.invoke(CapturedFix(37.0,127.0,time,100f,0f,null,false))
        controller.command("offline-view","status",JSONObject());render()
    }
    fun stateForTest(): JSONObject = controller.command("offline-view","status",JSONObject())
        .put("synthetic_registered",locations.registered).put("synthetic_subscriptions",locations.subscriptions)
        .put("all_stored_guides_checked",allStoredGuidesChecked)
    fun loadStoredForTest(nonce: String,digest: String) {
        val text=OfflineStoredInput.read(cacheDir,nonce,digest)
        val saved=SavedReplaySelection.parse(text)
        controller.load("offline-view",JSONObject(text))
        storedText=text;storedSelection=saved;allStoredGuidesChecked=false
        title.setText(R.string.offline_probe_stored_title)
        listOf("live","startFix","endFix","progress").forEach {buttons[it]?.isEnabled=false}
        buttons["savedGuides"]?.isEnabled=true
        render()
    }
    fun storedSelectionForTest()=checkNotNull(storedSelection)
    private fun verifyStoredGuides() {
        check(controller.command("offline-view","status",JSONObject()).getString("state")=="REPLAY_FINISHED")
        val text=checkNotNull(storedText);val saved=checkNotNull(storedSelection)
        val driver=SavedReplayDriver(voice.gate) {time}
        try {
            check(voice.gate.muted);check(driver.load(driver.beginLoad(),text));driver.start()
            for((index,guide) in saved.guides.withIndex()) {
                time+=1000
                check(driver.step(index));check(driver.lastVoice==guide.text);check(!driver.step(index))
            }
            allStoredGuidesChecked=driver.voiceEvents==saved.guides.size
        } finally {driver.stop();voice.close()}
    }
    private fun advanceAlongRoute() {
        for(i in 1..5) {
            time+=1000;locations.callback?.invoke(CapturedFix(37.0+0.0009*i/5,127.0,time,1f,0f,null,false))
            controller.command("offline-view","status",JSONObject())
        }
    }
    fun voiceResultForTest(): String = when {
        voice.gate.status.contains("준비 중") -> "PENDING"
        voice.gate.ready && !voice.gate.muted -> "INITIALIZED_NO_AUDIO_CHECK"
        else -> "OFFLINE_VOICE_UNAVAILABLE"
    }
    private fun render() {
        val state=stateForTest()
        status.text=getString(R.string.offline_probe_status,state.getString("state"),state.optString("completion_kind"),
            state.getBoolean("cleanup_pending"),locations.registered,locations.subscriptions,voice.gate.status,state.getString("detail"))
    }
    override fun onStop() {stoppedCount++;controller.pause();render();super.onStop()}
    override fun onResume() {super.onResume();resumedCount++}
    override fun onDestroy() {controller.dispose();storedText=null;storedSelection=null;super.onDestroy()}

    private fun syntheticBundle()=JSONObject("""{"schema":1,"search_id":"synthetic-android","route_id":"synthetic-route","route_version":1,
        "route_source":"REAL","location_source":"REPLAY","observed_date":"SYNTHETIC",
        "request_snapshot":{"destination":{"latitude":37.0009,"longitude":127.0}},
        "raw_route":{"result_code":0,"summary":{"distance":100,"duration":10},"sections":[{"distance":100,
        "roads":[{"vertexes":[127,37,127,37.00045,127,37.0009]}],"guides":[
        {"type":100,"guidance":"합성 출발","x":127,"y":37,"distance":0,"road_index":0},
        {"type":1,"guidance":"합성 회전","x":127,"y":37.00045,"distance":50,"road_index":0},
        {"type":101,"guidance":"합성 목적지","x":127,"y":37.0009,"distance":50,"road_index":-1}]}]}}""")
}
