package com.driveup.app.diagnostics

import org.junit.Assert.*
import org.junit.Test

/** Synthetic lane facts and positions only; no SDK, GPS or provider calls. */
class LanePreparationTest {
    private val scale = 6371008.8 * Math.PI / 180
    private fun bundle(version: Long = 1): SavedReplaySelection {
        val points = (0..7).map { SavedGeometryPoint(127.0, 37.0 + it * 100 / scale) }
        return SavedReplaySelection("search", "route", version, "2026-11-26", points, listOf(
            SavedGuide("start", 0, 100, "출발지", 127.0, points[0].latitude, 0.0, 0),
            SavedGuide("turn", 1, 1, "좌회전", 127.0, points[6].latitude, 600.0, 6),
            SavedGuide("end", 2, 101, "목적지", 127.0, points[7].latitude, 700.0, 7),
        ), 700.0, 70.0)
    }
    private fun evidence() = ConfirmedLanePreparation(
        "search", "route", 1, "turn", "시험교차로", listOf(2, 1, 2), 0, 0,
    )
    private class Voice : ReplayVoice {
        override var ready = true
        val lines = mutableListOf<Pair<String, String>>()
        var cancellations = 0
        override fun activate(token: ReplayToken) = Unit
        override fun cancel() { cancellations++ }
        override fun speak(token: ReplayToken, guideId: String, stage: String, text: String): Boolean {
            lines.add(stage to text)
            return true
        }
    }
    private inner class Replay(val guidance: ReplayAutoGuidance, value: SavedReplaySelection = bundle()) {
        var now = 0L
        val token = guidance.start(value)
        fun fix(meters: Double, accuracy: Float = 1f) {
            now += 1000
            guidance.receive(token, CapturedFix(
                37.0 + meters / (6371008.8 * Math.PI / 180), 127.0,
                now, accuracy, 0f, null, true,
            ), now)
        }
    }
    private fun acquire(replay: Replay) {
        replay.fix(0.0); replay.fix(0.0); replay.fix(1.0)
    }
    @Test fun sameClockTextDistinguishesRoadFromRoundabout() {
        assertEquals("약 40미터 앞, 직진하세요.", spokenManeuver("12시 방향", 38.0, 29))
        assertEquals("약 40미터 앞, 회전교차로에서 12시 방향으로 나가세요.",
            spokenManeuver("독립기념관IC 방면으로 12시 방향", 38.0, 81, brief = true))
    }
    @Test fun junctionMarkerUsesOnlyTheImminentTurnVertex() {
        val route = bundle()
        val turn = UpcomingGuide("turn", 1, "좌회전", 350.0)
        val point = requireNotNull(turn.turnPoint(route))
        assertEquals(route.geometry[6].latitude, point.latitude, 0.0)
        assertEquals(route.geometry[6].longitude, point.longitude, 0.0)
        assertNull(turn.copy(geometryRemainingM = 351.0).turnPoint(route))
        assertNull(turn.copy(guideId = "previous-route-turn").turnPoint(route))
        for (type in listOf(0,29,100,101,1000)) {
            val guides = route.guides.map { if (it.id == "turn") it.copy(type = type) else it }
            assertNull(turn.turnPoint(route.copy(guides = guides)))
        }
    }
    @Test fun routeChangeSpeaksOneFreshFirstActionAndAllowsSeparateLaterNearCue() {
        val voice = Voice()
        val guidance = SavedRouteAutoGuidance(voice, ProbeSource.LIVE)
        val token = guidance.start(bundle(2), enableSpeech = false, changedRoute = true)
        var time = 0L
        fun fix(m: Double) {
            time += 1000
            guidance.receive(token, CapturedFix(37.0+m/scale,127.0,time,1f,20f,0f,false),time)
        }
        fix(0.0);fix(0.0);fix(1.0)
        assertTrue(voice.lines.isEmpty())
        assertTrue(guidance.enableSpeechAfterMatch(token))
        assertTrue(guidance.announceChangedRoute(time))
        assertFalse(guidance.announceChangedRoute(time))
        assertTrue(voice.lines.single().second.startsWith("경로가 바뀌었어요. 약 600미터"))
        assertFalse(guidance.reserveManeuverSpeech())
        for (m in 21..561 step 20) fix(m.toDouble())
        assertEquals(listOf("ROUTE_CHANGED", "PREPARE", "NEAR"), voice.lines.map { it.first })
        assertTrue(guidance.reserveManeuverSpeech())
        guidance.stop()
    }
    @Test fun preparesFromRouteTypeWithoutLaneDataOrNumberedLaneOrder() {
        for ((type, preparation) in listOf(
            1 to "좌회전 차로를 확인해 주세요.",
            2 to "우회전 차로를 확인해 주세요.",
            3 to "유턴 가능 차로를 확인하고 준비해 주세요.",
            0 to null,
        )) {
            val b = bundle().let { selection -> selection.copy(guides = selection.guides.map {
                if (it.id == "turn") it.copy(type = type, text = "공급자 원문") else it
            }) }
            val voice = Voice(); val g = ReplayAutoGuidance(voice); val r = Replay(g, b)
            acquire(r)
            for (m in 21..581 step 20) r.fix(m.toDouble())
            assertEquals(listOf("PREPARE", "NEAR"), voice.lines.map { it.first })
            if (preparation != null) {
                assertTrue(voice.lines[0].second.contains(preparation))
                assertFalse(voice.lines[1].second.contains(preparation))
            } else {
                assertTrue(voice.lines.all { it.second.endsWith("미터 앞, 공급자 원문") || it.second.endsWith("잠시 후, 공급자 원문") })
            }
            assertFalse(Regex("[0-9]+차로|차로 변경 후").containsMatchIn(voice.lines.joinToString { it.second }))
            g.stop(); assertFalse(g.subscriptionActive)
        }
    }
    @Test fun liveGuidancePreparesOnlyAfterLocationMatchEnablesSpeech() {
        val voice = Voice()
        val guidance = SavedRouteAutoGuidance(voice, ProbeSource.LIVE)
        val token = guidance.start(bundle())
        var now = 0L
        fun fix(metres: Double) {
            now += 1000
            guidance.receive(token, CapturedFix(
                37.0 + metres / scale, 127.0, now, 1f, 0f, null, false,
            ), now)
        }

        fix(0.0)
        fix(0.0)
        fix(1.0)
        assertTrue(voice.lines.isEmpty())
        assertTrue(guidance.enableSpeechAfterMatch(token))
        for (metres in 21..581 step 20) fix(metres.toDouble())
        assertEquals(listOf("PREPARE", "NEAR"), voice.lines.map { it.first })
        assertTrue(voice.lines.first().second.contains("좌회전 차로를 확인해 주세요."))
        guidance.stop()
    }

    @Test fun usesOnlyConfirmedMatchingLaneNumbers() {
        val b = bundle(); val turn = b.guides[1]; val e = evidence()
        val text = lanePreparationSpeech(b, turn, 1, listOf(e))!!
        assertTrue(text.contains("시험교차로"))
        assertFalse(Regex("[0-9]+차로").containsMatchIn(text))
        assertFalse(text.contains("이동하세요"))
        for (invalid in listOf(
            e.copy(searchId = "other"), e.copy(routeId = "other"), e.copy(routeVersion = 2),
            e.copy(guideId = "other"), e.copy(targetName = ""), e.copy(targetName = "교차로\n지시"),
            e.copy(laneNumbers = emptyList()), e.copy(laneNumbers = listOf(0)),
            e.copy(laneNumbers = listOf(13)), e.copy(preparationStartIndex = -1),
            e.copy(laneStartIndex = -1), e.copy(laneStartIndex = 7), e.copy(preparationStartIndex = 7),
        )) assertNull(lanePreparationSpeech(b, turn, 1, listOf(invalid)))
        assertNull(lanePreparationSpeech(b, turn, 1, emptyList()))
        assertNull(lanePreparationSpeech(b, turn, 1, listOf(e, e)))
        assertNull(lanePreparationSpeech(b, turn, 6, listOf(e)))
    }
    @Test fun waitsUntilEarlierExitHasBeenPassedEvenIfLanesAlreadyExist() {
        val b = bundle(); val turn = b.guides[1]
        val e = evidence().copy(preparationStartIndex = 3, laneStartIndex = 0)
        assertNull(lanePreparationSpeech(b, turn, 2, listOf(e)))
        assertNotNull(lanePreparationSpeech(b, turn, 3, listOf(e)))
    }
    @Test fun leftRightAndUTurnUseExactPreparationWordingFromDocumentedType() {
        val b = bundle()
        for ((type, turn, lanes) in listOf(
            Triple(1, "좌회전", listOf(1)),
            Triple(2, "우회전", listOf(3, 4)),
            Triple(3, "유턴", listOf(1, 2)),
        )) {
            val e = evidence().copy(laneNumbers = lanes)
            val guide = b.guides[1].copy(type = type, text = "직진")
            val preparation = if (type == 3) "유턴 가능 차로를 확인하고 준비해 주세요." else "$turn 차로를 확인해 주세요."
            assertEquals("시험교차로에서 $turn 예정입니다. $preparation",
                lanePreparationSpeech(b, guide, 1, listOf(e)))
        }
        for (type in listOf(0, 5, 6, 7, 70, 100, 101, 999)) {
            assertNull(lanePreparationSpeech(b, b.guides[1].copy(type = type), 1, listOf(evidence())))
        }
    }
    @Test fun describesPocketLanesAsStartingLater() {
        val b = bundle(); val e = evidence().copy(laneStartIndex = 5)
        assertTrue(lanePreparationSpeech(b, b.guides[1], 2, listOf(e))!!.contains("차로가 생긴 뒤"))
        assertFalse(lanePreparationSpeech(b, b.guides[1], 5, listOf(e))!!.contains("차로가 생긴 뒤"))
    }
    @Test fun fractionalWindowUsesMatchedAccuracyBoundsAndRejectsLateOrMalformedEvidence() {
        val b = bundle(); val guide = b.guides[1]
        val token = MatchToken(1, b.searchId, b.routeId, b.version, ProbeSource.REPLAY)
        val plan = GuideProgressPlan.create(b, token)
        val window = LanePreparationWindow(LaneGeometryAnchor(0, .4), LaneGeometryAnchor(0, .7), LaneGeometryAnchor(1, .2))
        val e = evidence().copy(preparationStartIndex = 1, window = window)
        fun speech(meters: Double, item: ConfirmedLanePreparation = e): String? = lanePreparationSpeech(
            b, guide, 0, listOf(item), plan.laneProgress(token, ProgressMatch("MATCHED", "synthetic", meters), 5.0, guide.id))
        assertNull(speech(44.0))
        assertTrue(speech(46.0)!!.contains("차로가 생긴 뒤"))
        assertFalse(speech(76.0)!!.contains("차로가 생긴 뒤"))
        assertNull(speech(117.0)); assertNotNull(speech(113.0))
        assertNull(lanePreparationSpeech(b, guide, 0, listOf(e)))
        for (bad in listOf(
            window.copy(start = LaneGeometryAnchor(0, Double.NaN)),
            window.copy(start = LaneGeometryAnchor(-1, .4)),
            window.copy(start = LaneGeometryAnchor(0, 1.1)),
            window.copy(start = window.end),
            window.copy(end = LaneGeometryAnchor(6, 1.0)),
            window.copy(laneStart = LaneGeometryAnchor(6, 1.0)),
        )) assertNull(speech(76.0, e.copy(window = bad)))
        assertNull(plan.laneProgress(token.copy(epoch = 2), ProgressMatch("MATCHED", "synthetic", 76.0), 5.0, guide.id))
        assertNull(plan.laneProgress(token, ProgressMatch("UNCERTAIN", "synthetic"), 5.0, guide.id))
    }
    @Test fun sparseGeometryReplayCanPrepareBetweenVerticesAndReleaseAfterStop() {
        val original = bundle()
        val b = original.copy(geometry = listOf(original.geometry[0], original.geometry[6], original.geometry[7]),
            guides = original.guides.mapIndexed { i, g -> g.copy(geometryIndex = i) })
        val voice = Voice(); val g = ReplayAutoGuidance(voice); val r = Replay(g, b)
        val window = LanePreparationWindow(LaneGeometryAnchor(0, 350.0/600), LaneGeometryAnchor(0, 360.0/600), LaneGeometryAnchor(0, 450.0/600))
        assertTrue(g.setLanePreparations(r.token, listOf(evidence().copy(preparationStartIndex = 1, window = window))))
        acquire(r)
        for (m in 21..581 step 20) r.fix(m.toDouble())
        assertEquals(listOf("LANE_PREPARE", "NEAR"), voice.lines.map { it.first })
        assertTrue(voice.lines[0].second.contains("좌회전 차로를 확인해 주세요"))
        g.stop(); assertFalse(g.subscriptionActive)
        assertFalse(g.setLanePreparations(r.token, listOf(evidence().copy(window = window))))
    }
    @Test fun locationErrorMustClearTheEarlierExitBeforeLaneSpeech() {
        val b = bundle()
        val token = MatchToken(1, b.searchId, b.routeId, b.version, ProbeSource.REPLAY)
        val plan = GuideProgressPlan.create(b, token)
        val e = evidence().copy(preparationStartIndex = 3)
        val before = plan.passedGeometryIndex(token, ProgressMatch("MATCHED", "synthetic", 305.0), 10.0)!!
        val after = plan.passedGeometryIndex(token, ProgressMatch("MATCHED", "synthetic", 315.0), 10.0)!!
        assertNull(lanePreparationSpeech(b, b.guides[1], before, listOf(e)))
        assertNotNull(lanePreparationSpeech(b, b.guides[1], after, listOf(e)))
        assertNull(plan.passedGeometryIndex(token.copy(epoch = 2), ProgressMatch("MATCHED", "synthetic", 315.0), 10.0))
        assertNull(plan.passedGeometryIndex(token, ProgressMatch("UNCERTAIN", "synthetic"), 10.0))
    }
    @Test fun replayAnnouncesLanePreparationOnceBeforeLegacyPrepareAndKeepsNear() {
        val voice = Voice(); val g = ReplayAutoGuidance(voice); val r = Replay(g)
        val numbers = mutableListOf(1, 2)
        assertTrue(g.setLanePreparations(r.token, listOf(evidence().copy(laneNumbers = numbers))))
        numbers.clear()
        acquire(r)
        for (m in 21..581 step 20) r.fix(m.toDouble())
        assertEquals(listOf("LANE_PREPARE", "NEAR"), voice.lines.map { it.first })
        assertFalse(Regex("[0-9]+차로").containsMatchIn(voice.lines[0].second))
        assertFalse(voice.lines[1].second.contains("차로"))
        val count = voice.lines.size
        r.fix(601.0); r.fix(621.0)
        assertEquals(count, voice.lines.size)
        g.stop()
        assertFalse(g.setLanePreparations(r.token, listOf(evidence())))
    }
    @Test fun rightAndUTurnReplayPrepareOnceAndReleaseAfterStop() {
        for ((type, turn) in listOf(2 to "우회전", 3 to "유턴")) {
            val b = bundle().let { selection -> selection.copy(guides = selection.guides.map {
                if (it.id == "turn") it.copy(type = type, text = turn) else it
            }) }
            val voice = Voice(); val g = ReplayAutoGuidance(voice); val r = Replay(g, b)
            assertTrue(g.setLanePreparations(r.token, listOf(evidence())))
            acquire(r)
            for (m in 21..581 step 20) r.fix(m.toDouble())
            assertEquals(listOf("LANE_PREPARE", "NEAR"), voice.lines.map { it.first })
            assertTrue(voice.lines[0].second.contains(if (type == 3) "유턴 가능 차로를 확인하고 준비해 주세요." else "$turn 차로를 확인해 주세요."))
            assertTrue(voice.lines[1].second.contains(turn))
            g.stop()
            assertFalse(g.subscriptionActive)
            assertFalse(g.setLanePreparations(r.token, listOf(evidence())))
        }
    }
    @Test fun lateClearanceCanAddLaneDetailsAfterGenericPreparation() {
        val voice = Voice(); val g = ReplayAutoGuidance(voice); val r = Replay(g)
        g.setLanePreparations(r.token, listOf(evidence().copy(preparationStartIndex = 5)))
        acquire(r)
        for (m in 21..581 step 20) r.fix(m.toDouble())
        assertEquals(listOf("PREPARE", "LANE_PREPARE", "NEAR"), voice.lines.map { it.first })
        assertTrue(voice.lines[0].second.contains("차로를 확인해 주세요"))
        assertFalse(voice.lines[0].second.contains("시험교차로"))
        assertTrue(voice.lines[1].second.contains("차로"))
    }
    @Test fun staleVersionAndOldTokensCannotSupplyLanesAfterRestart() {
        val voice = Voice(); val g = ReplayAutoGuidance(voice); val old = g.start(bundle())
        assertTrue(g.setLanePreparations(old, listOf(evidence())))
        val current = g.start(bundle(2))
        assertFalse(g.setLanePreparations(old, listOf(evidence())))
        assertFalse(g.setLanePreparations(current, listOf(evidence())))
        assertTrue(g.setLanePreparations(current, listOf(evidence().copy(routeVersion = 2))))
        g.stop()
    }
    @Test fun uncertaintyAndInitializationNeverQueueALateLaneInstruction() {
        val voice = Voice(); voice.ready = false
        val g = ReplayAutoGuidance(voice); val r = Replay(g)
        g.setLanePreparations(r.token, listOf(evidence()))
        acquire(r)
        for (m in 21..141 step 20) r.fix(m.toDouble())
        assertTrue(voice.lines.isEmpty())
        voice.ready = true
        r.fix(161.0); r.fix(181.0)
        assertTrue(voice.lines.isEmpty())
        val before = voice.cancellations
        r.fix(201.0, 100f)
        assertTrue(voice.cancellations > before)
        assertNull(g.upcoming)
        g.tick(r.now + 6000)
        assertTrue(voice.lines.isEmpty())
        g.stop()
    }
    @Test fun presentationPauseConsumesLaneStageAndKeepsNearGuidance() {
        val voice = Voice()
        val g = ReplayAutoGuidance(voice)
        val replay = Replay(g)
        g.setLanePreparations(replay.token, listOf(evidence()))
        acquire(replay)
        g.presentation(false)
        for (meters in 21..141 step 20) replay.fix(meters.toDouble())
        g.presentation(true)
        for (meters in 161..581 step 20) replay.fix(meters.toDouble())
        assertEquals(listOf("NEAR"), voice.lines.map { it.first })
        assertFalse(voice.lines[0].second.contains("차로"))
        g.stop()
    }
    @Test fun providerTextIsPreservedWithoutInferringLaneGeometryOrPermissions() {
        for (text in listOf("1, 2차로를 이용하여 좌회전", "좌회전 후 2차로 이용", "1차로 진입 금지", "교차로를 지나 왼쪽 차로로 진행")) {
            assertTrue(providerLanePreview(text, 400.0)!!.endsWith(text))
        }
        for (text in listOf("좌회전", "교차로에서 좌회전", "회전교차로에서 두 번째 출구", "", "1차로\n이용")) {
            assertNull(providerLanePreview(text, 400.0))
        }
        for (distance in listOf(0.0, -1.0, 501.0, Double.NaN)) {
            assertNull(providerLanePreview("1차로 이용", distance))
        }
    }
    @Test fun providerLaneTextAutomaticallyUsesTheSavedGuidancePath() {
        val original = "1, 2차로를 이용하여 좌회전"
        val b = bundle().let { value ->
            value.copy(guides = value.guides.map { guide ->
                if (guide.id == "turn") guide.copy(text = original) else guide
            })
        }
        val voice = Voice()
        val guidance = ReplayAutoGuidance(voice)
        val replay = Replay(guidance, b)
        acquire(replay)
        // No setLanePreparations call: original provider guidance is sufficient for quoting.
        for (meters in 21..581 step 20) replay.fix(meters.toDouble())
        assertEquals(listOf("SOURCE_LANE_PREVIEW", "NEAR"), voice.lines.map { it.first })
        assertTrue(voice.lines[0].second.contains("미터 앞, "))
        assertTrue(voice.lines.all { it.second.endsWith(original) })
        guidance.stop()
        assertFalse(guidance.receive(replay.token, CapturedFix(
            37.0, 127.0, replay.now + 1000, 1f, 0f, null, true,
        ), replay.now + 1000))
        assertEquals(2, voice.lines.size)
    }
}
