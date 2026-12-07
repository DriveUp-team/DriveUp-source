package com.driveup.app.diagnostics

/** Synthesizes fixes only from saved geometry. Never subscribes to Android GPS. */
class ReplayAutoPlayer(val guidance: ReplayAutoGuidance, private val clock: () -> Long) {
    var running=false; private set
    var completed=false; private set
    var status="합성 위치 자동 재생 전"; private set
    private var route: GuidanceGeometry? = null
    private var last=-1L
    private var frames=0
    private var distance=0.0
    fun start(bundle: SavedReplaySelection) {
        stop()
        try {
            guidance.start(bundle)
            route = bundle.measuredGeometry
            last=clock(); frames=0; distance=0.0; running=true; status="합성 위치 자동 REPLAY · 시험 속도 10m/s"
        } catch (_: Exception) { stop(); status="자동 REPLAY 준비 실패 · 전체 안내 대응 필요" }
    }
    fun tick() {
        val now=clock(); guidance.tick(now)
        if(!running) return
        if(now<last || now-last>5000) { stop(); status="재생 시간 공백 · 수동 재시작 필요"; return }
        if(now-last<1000) return
        val geometry = route ?: return
        if(frames>=3) distance=(distance+(now-last)/1000.0*10).coerceAtMost(geometry.offsets.last())
        last=now; frames++
        val segment = geometry.segments.firstOrNull { it.start + it.length > distance } ?: geometry.segments.last()
        val point = segment.pointAt(((distance - segment.start) / segment.length).coerceIn(0.0, 1.0))
        val token=guidance.token ?: return
        guidance.receive(token,CapturedFix(point.latitude,point.longitude,
            now,1f,if(frames<=3) 0f else 10f,segment.bearing.toFloat(),true),now)
        if(distance>=geometry.offsets.last()) { stop();completed=true; status="합성 경로 재생 종료 · 도착/보상 확정 아님" }
    }
    fun stop() { running=false;completed=false; guidance.stop(); route=null; status="합성 위치 재생 중지" }
}
