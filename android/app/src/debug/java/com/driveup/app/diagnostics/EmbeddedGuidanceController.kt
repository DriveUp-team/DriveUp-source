package com.driveup.app.diagnostics

import org.json.JSONArray
import org.json.JSONObject
import com.driveup.app.NativeRouteState
import com.driveup.app.GuidanceMapPosition
import com.driveup.app.MapPoint
import com.driveup.app.locationCourse
import kotlin.math.roundToInt

/** Same saved route drives UI and speech. No server session, reward or reroute calls. */
class EmbeddedGuidanceController(locations: LiveRouteLocationSource, private val voice: ReplayVoice,
    private val prepareVoice: ()->Unit, private val closeVoice: ()->Unit,
    private val muteVoice: (Boolean)->Unit, private val voiceInfo: ()->JSONObject, private val now: ()->Long) {
    private val live=LiveRouteGuidanceSession(locations,voice,now)
    private val replay=ReplayAutoGuidance(voice)
    private val player=ReplayAutoPlayer(replay,now)
    private val freshFix=RerouteFixCapture(locations,now)
    private var freshRequest: String?=null
    private var freshAt=-1L
    private var startingAt=-1L
    private var uncertainAt=-1L
    private var locationIssue="NONE"
    val needsTick: Boolean get()=active || freshFix.collecting
    val canCaptureOrigin: Boolean get()=!needsTick && !cleanupPending && rerouteRequest==null
    fun owns(value: String): Boolean = value==owner && bundle!=null
    fun requireIdentity(value: String,payload: JSONObject) {
        require(owns(value))
        if(payload.has("route_version")) require(payload.getLong("route_version")==bundle!!.version &&
            payload.getString("search_id")==bundle!!.searchId && payload.getString("route_id")==bundle!!.routeId)
    }
    private var owner: String?=null
    private var bundle: SavedReplaySelection?=null
    private var revision=0L
    private var lastClient=0L
    private var servicePulse: Long?=null
    /** Only the promoted native service renews this lease; JS cannot disable the watchdog. */
    fun renewServiceLease(value: String) { require(owns(value) && (active || requiresNewRoute) && mode=="LIVE");servicePulse=now() }
    fun releaseServiceLease() { servicePulse=null }
    fun observe(): JSONObject = snapshot()
    private fun clientExpired(time: Long): Boolean {
        val pulse=servicePulse
        val foregroundLease = if (memberGate) 15000L else 5000L
        return if(pulse!=null) time<pulse || time-pulse>2500 else time<lastClient || time-lastClient>foregroundLease
    }
    private var mode="NONE"
    var active=false; private set
    private var state="STOPPED"
    private var requiresNewRoute=false
    val rerouteRequired: Boolean get()=requiresNewRoute && mode=="LIVE"
    private var presentationAllowed=true
    private var memberGate=false
    private var memberMatched=false
    private var hasConfirmedMemberTrip = false
    private var matchFailures=0
    private var rejectedMatches=0
    fun requireMemberMatch() { memberGate=true;memberMatched=false;live.guidance.probe.continuousLive=true }
    fun approveMemberMatch(version: Long) {
        require(active && bundle?.version == version)
        memberMatched = true
        hasConfirmedMemberTrip = true
    }
    fun memberMatchFix(): JSONObject? {
        if(!memberGate || memberMatched || !active || mode!="LIVE" || current.probe.result.state!="MATCHED") return null
        val fix=current.probe.matchedFix ?: return null
        val age=now()-fix.capturedMs
        if(age !in 0L..5000L || fix.mocked || fix.accuracyM<=0) return null
        return JSONObject().put("latitude",fix.latitude).put("longitude",fix.longitude).put("accuracy_m",fix.accuracyM.toDouble()).put("observed_at_ms",System.currentTimeMillis()-age)
    }
    fun presentation(allowed: Boolean) {presentationAllowed=allowed;live.guidance.presentation(allowed);replay.presentation(allowed)}
    private var rerouteFix: CapturedFix?=null
    private var rerouteRequest: String?=null
    private var rerouteAt=-1L
    private var loadedAttemptId: String? = null
    private var announceNextStart = false
    private var storedVersion=1L
    private val arrival=RouteArrivalGate()
    private var arrivalFix: CapturedFix? = null
    var onMemberSample: ((Long, JSONObject) -> Unit)? = null
    var onMemberArrival: ((Long, JSONArray) -> Unit)? = null
    var announceArrival: (ReplayToken, String) -> Unit = { token, text -> voice.speak(token, "destination", "ARRIVAL", text) }
    private val displayOverspeed = SustainedOverspeed()
    init { live.onFix = { fix ->
        val observation = speedObservation()
        if (observation == null) displayOverspeed.reset()
        else displayOverspeed.due(observation.first, observation.second)
        val version = bundle?.version
        if (memberGate && memberMatched && active && mode == "LIVE" && version != null)
            onMemberSample?.let { observe -> passageSample(fix)?.let { observe(version, it) } }
        checkArrival(fix)
    } }

    private fun passageSample(fix: CapturedFix): JSONObject? {
        val age = now() - fix.capturedMs
        if (fix.mocked || age !in 0L..10000L || !fix.accuracyM.isFinite() || fix.accuracyM <= 0 ||
            fix.latitude !in -90.0..90.0 || fix.longitude !in -180.0..180.0) return null
        return JSONObject().put("latitude", fix.latitude).put("longitude", fix.longitude)
            .put("accuracy_m", fix.accuracyM.toDouble()).put("observed_at_ms", System.currentTimeMillis() - age)
            .apply {
                fix.speedMps?.takeIf { it.isFinite() && it >= 0 }?.let { put("speed_mps", it.toDouble()) }
                fix.speedAccuracyMps?.takeIf { it.isFinite() && it >= 0 }?.let { put("speed_accuracy_mps", it.toDouble()) }
            }
    }
    fun recentArrivalEvidence(): JSONArray? {
        val time = now()
        val fix = arrivalFix ?: return null
        if (state != "ARRIVAL_ESTIMATED" || !ProbeGate.fresh(time-fix.capturedMs, fix.accuracyM)) return null
        val wall = System.currentTimeMillis()
        return JSONArray().put(JSONObject()
            .put("latitude", fix.latitude).put("longitude", fix.longitude)
            .put("accuracy_m", fix.accuracyM.toDouble())
            .put("observed_at_ms", wall-(time-fix.capturedMs)))
    }
    private fun checkArrival(fix: CapturedFix?): Boolean {
        if (!active || startingAt >= 0 || mode != "LIVE" || (memberGate && !memberMatched) ||
            fix == null || !arrival.observe(current.probe.token, fix, now())) return false
        arrivalFix = fix
        val arrivalToken = current.token
        val audible = !voiceInfo().optBoolean("muted")
        halt()
        if (audible && arrivalToken != null) runCatching { announceArrival(arrivalToken, ARRIVAL_MESSAGE) }
        state = "ARRIVAL_ESTIMATED"
        completionKind = "ARRIVAL_ESTIMATE"
        detail = ARRIVAL_MESSAGE
        if (memberGate) recentArrivalEvidence()?.let { onMemberArrival?.invoke(requireNotNull(bundle).version, it) }
        return true
    }
    private var destination: MapPoint?=null
    private var completionKind: String?=null
    private var stopFailed=false
    val cleanupPending: Boolean get()=(!active && live.ownsSubscription) || (!freshFix.collecting && freshFix.ownsSubscription) || stopFailed || voiceInfo().optBoolean("cleanup_pending",false)
    private val terminal: Boolean get()=state in setOf("ARRIVAL_ESTIMATED","REPLAY_FINISHED")
    private var detail="안내 준비 전"
    private val current: SavedRouteAutoGuidance get()=if(mode=="LIVE") live.guidance else replay
    fun mapPosition(): GuidanceMapPosition? {
        val b=bundle ?: return null
        val fix=current.probe.matchedFix ?: return null
        if(!active || state!="RUNNING" || cleanupPending || current.probe.result.state!="MATCHED") return null
        val time=now()
        if(time<fix.capturedMs || time-fix.capturedMs>5000) return null
        return GuidanceMapPosition(requireNotNull(owner),b.routeId,b.version,mode,MapPoint(fix.latitude,fix.longitude),fix.capturedMs,
            if (mode == "LIVE") com.driveup.app.locationCourse(fix.speedMps, fix.accuracyM, fix.bearingDegrees) else current.probe.result.heading,
            current.probe.result.progressM?.let {progress -> current.geometryLengthM?.takeIf {it>0}?.let {(progress/it).coerceIn(0.0,1.0)} },
            routeHeading = current.probe.result.heading,
            upcomingTurn = if (mode == "LIVE" && presentationAllowed) current.upcoming?.turnPoint(b) else null)
    }
    private var lastMapPosition: GuidanceMapPosition? = null
    private fun latestVehicleFix(): CapturedFix? = when {
        !live.precise() || !live.enabled() -> null
        active && mode == "LIVE" -> live.latestSpeedFix
        requiresNewRoute && freshFix.collecting -> freshFix.acceptedFixes.lastOrNull()
        requiresNewRoute -> rerouteFix
        else -> null
    }
    fun reserveManeuverSpeech(): Boolean = current.reserveManeuverSpeech()
    fun speedObservation(): Pair<Int,CapturedFix>? {
        if (!active || mode != "LIVE" || state != "RUNNING" || !presentationAllowed ||
            current.probe.result.state != "MATCHED") return null
        val limit = current.speedLimit() ?: return null
        val fix = current.probe.matchedFix ?: return null
        if (live.latestSpeedFix?.capturedMs != fix.capturedMs ||
            !ProbeGate.fresh(now() - fix.capturedMs, fix.accuracyM)) return null
        return limit to fix
    }

    fun displayPosition(): GuidanceMapPosition? {
        if ((mode == "LIVE" || lastMapPosition?.source == "LIVE") && (!live.precise() || !live.enabled())) {
            lastMapPosition = null
            return null
        }
        val currentPosition = if (presentationAllowed || mode != "LIVE") mapPosition() else null
        if (currentPosition != null) {
            lastMapPosition = currentPosition
            return currentPosition
        }
        if (!cleanupPending && ((mode == "LIVE" && (active || requiresNewRoute)) || (state == "READY" && lastMapPosition != null))) {
            val route = bundle ?: return null
            val previous = lastMapPosition?.takeIf {
                it.source == "LIVE" && it.owner == owner && it.routeId == route.routeId && it.version == route.version
            }
            val fix = latestVehicleFix()
            if (fix != null && now() - fix.capturedMs in 0..5000 && fix.capturedMs >= (previous?.capturedMs ?: -1)) {
                // Map-only GPS never authorizes a maneuver or advances either route's progress.
                return GuidanceMapPosition(requireNotNull(owner), route.routeId, route.version, "LIVE",
                    MapPoint(fix.latitude, fix.longitude), fix.capturedMs,
                    locationCourse(fix.speedMps, fix.accuracyM, fix.bearingDegrees)).also { lastMapPosition = it }
            }
            return previous?.copy(lastKnown = true, progress = null, routeHeading = null, upcomingTurn = null)
        }
        lastMapPosition = null
        return null
    }

    fun matchesPosition(value: GuidanceMapPosition) = value == displayPosition()

    fun failMemberMatch(transient: Boolean = false): Long {
        if (!active || !memberGate || memberMatched) return 0L
        matchFailures = (matchFailures + 1).coerceAtMost(4)
        val backoff = (2000L shl (matchFailures - 1)).coerceAtMost(15000L)
        // Once the trip is confirmed, a server response cannot invalidate a fresh local route match.
        if (hasConfirmedMemberTrip) return backoff
        rejectedMatches = if (transient) 0 else rejectedMatches + 1
        if (rejectedMatches < 3) {
            detail = "현재 위치를 확인했어요. 서버에 다시 연결하고 있어요."
            return if (transient) backoff else 2000L
        }
        halt()
        state="FAILED";locationIssue="NONE"
        detail = "안내 서버와 연결하지 못했어요. 연결이 돌아오면 안내를 다시 시작해 주세요."
        return 0L
    }
    fun matchesMap(value: String, map: NativeRouteState): Boolean {
        val b=bundle ?: return false
        return value==owner && map.owner==owner && map.source=="REAL" && map.selectedRouteId==b.routeId &&
            map.routes.size==1 && map.routes[0].id==b.routeId &&
            map.routes[0].geometry.map { SavedGeometryPoint(it.longitude,it.latitude) }==b.geometry
    }
    fun load(value: String, raw: JSONObject): JSONObject {
        pause()
        check(!cleanupPending) { "기존 안내의 자원 정리를 먼저 완료해 주세요." }
        lastMapPosition = null
        require(value.matches(Regex("[a-zA-Z0-9-]{1,80}")))
        val saved=SavedReplaySelection.parse(raw.toString())
        // Fail before any subscription or speech if the saved anchor plan cannot be built.
        GuideProgressPlan.create(saved,MatchToken(1,saved.searchId,saved.routeId,saved.version,ProbeSource.REPLAY))
        destination=raw.optJSONObject("request_snapshot")?.optJSONObject("destination")?.let { NativeRouteState.point(it) }
        completionKind=null
        arrivalFix=null
        locationIssue="NONE"
        memberMatched=false
        val nextAttempt = raw.optString("navigation_attempt_id").takeIf { it.isNotBlank() && it != "null" }
        val previousVersion = bundle?.version
        val sameAttempt = value == owner && nextAttempt != null && nextAttempt == loadedAttemptId
        hasConfirmedMemberTrip = sameAttempt && hasConfirmedMemberTrip
        announceNextStart = sameAttempt && previousVersion != null &&
            (saved.version > previousVersion || saved.version == previousVersion && announceNextStart)
        loadedAttemptId = nextAttempt
        owner=value;bundle=saved;requiresNewRoute=false;rerouteFix=null;rerouteRequest=null;rerouteAt=-1;freshAt=-1;storedVersion=saved.version;lastClient=now();mode="NONE";state="READY";detail="선택 경로를 지도에 연결하고 있어요."
        return selection()
    }
    fun selection(): JSONObject {
        val saved=requireNotNull(bundle)
        val result = snapshot().put("geometry",JSONArray().also { array -> saved.geometry.forEach {
            array.put(JSONObject().put("latitude",it.latitude).put("longitude",it.longitude))
        }}).put("distance_m",saved.distanceM).put("duration_sec",saved.durationSec)
            .put("destination",destination?.let { JSONObject().put("latitude",it.latitude).put("longitude",it.longitude) } ?: JSONObject.NULL)
            .put("received_at",saved.receivedAt ?: JSONObject.NULL)
        saved.traffic?.let { spans ->
            result.put("traffic_segments", JSONArray(spans.map { it.toJson() }))
        }
        return result
    }
    fun command(value: String, action: String, payload: JSONObject): JSONObject {
        require(value==owner && bundle!=null)
        if(action in setOf("start","stop","mute","cleanup") && payload.has("route_version")) {
            require(payload.getLong("route_version")==bundle!!.version && payload.getString("search_id")==bundle!!.searchId && payload.getString("route_id")==bundle!!.routeId)
        }
        tick()
        lastClient=now()
        when(action) {
            "status" -> Unit
            "start" -> {
                if(requiresNewRoute || terminal || cleanupPending) return snapshot()
                val source=payload.getString("source")
                require(source=="LIVE" || source=="REPLAY")
                if(active && mode==source) return snapshot()
                halt();memberMatched=false;matchFailures=0;rejectedMatches=0;mode=source;completionKind=null;locationIssue="NONE"
                if (payload.has("muted")) {
                    require(payload.get("muted") is Boolean)
                    muteVoice(payload.getBoolean("muted"))
                }
                if(cleanupPending) { state="FAILED";detail="길안내가 완전히 종료되지 않았어요." }
                else if(source=="LIVE" && !live.precise()) {
                    state="PERMISSION_REQUIRED";detail="정확한 위치 권한을 허용한 뒤 다시 시작해 주세요"
                } else if(source=="LIVE" && !live.enabled()) {
                    state="FAILED";detail="GPS 위치 사용이 꺼져 있어요. 기기 위치 설정을 확인한 뒤 다시 시작해 주세요."
                } else {
                    try {
                        if(source=="LIVE") {
                            live.start(bundle!!, withSpeech=false, changedRoute=announceNextStart)
                            if (live.ownsSubscription) announceNextStart=false
                        } else {prepareVoice();player.start(bundle!!)}
                        current.probe.token?.let { arrival.start(it,destination) };completionKind=null
                        active=if(source=="LIVE") live.guidance.token!=null else player.running
                        startingAt=if(active && source=="LIVE") now() else -1L
                        state=if(!active) "FAILED" else if(source=="LIVE") "STARTING" else "RUNNING"
                        detail=if(!active) "길안내를 시작하지 못했어요. 다시 시작해 주세요." else if(source=="LIVE") "현재 위치를 확인하고 있어요." else "저장된 경로를 미리 보고 있어요."
                        if(!active) halt()
                    } catch (_: RuntimeException) { halt();state="FAILED";detail="안내 준비 실패" }
                }
            }
            "stop" -> pause()
            "cleanup" -> { require(!active);pause() }
            "mute" -> { require(payload.get("muted") is Boolean);muteVoice(payload.getBoolean("muted")) }
            "close" -> { dispose();return JSONObject().put("closed",!cleanupPending).put("cleanup_pending",cleanupPending) }
            else -> error("Unknown guidance action")
        }
        if(active && cleanupPending) pause()
        return snapshot()
    }
    fun tick() {
        if(requiresNewRoute && servicePulse!=null && clientExpired(now())) {pause();return}
        if(freshFix.collecting) {
            val time=now()
            if(cleanupPending || clientExpired(time)) pause() else freshFix.tick()
            return
        }
        if(!active) return
        if(cleanupPending) { pause();return }
        val time=now()
        if(clientExpired(time)) { pause();detail="길안내 연결이 끊겼어요. 다시 시작해 주세요.";return }
        if(mode=="LIVE") {
            if(!live.precise()) {stopForLocation("PERMISSION_REQUIRED","정확한 위치 권한이 없어 안내와 수신을 중지했어요. 권한을 확인한 뒤 직접 다시 시작해 주세요.");return}
            if(!live.enabled()) {stopForLocation("GPS_DISABLED","GPS 위치 사용이 꺼져 안내와 수신을 중지했어요. 설정을 확인한 뒤 직접 다시 시작해 주세요.");return}
        }
        if(mode=="LIVE") live.tick() else player.tick()
        if(mode=="LIVE" && live.guidance.token==null) {stopForLocation("SOURCE_UNAVAILABLE","위치 수신이 중지됐어요. 위치 상태를 확인한 뒤 직접 다시 시작해 주세요.");return}
        if(current.deviationConfirmed) {
            rerouteFix=current.deviationFix
            requiresNewRoute=true
            halt();state="REROUTE_REQUIRED";detail="경로를 벗어났어요. 현재 위치에서 새 경로를 찾고 있어요."
            return
        }
        if(mode=="LIVE" && current.probe.requiresRestart) {stopForLocation("POSITION_EXPIRED","위치 정보가 만료돼 안내와 수신을 중지했어요. 선택 경로의 출발 구간을 확인한 뒤 직접 다시 시작해 주세요.");return}
        if(startingAt>=0) {
            if(live.guidance.token==null) {val reason=live.status;pause();detail=reason;return}
            if(!memberGate && (startingAt<0 || time<startingAt || time-startingAt>=15000)) {
                val matched = current.probe.result
                val outsideStart = matched.reason.startsWith("출발 구간 불일치") ||
                    matched.reason.startsWith("선택 경로에서 벗어남")
                halt();state="FAILED";completionKind=null
                locationIssue=if(outsideStart) "START_MISMATCH" else "POSITION_UNCERTAIN"
                detail = when {
                    outsideStart ->
                        "출발지와 현재 위치가 다릅니다"
                    else ->
                        "15초 안에 정확한 GPS 위치를 확인하지 못했어요. 위치 설정을 확인하고 다시 시작해 주세요."
                }
                return
            }
            if(live.guidance.probe.result.state!="MATCHED") {
                if(memberGate && time-startingAt>=15000) {
                    state="LOCATION_UNCERTAIN";locationIssue="POSITION_UNCERTAIN"
                    detail=if(live.latestMapFix?.let { time-it.capturedMs in 0..5000 } == true)
                        "도로와 진행 방향을 확인하고 있어요. 위치가 확인되면 안내를 시작해요."
                    else "정확한 GPS 신호를 기다리고 있어요. 신호가 돌아오면 안내를 시작해요."
                }
                return
            }
            if(memberGate && !memberMatched && !hasConfirmedMemberTrip) {
                state="STARTING";locationIssue="NONE"
                if(matchFailures==0) detail="주행 중인 도로를 찾았어요. 안내 서버에 연결하고 있어요."
                return
            }
            try {
                prepareVoice()
                check(!cleanupPending && live.enableSpeechAfterMatch())
                startingAt=-1L;state="RUNNING"
                if (checkArrival(live.latestSpeedFix)) return
                detail="현재 위치를 확인했어요. 길안내를 시작합니다."
            } catch(_: RuntimeException) {
                halt();state="FAILED";completionKind=null;detail="길안내를 시작하지 못했어요. 다시 시작해 주세요."
                return
            }
        }
        if(mode=="LIVE" && state in setOf("RUNNING","LOCATION_UNCERTAIN")) {
            if(current.probe.result.state!="MATCHED") {
                if(state!="LOCATION_UNCERTAIN") uncertainAt=time
                state="LOCATION_UNCERTAIN";locationIssue="POSITION_UNCERTAIN"
                detail="위치와 이동 방향을 확인하면 길안내를 이어갈게요."
                if(!memberGate && (uncertainAt<0 || time<uncertainAt || time-uncertainAt>=15000)) {
                    stopForLocation("POSITION_UNCERTAIN","위치를 다시 확인하지 못해 안내와 수신을 중지했어요. 선택 경로를 확인한 뒤 직접 다시 시작해 주세요.")
                }
                return
            }
            if(!live.speechEnabled) {
                try {check(live.enableSpeechAfterMatch())}
                catch(_: RuntimeException) {stopForLocation("SOURCE_UNAVAILABLE","음성 안내를 다시 준비하지 못해 수신을 중지했어요. 직접 다시 시작해 주세요.");return}
            }
            uncertainAt=-1L;state="RUNNING";locationIssue="NONE"
            live.guidance.announceChangedRoute(time)
        }
        if(mode=="REPLAY" && player.completed) {
            halt();state="REPLAY_FINISHED";completionKind="REPLAY"
            detail="저장 경로 재생이 끝났어요. 실제 도착·완료·보상 기록이 아니에요."
            return
        }
        if((mode=="LIVE" && live.guidance.token==null) || (mode=="REPLAY" && !player.running)) {
            pause();detail=if(mode=="REPLAY") "경로 미리보기가 끝났어요." else "위치 수신이 중단됐어요."
        }
    }
    private fun halt() {
        displayOverspeed.reset()
        servicePulse=null;active=false;startingAt=-1L;uncertainAt=-1L;arrival.stop();stopFailed=false;freshRequest=null
        try { freshFix.stop() } catch (_: RuntimeException) { stopFailed=true }
        try { player.stop() } catch (_: RuntimeException) { stopFailed=true }
        try { live.stop() } catch (_: RuntimeException) { stopFailed=true }
        try { closeVoice() } catch (_: RuntimeException) { stopFailed=true }
    }
    fun pause() { val preserve=terminal;halt();lastMapPosition=null;locationIssue="NONE";rerouteRequest=null;rerouteFix=null;if(requiresNewRoute) {state="REROUTE_REQUIRED";detail="경로를 다시 확인해야 해요."} else if(!preserve) { state="STOPPED";completionKind="ABORTED";detail="길안내가 종료됐어요." } }
    private fun stopForLocation(issue: String, message: String) {pause();locationIssue=issue;detail=message}
    private fun retryAfterMs(): Long? {
        if(!requiresNewRoute || mode!="LIVE") return null
        val last=maxOf(rerouteAt,freshAt);val time=now()
        return if(last<0) 0 else if(time<last) 10000 else (10000-(time-last)).coerceAtLeast(0)
    }
    /** Capture new native fixes before retrying; cancelled requests cannot adopt a later owner/version. */
    fun refreshReroute(value: String,requestId: String,payload: JSONObject,done: (JSONObject?)->Unit) {
        require(value==owner && requiresNewRoute && state=="REROUTE_REQUIRED" && mode=="LIVE" && !cleanupPending)
        val b=requireNotNull(bundle)
        require(payload.getString("search_id")==b.searchId && payload.getString("route_id")==b.routeId && payload.getLong("route_version")==b.version)
        require(requestId.matches(Regex("[a-zA-Z0-9-]{1,80}")) && retryAfterMs()==0L && freshRequest==null)
        if (freshFix.collecting) freshFix.stop()
        check(!freshFix.ownsSubscription)
        lastClient=now();freshAt=now();freshRequest=requestId;rerouteRequest=null;rerouteFix=null
        state="REROUTE_LOCATING";detail="새 경로를 찾기 위해 현재 위치를 확인하고 있어요."
        freshFix.start(trackWhileRouting = memberGate) {fix ->
            val current=value==owner && freshRequest==requestId && bundle===b && requiresNewRoute
            if(current) {
                freshRequest=null;state="REROUTE_REQUIRED"
                detail="현재 위치를 확인하지 못했어요. 다시 시도해 주세요."
                rerouteFix=fix
            }
            val body=try {if(current && fix!=null && !cleanupPending) beginReroute(value,requestId) else null} catch (_: RuntimeException) {null}
            done(body)
        }
    }
    fun cancelRefresh(value: String,requestId: String) {if(value==owner && freshRequest==requestId) pause()}
    /** Private native -> server body. Never return this object to JavaScript or logs. */
    fun beginReroute(value: String, requestId: String): JSONObject {
        require(value==owner && requiresNewRoute && state=="REROUTE_REQUIRED" && !cleanupPending)
        if(mode=="LIVE") require(live.precise())
        require(requestId.matches(Regex("[a-zA-Z0-9-]{1,80}")))
        val b=requireNotNull(bundle);val fix=requireNotNull(rerouteFix);val time=now()
        require(time>=fix.capturedMs && ProbeGate.fresh(time-fix.capturedMs,fix.accuracyM))
        require(rerouteRequest==null && (rerouteAt<0 || time-rerouteAt>=10000))
        rerouteRequest=requestId;rerouteAt=time
        detail="새 경로를 찾고 있어요."
        return JSONObject().put("owner",value).put("request_id",requestId).put("search_id",b.searchId)
            .put("route_id",b.routeId).put("route_version",b.version).put("stored_route_version",storedVersion)
            .put("origin",JSONObject().put("latitude",fix.latitude).put("longitude",fix.longitude))
            .put("fix",JSONObject().put("latitude",fix.latitude).put("longitude",fix.longitude).put("accuracy_m",fix.accuracyM.toDouble()).put("observed_at_ms",System.currentTimeMillis()-(time-fix.capturedMs)))
            .apply {
                if (memberGate && mode == "LIVE") {
                    locationCourse(fix.speedMps, fix.accuracyM, fix.bearingDegrees)?.let {
                        put("course_deg", it.roundToInt() % 360)
                    }
                }
            }
    }
    fun failReroute(value: String, requestId: String) {
        if (value != owner || requestId != rerouteRequest || !requiresNewRoute) return
        rerouteRequest = null
        detail = "새 경로가 지연되고 있어요. 현재 위치에서 다시 찾을게요."
    }
    fun completeReroute(value: String, requestId: String, response: JSONObject): JSONObject {
        val old=requireNotNull(bundle)
        require(value==owner && requestId==rerouteRequest && requiresNewRoute && !cleanupPending)
        require(response.getString("owner")==value && response.getString("request_id")==requestId &&
            response.getString("base_search_id")==old.searchId && response.getString("base_route_id")==old.routeId &&
            response.getLong("base_route_version")==old.version)
        val raw=JSONObject(response.getJSONObject("bundle").toString())
        require(raw.getLong("route_version")==1L && old.version<999999 && raw.getString("search_id")!=old.searchId)
        // Validate the complete stored bundle before assigning the next app navigation version.
        val saved=SavedReplaySelection.parse(raw.toString())
        if(destination!=null) require(raw.optJSONObject("request_snapshot")?.optJSONObject("destination")?.let { NativeRouteState.point(it) }==destination)
        GuideProgressPlan.create(saved,MatchToken(1,saved.searchId,saved.routeId,saved.version,ProbeSource.REPLAY))
        raw.put("route_version",old.version+1)
        val vehicle = displayPosition()?.takeIf { it.source == "LIVE" }
        val result=load(value,raw)
        lastMapPosition = vehicle?.copy(routeId = saved.routeId, version = old.version + 1,
            progress = null, routeHeading = null, lastKnown = true, upcomingTurn = null)
        announceNextStart=true
        storedVersion=1
        return result
    }
    fun dispose() { pause();if(!cleanupPending) { owner=null;bundle=null;arrivalFix=null;mode="NONE";hasConfirmedMemberTrip=false } }
    private fun snapshot(): JSONObject {
        val b=requireNotNull(bundle)
        val confirmed=active && state=="RUNNING" && presentationAllowed
        val next=if(confirmed) current.upcoming else null
        val match=current.probe.result
        val progress=if(confirmed && match.state=="MATCHED") match.progressM else null
        val speedFix = latestVehicleFix()?.takeIf { mode=="LIVE" &&
            !cleanupPending && now() - it.capturedMs in 0L until 4000L }
        val speedKmh = speedFix?.speedMps?.takeIf { it.isFinite() && it>=0 &&
            (speedFix.speedAccuracyMps == null || speedFix.speedAccuracyMps in 0f..3f) }
            ?.let { (it.toDouble()*3.6).roundToInt() }
        val speedValidUntil = speedFix?.let { System.currentTimeMillis() + 4000L - (now() - it.capturedMs) }
        val postedLimit = if (speedFix != null) speedObservation()?.first else null
        val length=current.geometryLengthM
        val precise=live.precise();val gps=live.enabled()
        val issue=when {
            cleanupPending -> "RESOURCES_PENDING"
            mode!="LIVE" || terminal || requiresNewRoute -> "NONE"
            !precise -> "PERMISSION_REQUIRED"
            !gps -> "GPS_DISABLED"
            else -> locationIssue
        }
        val recovery=when(issue) {
            "PERMISSION_REQUIRED" -> "APP_SETTINGS"
            "GPS_DISABLED" -> "DEVICE_SETTINGS"
            "POSITION_UNCERTAIN" -> if(active && state=="LOCATION_UNCERTAIN") "WAIT" else "RESTART"
            "POSITION_EXPIRED", "SOURCE_UNAVAILABLE", "START_MISMATCH" -> "RESTART"
            else -> "NONE"
        }
        return JSONObject().put("owner",owner).put("search_id",b.searchId).put("route_id",b.routeId)
            .put("route_version",b.version).put("revision",++revision).put("source",mode)
            .put("cleanup_pending",cleanupPending)
            .put("gps_enabled",gps).put("location_issue",issue).put("location_recovery",recovery)
            .put("reroute_retry_after_ms",retryAfterMs() ?: JSONObject.NULL)
            .put("state",state).put("detail",if(cleanupPending) "길안내가 완전히 종료되지 않았어요. 안내 종료를 다시 시도해 주세요." else if(!active || state in setOf("STARTING","LOCATION_UNCERTAIN")) detail else when(match.state) {
                "MATCHED" -> "선택한 경로에서 위치를 확인했어요."
                "UNCERTAIN" -> "위치나 진행 방향을 확인하지 못해 안내를 보류했어요."
                else -> "안내를 위해 위치를 확인하고 있어요."
            })
            .put("completion_kind",completionKind ?: JSONObject.NULL)
            .put("current_speed_kmh", speedKmh ?: JSONObject.NULL)
            .put("overspeed", postedLimit != null && speedKmh != null && displayOverspeed.sustained(postedLimit, now()))
            .put("speed_valid_until_ms", speedValidUntil ?: JSONObject.NULL)
            .put("match",if(state=="STARTING") "LOCKING" else if(state=="LOCATION_UNCERTAIN") "UNCERTAIN" else if(active) match.state else "STOPPED").put("precise_permission",precise)
            .put("next",next?.let {
                val type = b.guides[it.sourceIndex].type
                JSONObject().put("id",it.guideId).put("text",it.text).put("type",type).put("distance_m",it.geometryRemainingM).apply {
                    if (mode == "LIVE" && type == 101 && it.geometryRemainingM <= 150)
                        destinationDistance(speedFix, destination, now())?.let { distance -> put("destination_distance_m", distance) }
                }
            } ?: JSONObject.NULL)
            .put("remaining_geometry_m",if(progress!=null && length!=null) (length-progress).coerceAtLeast(0.0) else JSONObject.NULL)
            .put("remaining_saved_sec",if(progress!=null) current.remainingSavedSeconds ?:
                (if (mode=="LIVE" && length!=null && length>0 && b.durationSec>0)
                    b.durationSec*(1-progress/length).coerceIn(0.0,1.0) else JSONObject.NULL) else JSONObject.NULL)
            .put("current_road", if (confirmed && match.state=="MATCHED") current.roadName() ?: JSONObject.NULL else JSONObject.NULL)
            .put("current_position_label", if (progress!=null && mode=="LIVE" && current.roadName()==null)
                current.probe.matchedFix?.let { java.lang.String.format(java.util.Locale.ROOT, "%.3f°, %.3f°", it.latitude, it.longitude) }
                    ?: JSONObject.NULL else JSONObject.NULL)
            .put("speed_limit_kmh", postedLimit ?: JSONObject.NULL)
            .put("voice",voiceInfo()).put("voice_events",current.voiceEvents)
    }
}
