package com.driveup.app.diagnostics

import java.io.File
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class GuideProgressPlanTest {
    private fun fixture() = """{"schema":1,"search_id":"s","route_id":"r","route_version":1,"route_source":"REAL","location_source":"REPLAY","observed_date":"2026-10-29","raw_route":{"result_code":0,"summary":{"distance":400,"duration":50},"sections":[{"distance":400,"roads":[{"vertexes":[127,37,127,37.001,127.001,37.001]},{"vertexes":[127.001,37.001,127,37]},{"vertexes":[127,37,127,37.002]}],"guides":[{"type":100,"guidance":"출발","x":127,"y":37,"distance":0,"road_index":0},{"type":1,"guidance":"좌회전","x":127,"y":37,"distance":300,"road_index":2},{"type":101,"guidance":"목적지","x":127,"y":37.002,"distance":100,"road_index":-1}]}]}}"""
    private fun token(b: SavedReplaySelection) = MatchToken(1,b.searchId,b.routeId,b.version)
    @Test fun longRouteMatchesTheFarRoadAtItsOwnLatitudeAndKeepsGuideAnchors() {
        // About 335 km: travel south for two degrees, then east for 1.24 degrees.
        val south = (0..200).map { SavedGeometryPoint(127.0, 37.0 - it / 100.0) }
        val east = (0..124).map { SavedGeometryPoint(127.0 + it / 100.0, 35.0) }
        val points = south + east
        val guides = listOf(0, south.lastIndex, points.lastIndex).mapIndexed { order, i ->
            SavedGuide("guide-$order",order,listOf(100,1,101)[order],"안내",points[i].longitude,
                points[i].latitude, listOf(0.0,222000.0,335000.0)[order],i)
        }
        val route = SavedReplaySelection("long","chosen",1,"fixture",points,guides,335000.0,14000.0)
        val probe = RouteProgressProbe().apply { continuousLive = true }
        val token = probe.start(route)
        val plan = GuideProgressPlan.create(route,token)
        assertEquals(222390.16,plan.anchors[1].geometryProgressM,1.0)
        assertEquals(335335.7,plan.geometryLengthM,6.0)
        repeat(3) { i ->
            val time = 1000L * (i + 1)
            probe.accept(token,CapturedFix(35.00018,128.23,time,2f,10f,90f,false),time,true)
        }
        assertEquals("MATCHED",probe.result.state)
        assertEquals(20.0,probe.distanceFromRouteM!!,0.2)
        val next = plan.next(token,probe.result)!!
        assertEquals("guide-2",next.guideId)
        assertEquals(910.86,next.geometryRemainingM,0.1)
    }

    @Test fun sourceLinkDisambiguatesRepeatedJunctionAndKeepsProviderDistanceSeparate() {
        val b=SavedReplaySelection.parse(fixture()); val t=token(b); val plan=GuideProgressPlan.create(b,t)
        assertEquals(listOf(0,5,6),b.guides.map { it.geometryIndex })
        assertTrue(plan.anchors[1].geometryProgressM>300)
        val next=plan.next(t,ProgressMatch("MATCHED","test",10.0))!!
        assertEquals("guide-1",next.guideId)
        assertEquals(plan.anchors[1].geometryProgressM-10,next.geometryRemainingM,0.0001)
        assertEquals(300.0,b.guides[1].distanceM,0.0)
        val after=plan.next(t,ProgressMatch("MATCHED","test",plan.anchors[1].geometryProgressM+1))!!
        assertEquals("guide-2",after.guideId)
    }
    @Test fun missingOrWrongRoadLinkDoesNotFallBackToNearestOccurrence() {
        val json=JSONObject(fixture()); val guide=json.getJSONObject("raw_route").getJSONArray("sections").getJSONObject(0).getJSONArray("guides").getJSONObject(1)
        guide.put("road_index",99)
        val b=SavedReplaySelection.parse(json.toString()); assertNull(b.guides[1].geometryIndex)
        try { GuideProgressPlan.create(b,token(b)); fail("missing anchor accepted") } catch (_: IllegalStateException) { }
    }
    @Test fun consecutiveDuplicateVerticesHaveSameProgressButRevisitedLinkIsRejected() {
        val json=JSONObject(fixture()); val road=json.getJSONObject("raw_route").getJSONArray("sections").getJSONObject(0).getJSONArray("roads").getJSONObject(0)
        road.put("vertexes",org.json.JSONArray("[127,37,127,37,127,37.001,127.001,37.001]"))
        var b=SavedReplaySelection.parse(json.toString()); assertEquals(0,b.guides.first().geometryIndex)
        GuideProgressPlan.create(b,token(b))
        road.put("vertexes",org.json.JSONArray("[127,37,127,37.001,127,37,127.001,37.001]"))
        b=SavedReplaySelection.parse(json.toString()); assertNull(b.guides.first().geometryIndex)
    }
    @Test fun versionEpochSearchMismatchAndUncertainProgressNeverReturnInstruction() {
        val b=SavedReplaySelection.parse(fixture()); val t=token(b); val p=GuideProgressPlan.create(b,t)
        val valid=ProgressMatch("MATCHED","test",10.0)
        for (bad in listOf(t.copy(epoch=2),t.copy(version=2),t.copy(routeId="other"),t.copy(searchId="other"))) assertNull(p.next(bad,valid))
        assertNull(p.next(null,valid))
        for (m in listOf(ProgressMatch("UNCERTAIN","bad",10.0),ProgressMatch("STOPPED","stop"),ProgressMatch("MATCHED","bad",Double.NaN),ProgressMatch("MATCHED","bad",-1.0),ProgressMatch("MATCHED","end",p.geometryLengthM+1))) assertNull(p.next(t,m))
    }
    @Test fun reversedAnchorOrderAndCoordinateMismatchFailPreparation() {
        val b=SavedReplaySelection.parse(fixture())
        val bad=b.copy(guides=b.guides.mapIndexed { i,g -> if(i==1)g.copy(geometryIndex=6) else g }.mapIndexed { i,g -> if(i==2)g.copy(geometryIndex=5) else g })
        try { GuideProgressPlan.create(bad,token(bad)); fail() } catch (_: IllegalArgumentException) { }
        val mismatch=b.copy(guides=b.guides.mapIndexed { i,g -> if(i==1)g.copy(longitude=128.0) else g })
        try { GuideProgressPlan.create(mismatch,token(mismatch)); fail() } catch (_: IllegalArgumentException) { }
    }
    @Test fun actualSavedGuidesReplayInOriginalOrderWithNoMissingAnchors() {
        val path=System.getProperty("driveup.privateGuidance")
        org.junit.Assume.assumeTrue(path != null && File(path).exists())
        val b=SavedReplaySelection.parse(File(path!!).readText()); val t=token(b); val p=GuideProgressPlan.create(b,t)
        assertEquals(b.guides.size,p.anchors.size)
        var last=-1.0
        p.anchors.forEach { anchor ->
            assertTrue(anchor.geometryProgressM>=last); last=anchor.geometryProgressM
            val next=p.next(t,ProgressMatch("MATCHED","explicit progress replay",anchor.geometryProgressM))!!
            assertTrue(next.geometryRemainingM>=0 && next.sourceIndex<=anchor.guide.sourceIndex)
            assertNull(p.next(t,ProgressMatch("UNCERTAIN","position expired")))
        }
    }
    @Test fun sectionLocalLinkIndexesUseGlobalGeometryOffsets() {
        val json=JSONObject(fixture()); val raw=json.getJSONObject("raw_route")
        raw.getJSONObject("summary").put("distance",500)
        raw.getJSONArray("sections").put(JSONObject("""{"distance":100,"roads":[{"vertexes":[127,37.002,127,37.003]}],"guides":[{"type":1000,"guidance":"경유지","x":127,"y":37.002,"distance":0,"road_index":0},{"type":101,"guidance":"목적지","x":127,"y":37.003,"distance":100,"road_index":-1}]}"""))
        val b=SavedReplaySelection.parse(json.toString()); val t=token(b); val p=GuideProgressPlan.create(b,t)
        assertEquals(listOf(0,5,6,7,8),b.guides.map { it.geometryIndex })
        assertEquals(p.anchors[2].geometryProgressM,p.anchors[3].geometryProgressM,0.0)
        val end=p.next(t,ProgressMatch("MATCHED","floating-point endpoint",p.geometryLengthM+1e-8))!!
        assertEquals(0.0,end.geometryRemainingM,0.0)
    }
    @Test fun matchedProbeFeedsPlanAndExpiryStopRemoveUpcomingGuide() {
        val b=SavedReplaySelection.parse(fixture()); val probe=RouteProgressProbe()
        // Use a straight source geometry for confidence acquisition; repeated junctions stay ambiguous.
        val straight=b.copy(geometry=listOf(SavedGeometryPoint(127.0,37.0),SavedGeometryPoint(127.0,37.002)),guides=listOf(
            b.guides[0].copy(geometryIndex=0,sourceIndex=0), b.guides[2].copy(geometryIndex=1,sourceIndex=1)))
        val t=probe.start(straight); val plan=GuideProgressPlan.create(straight,t)
        for(i in 1..3)probe.accept(t,CapturedFix(37.00001,127.0,i*1000L,1f,0f,null,false),i*1000L,true)
        assertNotNull(plan.next(probe.token,probe.result))
        probe.tick(9000); assertNull(plan.next(probe.token,probe.result))
        probe.stop(); assertNull(plan.next(probe.token,probe.result))
    }
}
