package com.driveup.app

import org.junit.Assert.*
import org.junit.Test
import org.json.JSONObject

class NativeRouteStateTest {
    @Test fun homeMarkerOnlyUsesReportedDeviceLocationOutsideGuidance() {
        val home = payload().put("source", "").put("routes", org.json.JSONArray())
            .put("fastestRouteId", JSONObject.NULL).put("recommendedRouteId", JSONObject.NULL)
            .put("homeLocation", true).put("originFromDevice", true)
        assertTrue(NativeRouteState.parse(home).homeLocation)
        assertNull(NativeRouteState.parse(home).originHeading)
        assertEquals(85.0, NativeRouteState.parse(home.put("originHeading", 85)).originHeading!!, 0.0)
        assertFalse(NativeRouteState.parse(payload()).homeLocation)
        rejected(JSONObject(home.toString()).put("origin", JSONObject.NULL))
        rejected(JSONObject(home.toString()).put("originFromDevice", false))
        rejected(JSONObject(home.toString()).put("guidanceVersion", 1))
        rejected(payload().put("source", "REAL").put("homeLocation", true).put("originFromDevice", true))
    }
    @Test fun repeatedScreenMountsDoNotExhaustMapOwners() {
        val gate = NativeRouteGate()
        repeat(300) { n ->
            val owner = "screen-$n"
            assertTrue(gate.activate(owner))
            assertTrue(gate.accept(NativeRouteState(owner=owner, revision=1)))
            assertFalse(gate.accept(NativeRouteState(owner="obsolete", revision=999)))
            assertTrue(gate.hide(owner))
        }
        assertFalse(gate.accept(NativeRouteState(owner="screen-0", revision=999)))
        assertTrue(gate.activate("screen-299"))
        assertFalse(gate.accept(NativeRouteState(owner="screen-299", revision=1)))
    }

    @Test fun newDocumentClearsMapAndRejectsPreviousOwner() {
        val gate = NativeRouteGate()
        val previous = NativeRouteState.parse(payload())
        gate.activate(previous.owner)
        assertTrue(gate.accept(previous))
        gate.reset()
        assertTrue(gate.state.routes.isEmpty())
        assertEquals("", gate.owner)
        assertFalse(gate.accept(previous.copy(revision = 2)))
        gate.activate("next-document")
        assertFalse(gate.accept(previous.copy(revision = 3)))
        assertTrue(gate.accept(NativeRouteState(owner = "next-document", revision = 1)))
    }
    @Test fun privateActualSevenSamplesUseTheSameCoordinateContract() {
        val file=java.io.File(System.getProperty("driveup.privateSnapshots") ?: "missing")
        org.junit.Assume.assumeTrue("private saved snapshots absent; no network fallback",file.isFile)
        val cases=org.json.JSONArray(file.readText())
        assertEquals(7,cases.length())
        for(i in 0 until cases.length()) {
            val case=cases.getJSONObject(i);val payload=case.getJSONObject("payload")
            val state=NativeRouteState.parse(payload)
            assertEquals(case.getInt("expected"),state.routes.size)
            for((index,route) in state.routes.withIndex()) {
                val points=payload.getJSONArray("routes").getJSONObject(index).getJSONArray("geometry")
                assertEquals(points.length(),route.geometry.size)
                route.geometry.forEachIndexed { j, point ->
                    assertEquals(points.getJSONObject(j).getDouble("latitude"),point.latitude,0.0)
                    assertEquals(points.getJSONObject(j).getDouble("longitude"),point.longitude,0.0)
                }
            }
        }
    }
    // Explicitly synthetic geometry; never an actual user's location or provider original.
    private fun payload() = JSONObject("""{"owner":"map-a","revision":1,"source":"REPLAY","origin":{"latitude":37,"longitude":127},"destination":{"latitude":37.01,"longitude":127.02},"routes":[{"id":"route-a","geometry":[{"latitude":37,"longitude":127},{"latitude":37.01,"longitude":127.02}]}],"fastestRouteId":"route-a","recommendedRouteId":"route-a","selectedRouteId":null}""")
    private fun rejected(p: JSONObject) { assertThrows(Exception::class.java) { NativeRouteState.parse(p) } }
    @Test fun coordinatesAndIdentityArePreserved() {
        val parsed = NativeRouteState.parse(payload())
        assertEquals(127.0,parsed.routes[0].geometry[0].longitude,0.0)
        assertEquals("route-a",parsed.recommendedRouteId)
    }
    @Test fun optionalGuidanceVersionIsStrictAndDoesNotReplaceMapRevision() {
        assertNull(NativeRouteState.parse(payload()).guidanceVersion)
        val state=NativeRouteState.parse(payload().put("guidanceVersion",4))
        assertEquals(4L,state.guidanceVersion);assertEquals(1L,state.revision)
        for(value in listOf<Any>(0,-1,1.5,"2",JSONObject.NULL,1000000)) rejected(payload().put("guidanceVersion",value))
    }
    @Test fun comparisonEndpointsUseTheComparisonStyleBeforeCandidatesArrive() {
        val loading = payload().put("source", "").put("routes", org.json.JSONArray())
            .put("fastestRouteId", JSONObject.NULL).put("recommendedRouteId", JSONObject.NULL)
        assertFalse(NativeRouteState.parse(loading).usesComparisonEndpoints)
        val pending = NativeRouteState.parse(loading.put("comparison", true))
        assertTrue(pending.usesComparisonEndpoints)
        assertFalse(pending.selectable)
        assertTrue(pending.routes.isEmpty())
        val loaded = payload().put("comparison", true)
        loaded.getJSONArray("routes").getJSONObject(0)
            .put("presentation", JSONObject().put("letter", "A").put("color", "#2455af"))
        assertEquals(pending.usesComparisonEndpoints, NativeRouteState.parse(loaded).usesComparisonEndpoints)
        rejected(loading.put("comparison", "true"))
    }

    @Test fun comparisonStyleKeepsCandidateIdentityAndRequiresValidPresentation() {
        val request = payload().put("selectable", true).put("selectedRouteId", "route-a")
        rejected(request)
        val route = request.getJSONArray("routes").getJSONObject(0)
        val presentation = JSONObject().put("letter", "C").put("color", "#A4521C")
        route.put("presentation", presentation)
        val parsed = NativeRouteState.parse(request)
        assertTrue(parsed.selectable)
        assertEquals("route-a", parsed.selectedRouteId)
        assertEquals(MapRoutePresentation("C", "#A4521C"), parsed.routes.single().presentation)
        presentation.put("color", "blue")
        rejected(request)
    }

    @Test fun compactComparisonFiltersTheLinesWithoutRefittingTheSameRoutes() {
        val request = payload().put("selectable", true).put("onlySelectedRoute", true)
            .put("selectedRouteId", "route-a")
        val routes = request.getJSONArray("routes")
        val first = routes.getJSONObject(0)
        first.put("presentation", JSONObject().put("letter", "A").put("color", "#8446B5"))
        val second = JSONObject(first.toString()).put("id", "route-b")
            .put("presentation", JSONObject().put("letter", "B").put("color", "#1765BE"))
        routes.put(second)
        val a = NativeRouteState.parse(request)
        val b = a.copy(selectedRouteId = "route-b")
        val all = b.copy(selectedRouteId = null)
        val reset = all.copy(onlySelectedRoute = false)
        assertEquals(listOf("route-a"), a.visibleRoutes.map { it.id })
        assertEquals(listOf("route-b"), b.visibleRoutes.map { it.id })
        assertEquals(listOf("route-a", "route-b"), all.visibleRoutes.map { it.id })
        assertTrue(b.keepsComparisonCamera(a))
        assertTrue(all.keepsComparisonCamera(b))
        assertFalse(reset.keepsComparisonCamera(b))
    }

    @Test fun routeDetailsCanShowOnlyTheSelectedRouteWithoutMakingItSelectable() {
        val request = payload().put("onlySelectedRoute", true).put("selectedRouteId", "route-a")
        val routes = request.getJSONArray("routes")
        routes.put(JSONObject(routes.getJSONObject(0).toString()).put("id", "route-b"))
        val state = NativeRouteState.parse(request)
        assertFalse(state.selectable)
        assertEquals(listOf("route-a"), state.visibleRoutes.map { it.id })
        rejected(request.put("selectedRouteId", JSONObject.NULL))
    }

    @Test fun incidentPinsAreAvailableForRealComparisonIncludingOverview() {
        val request = payload().put("source", "REAL").put("onlySelectedRoute", true).put("selectedRouteId", "route-a")
        val route = request.getJSONArray("routes").getJSONObject(0)
        route.put("presentation", JSONObject().put("letter", "A").put("color", "#2455af"))
        val pin = JSONObject().put("kind", "construction").put("point", request.getJSONObject("origin"))
        route.put("incidents", org.json.JSONArray().put(pin))
        assertEquals(listOf(MapIncident("construction", MapPoint(37.0, 127.0))),
            NativeRouteState.parse(request).routes.single().incidents)
        val all = JSONObject(request.toString()).put("onlySelectedRoute", false).put("showAllRoutes", true)
        assertEquals(1, NativeRouteState.parse(all).routes.single().incidents.size)
        rejected(JSONObject(request.toString()).put("source", "REPLAY"))
        rejected(JSONObject(request.toString()).put("guidanceVersion", 1))
        val overview = JSONObject(request.toString()).put("onlySelectedRoute", false).put("selectedRouteId", JSONObject.NULL)
        overview.getJSONArray("routes").getJSONObject(0).getJSONArray("incidents").getJSONObject(0).put("recorded", true)
        assertTrue(NativeRouteState.parse(overview).routes.single().incidents.single().recorded)
        pin.put("kind", "traffic")
        rejected(request)
    }

    @Test fun historicalHotspotPinsRequireAnExplicitRealComparison() {
        val request = payload().put("source", "REAL").put("selectedRouteId", "route-a")
        val route = request.getJSONArray("routes").getJSONObject(0)
        route.put("presentation", JSONObject().put("letter", "A").put("color", "#2455af"))
        route.put("hotspots", org.json.JSONArray().put(request.getJSONObject("origin")))
        assertEquals(listOf(MapPoint(37.0, 127.0)),
            NativeRouteState.parse(request).routes.single().hotspots)
        val overview = JSONObject(request.toString()).put("selectedRouteId", JSONObject.NULL)
        rejected(overview)
        assertEquals(1, NativeRouteState.parse(overview.put("showAllRoutes", true)).routes.single().hotspots.size)
        rejected(JSONObject(request.toString()).put("source", "REPLAY"))
        rejected(JSONObject(request.toString()).put("guidanceVersion", 1))
    }

    @Test fun rejectsUnknownIdsAndDuplicateCandidates() {
        rejected(payload().put("selectedRouteId","unknown"))
        val p=payload(); p.getJSONArray("routes").put(p.getJSONArray("routes").get(0)); rejected(p)
    }
    @Test fun rejectsWrongTypesSwappedCoordinatesAndPartialGeometry() {
        for (point in listOf(JSONObject("""{"latitude":127,"longitude":37}"""),JSONObject("""{"latitude":"37","longitude":127}"""),JSONObject.NULL)) {
            val p=payload();p.getJSONArray("routes").getJSONObject(0).getJSONArray("geometry").put(1,point);rejected(p)
        }
    }
    @Test fun acceptsTrafficOnRealRoutesAndRejectsMisalignedOrReplaySpans() {
        fun withTraffic(source: String, start: Int, end: Int, level: String): JSONObject {
            val request = payload().put("source", source).put("selectedRouteId", "route-a")
            val spans = org.json.JSONArray().put(MapTrafficSegment(start, end, level).toJson())
            request.getJSONArray("routes").getJSONObject(0).put("traffic_segments", spans)
            return request
        }
        val route = NativeRouteState.parse(withTraffic("REAL", 0, 1, "heavy")).routes.single()
        assertEquals(listOf(MapTrafficSegment(0, 1, "heavy")), route.traffic)
        rejected(withTraffic("REAL", 0, 2, "heavy"))
        rejected(withTraffic("REAL", Int.MAX_VALUE, 1, "slow"))
        rejected(withTraffic("REAL", 0, 1, "unknown"))
        rejected(withTraffic("REPLAY", 0, 1, "clear"))
    }
    @Test fun rejectsMockLinesExtraFieldsAndExcessCandidates() {
        rejected(payload().put("source","MOCK"));rejected(payload().put("token","unexpected"))
        val p=payload();repeat(8){p.getJSONArray("routes").put(p.getJSONArray("routes").get(0))};rejected(p)
    }
    @Test fun rejectsDegenerateAndOverlongGeometry() {
        val p=payload(); val points=p.getJSONArray("routes").getJSONObject(0).getJSONArray("geometry")
        points.put(1,points.get(0));rejected(p)
        val q=payload();val geometry=q.getJSONArray("routes").getJSONObject(0).getJSONArray("geometry")
        repeat(NativeRouteState.MAX_POINTS){geometry.put(geometry.get(0))};rejected(q)
    }
    @Test fun rejectsUnsafeRevision() {
        rejected(payload().put("revision",1.5)); rejected(payload().put("revision",0)); rejected(payload().put("revision",9007199254740992L))
    }
    @Test fun staleAndOtherOwnerCannotOverwriteLatest() {
        val gate=NativeRouteGate();gate.activate("map-a")
        val state=NativeRouteState.parse(payload())
        assertTrue(gate.accept(state.copy(revision=3)))
        assertFalse(gate.accept(state.copy(revision=2)))
        gate.activate("map-b");assertFalse(gate.accept(state.copy(revision=4)))
        assertFalse(gate.hide("map-a"));assertEquals("map-b",gate.owner)
        gate.activate("map-a");assertFalse(gate.accept(state.copy(revision=3)))
        assertTrue(gate.accept(state.copy(revision=4)))
    }
    @Test fun hideAndFailureClearWithoutInventingALine() {
        val gate=NativeRouteGate();gate.activate("map-a");gate.accept(NativeRouteState.parse(payload()))
        gate.hide("map-a");assertTrue(gate.state.routes.isEmpty())
        val empty=payload().put("revision",2).put("routes",org.json.JSONArray()).put("fastestRouteId",JSONObject.NULL).put("recommendedRouteId",JSONObject.NULL)
        assertTrue(gate.accept(NativeRouteState.parse(empty)));assertTrue(gate.state.routes.isEmpty())
    }
}
