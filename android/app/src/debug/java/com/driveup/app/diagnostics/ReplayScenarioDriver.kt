package com.driveup.app.diagnostics

enum class ReplayAction {
    START, LOCATION, BAD_LOCATION, ALLOW, DENY, GUIDE_ONE, GUIDE_TWO, PREPARE, NEAR,
    REROUTE, OLD_RESPONSE, LATEST_RESPONSE, FAILURE, STOP, LATE_INPUT
}

/** Shared by the debug screen and JVM tests. All inputs/effects are synthetic. */
class ReplayScenarioDriver(private val clock: () -> Long) {
    private val log = ArrayDeque<String>()
    var subscriptions = 0; private set
    var removals = 0; private set
    var cancellations = 0; private set
    var voiceEvents = 0; private set
    var subscriptionActive = false; private set
    private var sessions = 0
    private var guide = "g1"
    private var oldToken: ReplayToken? = null
    private var firstRequest: ReplayReroute? = null
    private var latestRequest: ReplayReroute? = null
    private val sink = object : ReplayGuidanceSink {
        override fun subscribe(token: ReplayToken) { subscriptions++; subscriptionActive = true }
        override fun unsubscribe() { removals++; subscriptionActive = false }
        override fun cancelVoice() { cancellations++ }
        override fun speak(token: ReplayToken, guideId: String, stage: String) {
            voiceEvents++; record("모의 발화 허용: v${token.version}/$guideId/$stage · 실제 소리 없음")
        }
    }
    val controller = ReplayGuidanceController(sink)
    private fun record(value: String) { log.addLast(value); while (log.size > 30) log.removeFirst() }
    private fun result(label: String, accepted: Boolean) { record("$label: ${if (accepted) "허용" else "차단"}") }

    fun dispatch(action: ReplayAction) {
        val now = clock()
        val token = controller.token
        when (action) {
            ReplayAction.START -> {
                token?.let { oldToken = it }
                controller.stop()
                sessions++; guide = "g1"; firstRequest = null; latestRequest = null
                controller.start(ReplayRoute("replay-$sessions", "synthetic-route", 1, listOf("g1", "g2")), true)
                record("새 합성 REPLAY 세션 시작 · 모의 권한 허용")
            }
            ReplayAction.LOCATION -> result("신선한 모의 위치", token != null && controller.location(token, now, now, 5f, true))
            ReplayAction.BAD_LOCATION -> result("정확도 부족 위치", token != null && controller.location(token, now, now, 100f, true))
            ReplayAction.ALLOW, ReplayAction.DENY -> {
                token?.let { oldToken = it }
                controller.permission(action == ReplayAction.ALLOW)
                record("모의 권한 ${if (action == ReplayAction.ALLOW) "허용" else "철회"} · OS 권한 변경 없음")
            }
            ReplayAction.GUIDE_ONE, ReplayAction.GUIDE_TWO -> {
                val candidate = if (action == ReplayAction.GUIDE_ONE) "g1" else "g2"
                val accepted = token != null && controller.selectGuide(token, candidate)
                if (accepted) guide = candidate
                result("안내 선택 $candidate", accepted)
            }
            ReplayAction.PREPARE, ReplayAction.NEAR -> result("음성 단계 ${action.name}",
                token != null && controller.voice(token, guide, action.name, now))
            ReplayAction.REROUTE -> {
                val request = controller.beginReroute()
                if (request != null) {
                    oldToken = token
                    if (firstRequest == null) firstRequest = request
                    latestRequest = request
                }
                result("모의 재탐색 요청 ${request?.request ?: "없음"}", request != null)
            }
            ReplayAction.OLD_RESPONSE, ReplayAction.LATEST_RESPONSE -> {
                val request = if (action == ReplayAction.OLD_RESPONSE) firstRequest else latestRequest
                val accepted = request != null && controller.applyReroute(request,
                    ReplayRoute(request.base.sessionId, "synthetic-reroute-${request.request}", request.base.version + 1, listOf("g1", "g2")))
                if (accepted) guide = "g1"
                result("${if (action == ReplayAction.OLD_RESPONSE) "첫" else "최신"} 요청 결과", accepted)
            }
            ReplayAction.FAILURE -> result("최신 요청 실패 처리", latestRequest?.let { controller.rerouteFailed(it) } ?: false)
            ReplayAction.STOP -> {
                token?.let { oldToken = it }
                controller.stop(); record("중지 · 모의 구독과 음성 취소")
            }
            ReplayAction.LATE_INPUT -> {
                val previous = oldToken
                result("이전 token 위치", previous != null && controller.location(previous, now, now, 5f, true))
                result("이전 token 음성", previous != null && controller.voice(previous, "g1", "NEAR", now))
            }
        }
        tick()
    }

    fun tick() { controller.tick(clock()) }
    fun close() { controller.stop(); record("화면 이탈 · 중지, 자동 재시작 없음") }
    fun summary(): String {
        val route = controller.route
        return "REPLAY 합성 입력 · 실제 GPS/TTS/경로 없음\n상태 ${controller.state}\n" +
            "세션 ${route?.sessionId ?: "없음"} · 경로 ${route?.routeId ?: "없음"} · 버전 ${route?.version ?: 0}\n" +
            "구독 ${if (subscriptionActive) "활성" else "중지"} · 구독/해제 $subscriptions/$removals\n" +
            "모의 발화 ${voiceEvents}회 · 큐 취소 요청 ${cancellations}회"
    }
    fun history() = log.joinToString("\n")
}
