package com.driveup.app.diagnostics

import com.driveup.app.NativeGuidancePreview
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

interface GuidanceLocation {
    val lastFix: CapturedFix?
    val match: ProgressMatch
    val upcoming: UpcomingGuide?
    val status: String
    fun start(bundle: SavedReplaySelection)
    fun tick()
    fun stop()
}

/** Same verified selection for screen and replay voice. No server sessions or reward writes.
 * LIVE mode displays existing foreground matching diagnostics, never automatic turn speech.
 */
class GuidancePreviewSession(
    private val voice: ReplayVoiceGate,
    private val initializeVoice: () -> Unit,
    private val closeVoice: () -> Unit,
    private val live: GuidanceLocation,
    private val clock: () -> Long
) : NativeGuidancePreview {
    private val replay = ReplayAutoGuidance(voice)
    private val player = ReplayAutoPlayer(replay, clock)
    private var bundle: SavedReplaySelection? = null
    private var lengthM = 0.0
    private var token: String? = null
    private var lastClosedToken: String? = null
    private var sequence = 0L
    private var mode = "NONE"
    private var state = "READY"
    private var detail = "위치 입력을 선택해 주세요."
    override val routeId: String? get() = bundle?.routeId
    override fun load(text: String): JSONObject {
        close()
        val value = SavedReplaySelection.parse(text)
        // Fail before publishing a usable token if exact guide anchors are unavailable.
        val plan = GuideProgressPlan.create(value, MatchToken(1,value.searchId,value.routeId,value.version))
        bundle = value; lengthM = plan.geometryLengthM; token = UUID.randomUUID().toString()
        sequence = 0; state = "READY"; mode = "NONE"; detail = "선택한 저장 경로를 확인했어요. 재생 또는 실제 위치 확인을 시작할 수 있어요."
        val result = snapshot()
        result.put("geometry", JSONArray().also { array ->
            value.geometry.forEach { array.put(JSONObject().put("latitude",it.latitude).put("longitude",it.longitude)) }
        })
        result.put("distance_m",value.distanceM).put("duration_sec",value.durationSec)
        return result
    }
    override fun command(action: String, payload: JSONObject): JSONObject {
        // A retry can arrive after the close succeeded but its reply was lost.
        if (action == "close" && token == null && payload.getString("token") == lastClosedToken) {
            return JSONObject().put("closed", true)
        }
        check(token != null && payload.getString("token") == token) { "Expired guidance preview" }
        val value = requireNotNull(bundle)
        when (action) {
            "status" -> tick()
            "replay" -> {
                stopResources(); mode = "REPLAY"; initializeVoice(); player.start(value)
                // Three matching fixes are needed before a position or instruction is displayable.
                state = "UNCERTAIN"
                detail = player.status
            }
            "live" -> {
                stopResources(); mode = "LIVE"; live.start(value)
                state = "UNCERTAIN"; detail = live.status
            }
            "pause" -> pause()
            "mute" -> {
                require(payload.get("muted") is Boolean)
                voice.mute(payload.getBoolean("muted"))
            }
            "close" -> { close(); return JSONObject().put("closed",true) }
            else -> error("Unsupported guidance command")
        }
        return snapshot()
    }
    private fun tick() {
        if (state in setOf("READY","PAUSED","ENDED")) return
        if (mode == "REPLAY") {
            player.tick()
            state = when {
                !player.running && player.status.startsWith("합성 경로 재생 종료") -> "ENDED"
                !player.running || replay.probe.result.state != "MATCHED" -> "UNCERTAIN"
                else -> "RUNNING"
            }
            detail = if (player.running) replay.status else player.status
        } else if (mode == "LIVE") {
            live.tick()
            state = if (live.match.state == "MATCHED") "RUNNING" else "UNCERTAIN"
            detail = if (state == "RUNNING") "실제 위치와 저장 경로를 확인하고 있어요. 자동 음성·재탐색·도착 판정은 연결 전입니다." else live.status + " · " + live.match.reason
        }
    }
    private fun snapshot(): JSONObject {
        val value = requireNotNull(bundle)
        val active = state == "RUNNING"
        val match = if (mode == "LIVE") live.match else replay.probe.result
        val fix = if (active) (if (mode == "LIVE") live.lastFix else replay.probe.matchedFix) else null
        val upcoming = if (active) (if (mode == "LIVE") live.upcoming else replay.upcoming) else null
        val progress = if (active) match.progressM else if (state == "ENDED") lengthM else null
        val result = JSONObject().put("token",token).put("sequence",++sequence)
            .put("search_id",value.searchId).put("route_id",value.routeId).put("route_version",value.version)
            .put("location_source",mode).put("state",state).put("detail",detail)
            .put("progress",progress?.let { (it / lengthM).coerceIn(0.0,1.0) } ?: JSONObject.NULL)
            .put("remaining_geometry_m",progress?.let { (lengthM-it).coerceAtLeast(0.0) } ?: JSONObject.NULL)
            .put("eta_sec",JSONObject.NULL)
            .put("position",fix?.let {
                JSONObject().put("latitude",it.latitude).put("longitude",it.longitude)
                    .put("heading",it.bearingDegrees?.takeIf { n -> n.isFinite() && n in 0f..360f }?.toDouble() ?: JSONObject.NULL)
                    .put("moving",it.speedMps?.let { speed -> speed >= 1f } ?: false)
            } ?: JSONObject.NULL)
            .put("next_guide",upcoming?.let {
                JSONObject().put("id",it.guideId).put("text",it.text).put("distance_m",it.geometryRemainingM)
                    .put("type",value.guides[it.sourceIndex].type)
            } ?: JSONObject.NULL)
            .put("voice",JSONObject().put("ready",voice.ready).put("muted",voice.muted).put("status",voice.status))
        return result
    }
    private fun stopResources() { player.stop(); live.stop(); closeVoice() }
    override fun pause() {
        stopResources()
        if (bundle != null) { state = "PAUSED"; detail = "위치와 음성을 중지했어요. 시작 버튼으로 다시 확인해 주세요." }
    }
    override fun close() {
        stopResources()
        token?.let { lastClosedToken = it }
        bundle = null; token = null; mode = "NONE"; state = "READY"
    }
}
