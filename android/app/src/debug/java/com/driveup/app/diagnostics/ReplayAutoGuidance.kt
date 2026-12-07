package com.driveup.app.diagnostics

/** Shared foreground diagnostic. Source is fixed for the lifetime of this instance. */
open class SavedRouteAutoGuidance(private val voice: ReplayVoice?, val source: ProbeSource) : ReplayGuidanceSink {
    private val controller = ReplayGuidanceController(this, source == ProbeSource.REPLAY)
    val probe = RouteProgressProbe()
    private val deviation=RouteDeviationGate()
    val deviationConfirmed: Boolean get()=deviation.confirmed
    val deviationFix: CapturedFix? get()=deviation.confirmedFix
    private var matchToken: MatchToken? = null
    private var plan: GuideProgressPlan? = null
    private var bundle: SavedReplaySelection? = null
    private var attempt = 0L
    private var received = -1L
    private val consumed = mutableSetOf<Pair<String,String>>()
    private val spokenHotspots = mutableSetOf<Int>()
    private var lanePreparations = emptyList<ConfirmedLanePreparation>()
    private var preparationSpeech: String? = null
    private var providerPreview: String? = null
    private var speechEnabled = false
    private var changedRoutePending = false
    private var presentationAllowed=true
    fun presentation(allowed: Boolean) {presentationAllowed=allowed;if(!allowed) voice?.cancel()}
    private var matchedOnce = false
    private var lastMatchedAt: Long? = null
    private var holdingActivePhrase = false
    private fun withinMatchGrace(nowMs: Long) = lastMatchedAt?.let { nowMs - it in 0L..5000L } == true
    val speechAllowed: Boolean get()=speechEnabled
    val token: ReplayToken? get() = controller.token
    val geometryLengthM: Double? get() = plan?.geometryLengthM
    val remainingSavedSeconds: Double? get() = plan?.remainingSavedSeconds(matchToken,probe.result)
    var upcoming: UpcomingGuide? = null; private set
    var status = "안내 시작 전"; private set
    var voiceEvents = 0; private set
    var subscriptionActive = false; private set
    /** Called only after an adapter verifies lane facts for the active selection. */
    fun setLanePreparations(request: ReplayToken, values: List<ConfirmedLanePreparation>): Boolean {
        val current = bundle ?: return false
        if (request != token || values.any {
            it.searchId != current.searchId || it.routeId != current.routeId || it.routeVersion != current.version
        }) return false
        preparationSpeech = null
        providerPreview = null
        lanePreparations = values.map { it.copy(laneNumbers = it.laneNumbers.toList()) }
        return true
    }
    fun start(value: SavedReplaySelection, enableSpeech: Boolean = true, changedRoute: Boolean = false): ReplayToken {
        stop()
        voiceEvents=0
        val snapshot=value.copy(geometry=value.geometry.toList(),guides=value.guides.toList(),
            accidentHotspotDistancesM=value.accidentHotspotDistancesM.toList())
        try {
            val t=probe.start(snapshot,source)
            deviation.start(t)
            plan=GuideProgressPlan.create(snapshot,t); matchToken=t; bundle=snapshot
            speechEnabled=enableSpeech
            changedRoutePending = changedRoute && source == ProbeSource.LIVE
            status=if(source==ProbeSource.REPLAY) "경로 미리보기를 준비하고 있어요." else "현재 위치를 기다리고 있어요."
            return controller.start(snapshot.route("auto-${source.name}-${++attempt}"),true)
        } catch (e: Exception) { stop(); throw e }
    }
    fun receive(request: ReplayToken, fix: CapturedFix, nowMs: Long, precise: Boolean = true): Boolean {
        if(request!=token || fix.capturedMs<=received) return false
        preparationSpeech = null
        providerPreview = null
        if(fix.capturedMs in 0..nowMs) received=fix.capturedMs
        val t=matchToken ?: return false
        if(deviation.confirmed) { if(source==ProbeSource.LIVE) speechEnabled=false;holdingActivePhrase=false;upcoming=null;voice?.cancel();return false }
        val matched=probe.accept(t,fix,nowMs,precise)
        if(!probe.requiresRestart) deviation.observe(t,fix,nowMs,precise,probe.distanceFromRouteM,probe.travelingOpposite,
            acquiringMemberRoute = source == ProbeSource.LIVE && probe.continuousLive && !matchedOnce)
        if(!matched || deviation.confirmed) {
            val result = probe.result
            holdingActivePhrase = source == ProbeSource.LIVE && speechEnabled && !deviation.confirmed &&
                withinMatchGrace(nowMs) && (result.ambiguousRoad || (holdingActivePhrase && result.state == "LOCKING"))
            upcoming=null; status="현재 위치를 다시 확인하고 있어요."
            if (holdingActivePhrase) {
                // A fresh fix at a crossing may match two road segments. Let only the audible phrase finish.
                voice?.discardPending(request)
                return false
            }
            if(source==ProbeSource.LIVE && matchedOnce) speechEnabled=false
            controller.location(request,fix.capturedMs,nowMs,Float.NaN,fix.mocked); voice?.cancel()
            return false
        }
        matchedOnce=true
        holdingActivePhrase=false
        lastMatchedAt=fix.capturedMs
        if(!controller.location(request,fix.capturedMs,nowMs,fix.accuracyM,fix.mocked)) return false
        val next=plan?.next(t,probe.result, skipDeparture = source == ProbeSource.LIVE)
        upcoming=next
        if(next==null) { status="다음 회전 안내가 없어요."; voice?.discardPending(request); return true }
        if(!controller.selectGuide(request,next.guideId)) return false
        status="다음 안내 지점으로 이동 중이에요."
        val guide=bundle!!.guides[next.sourceIndex]
        // Endpoints and waypoints remain visible; never announce an inferred arrival.
        if(!speechEnabled) return true
        if (announceChangedRoute(nowMs)) return true
        if (!speakTurnIfDue(request, fix, nowMs, next, guide)) speakHotspotIfDue(request)
        return true
    }
    private fun speakTurnIfDue(request: ReplayToken, fix: CapturedFix, nowMs: Long,
                               next: UpcomingGuide, guide: SavedGuide): Boolean {
        if (guide.type in setOf(100,101,1000)) return false
        val t = matchToken ?: return false
        val geometryIndex = plan?.passedGeometryIndex(t, probe.result, fix.accuracyM.toDouble())
        preparationSpeech = geometryIndex?.let {
            lanePreparationSpeech(bundle!!, guide, it, lanePreparations,
                plan?.laneProgress(t, probe.result, fix.accuracyM.toDouble(), guide.id))
        }
        providerPreview = providerLanePreview(guide.text, next.geometryRemainingM)
        val stage=when {
            next.geometryRemainingM<=nearDistance() -> "NEAR"
            // 500m is an initial replay threshold; usable lane evidence is required.
            preparationSpeech!=null && next.geometryRemainingM<=500 -> "LANE_PREPARE"
            providerPreview!=null -> "SOURCE_LANE_PREVIEW"
            next.geometryRemainingM<=advanceDistance() -> "PREPARE"
            else -> return false
        }
        // A missed stage is consumed even if TTS is initializing/muted/failed. No delayed retry.
        if(!consumed.add(next.guideId to stage)) return false
        if(stage!="NEAR" && (next.guideId to "NEAR") in consumed) return false
        if(stage!="PREPARE") consumed.add(next.guideId to "PREPARE")
        if(stage=="LANE_PREPARE" || stage=="NEAR") consumed.add(next.guideId to "SOURCE_LANE_PREVIEW")
        if(stage=="NEAR") consumed.add(next.guideId to "LANE_PREPARE")
        if(!presentationAllowed) return true
        if(voice!=null && !voice.ready) return true
        return controller.voice(request,next.guideId,stage,nowMs)
    }

    private fun speakHotspotIfDue(request: ReplayToken) {
        if (source != ProbeSource.LIVE || !presentationAllowed || voice?.ready != true) return
        val route = bundle ?: return
        if (route.accidentHotspotDistancesM.isEmpty()) return
        val length = geometryLengthM?.takeIf { it > 0 } ?: return
        val progress = probe.result.progressM ?: return
        val offset = progress / length * route.distanceM
        val lead = advanceDistance()
        val next = route.accidentHotspotDistancesM.firstOrNull {
            it >= offset && it - offset <= lead && it !in spokenHotspots
        } ?: return
        if (!voice.speakSafetyCue(request, "hotspot-$next", "잠시 후 사고 다발 구간입니다. 주의해서 지나가세요.")) return
        spokenHotspots.addAll(route.accidentHotspotDistancesM.filter { it in next..next + 120 })
        voiceEvents++
    }
    fun roadName(): String? {
        val index = plan?.passedGeometryIndex(matchToken, probe.result, 0.0) ?: return null
        return bundle?.roadNames?.entries?.firstOrNull { index in it.key }?.value
    }
    fun speedLimit(): Int? {
        val fix = probe.matchedFix ?: return null
        val progress = probe.result.progressM ?: return null
        val length = plan?.geometryLengthM?.takeIf { it > 0 } ?: return null
        return bundle?.speedLimits?.firstOrNull {
            (progress-fix.accuracyM)/length >= it.start &&
                (progress+fix.accuracyM)/length <= it.end
        }?.kmh
    }
    // Allow about five seconds for the final cue and twelve for advance preparation at road speed.
    private fun speedMps() = if (source == ProbeSource.LIVE)
        probe.matchedFix?.speedMps?.takeIf { it.isFinite() && it > 0 }?.toDouble() ?: 0.0 else 0.0
    private fun nearDistance() = (speedMps() * 5).coerceIn(50.0, 130.0)
    private fun advanceDistance() = (speedMps() * 12).coerceIn(200.0, 450.0)

    fun reserveManeuverSpeech(): Boolean {
        val next = upcoming ?: return false
        val speed = speedMps()
        if (speed <= 0 || bundle?.guides?.get(next.sourceIndex)?.type in setOf(0, 29, 100, 101, 1000)) return false
        return changedRoutePending || next.geometryRemainingM <= nearDistance() + 7 * speed ||
            ((next.guideId to "PREPARE") !in consumed && next.geometryRemainingM <= advanceDistance() + 7 * speed)
    }

    /** Keep the announcement bound to this route until speech and a fresh first maneuver are both ready. */
    fun announceChangedRoute(nowMs: Long): Boolean {
        if (!changedRoutePending || !presentationAllowed || !speechEnabled || voice?.ready != true ||
            probe.result.state != "MATCHED" || !withinMatchGrace(nowMs)) return false
        val request = token ?: return false
        val next = upcoming ?: return false
        val guide = bundle?.guides?.get(next.sourceIndex) ?: return false
        if (guide.type == 100) return false
        if (!controller.voice(request, next.guideId, "ROUTE_CHANGED", nowMs)) return false
        changedRoutePending = false
        // The announcement already gives the first action. Keep later, distinct distance cues.
        if (next.geometryRemainingM <= advanceDistance() + 4 * speedMps()) consumed.add(next.guideId to "PREPARE")
        if (next.geometryRemainingM <= nearDistance() + 3 * speedMps()) consumed.add(next.guideId to "NEAR")
        if (providerLanePreview(guide.text, next.geometryRemainingM) != null) consumed.add(next.guideId to "SOURCE_LANE_PREVIEW")
        return true
    }
    fun tick(nowMs: Long) {
        probe.tick(nowMs); controller.tick(nowMs)
        if (holdingActivePhrase && withinMatchGrace(nowMs)) return
        if(token!=null && probe.result.state!="MATCHED") { if(source==ProbeSource.LIVE && matchedOnce) speechEnabled=false;upcoming=null; voice?.cancel(); status="현재 위치를 다시 확인하고 있어요." }
    }
    /** LIVE warm-up never replays its collected frames or queues their speech. */
    fun enableSpeechAfterMatch(request: ReplayToken): Boolean {
        if(source!=ProbeSource.LIVE || request!=token || probe.result.state!="MATCHED" || deviation.confirmed) return false
        if(speechEnabled) return true
        voice?.activate(request)
        speechEnabled=true
        return true
    }
    fun stop() {
        controller.stop(); probe.stop(); deviation.stop();voice?.cancel(); plan=null; bundle=null; matchToken=null
        upcoming=null; received=-1; consumed.clear(); spokenHotspots.clear(); speechEnabled=false; matchedOnce=false;status="길안내가 종료됐어요."
        lastMatchedAt=null; holdingActivePhrase=false; changedRoutePending=false
        lanePreparations = emptyList(); preparationSpeech = null; providerPreview = null
    }
    override fun subscribe(token: ReplayToken) { subscriptionActive=true; if(speechEnabled) voice?.activate(token) }
    override fun unsubscribe() { subscriptionActive=false }
    override fun cancelVoice() { voice?.cancel() }
    override fun advanceGuide(token: ReplayToken) { voice?.discardPending(token) }
    override fun speak(token: ReplayToken, guideId: String, stage: String) {
        voiceEvents++
        voice?.speakLatest(token, guideId, stage) { currentPhrase(token, guideId, stage) }
    }

    private fun currentPhrase(token: ReplayToken, guideId: String, stage: String): String? {
        val b=bundle ?: return null
        if(!presentationAllowed || !speechEnabled || token!=this.token || token.routeId!=b.routeId || token.version!=b.version || upcoming?.guideId!=guideId) return null
        val guide = b.guides.first { it.id == guideId }
        val distance = upcoming?.geometryRemainingM ?: return null
        val direction = spokenManeuver(guide.text, distance, guide.type, brief = stage == "NEAR" || stage == "ROUTE_CHANGED")
        if (stage == "ROUTE_CHANGED") {
            val action = when {
                guide.type == 1000 -> "다음 경유지까지 안내할게요."
                guide.type != 101 -> direction
                distance < 15 -> "목적지 부근까지 안내할게요."
                else -> "안내 경로 끝까지 약 ${spokenRouteDistance(distance)} 남았어요."
            }
            return "경로가 바뀌었어요. $action"
        }
        val preparation = if (stage == "NEAR" || stage == "SOURCE_LANE_PREVIEW") null
            else preparationSpeech ?: turnPreparationSpeech(guide.type)
        val message = when {
            stage == "SOURCE_LANE_PREVIEW" -> providerPreview ?: return null
            stage == "LANE_PREPARE" && preparationSpeech == null -> return null
            preparation != null -> "${direction.trimEnd('.', '!', '?')}. $preparation"
            else -> direction
        }
        return if (source == ProbeSource.REPLAY) "경로 미리보기. $message" else message
    }
}

/** Retains the REPLAY-only entry point and its mock-location requirement. */
class ReplayAutoGuidance(voice: ReplayVoice? = null) : SavedRouteAutoGuidance(voice, ProbeSource.REPLAY)
