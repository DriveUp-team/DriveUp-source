package com.driveup.app.diagnostics

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SavedGuidanceTimeTest {
    private fun raw()=JSONObject("""{"schema":1,"search_id":"s","route_id":"r","route_version":1,"route_source":"REAL","location_source":"REPLAY","observed_date":"synthetic",
      "raw_route":{"result_code":0,"summary":{"distance":200,"duration":100},"sections":[{"distance":200,"roads":[{"vertexes":[127,37,127,37.001,127,37.002]}],"guides":[
      {"type":100,"guidance":"합성 출발","x":127,"y":37,"distance":0,"duration":0,"road_index":0},
      {"type":1,"guidance":"합성 회전","x":127,"y":37.001,"distance":100,"duration":20,"road_index":0},
      {"type":101,"guidance":"합성 도착","x":127,"y":37.002,"distance":100,"duration":80,"road_index":-1}]}]}}""")
    private fun list(root: JSONObject)=root.getJSONObject("raw_route").getJSONArray("sections").getJSONObject(0).getJSONArray("guides")
    private fun token(b: SavedReplaySelection)=MatchToken(1,b.searchId,b.routeId,b.version)
    @Test fun savedIntervalTimesAreUsedInsteadOfUniformWholeRouteSpeed() {
        val b=SavedReplaySelection.parse(raw().toString());val t=token(b);val p=GuideProgressPlan.create(b,t)
        assertEquals(listOf(0.0,20.0,100.0),b.guides.map { it.routeDurationSec })
        assertEquals(90.0,p.remainingSavedSeconds(t,ProgressMatch("MATCHED","synthetic",p.anchors[1].geometryProgressM/2))!!,0.0001)
        assertEquals(40.0,p.remainingSavedSeconds(t,ProgressMatch("MATCHED","synthetic",(p.anchors[1].geometryProgressM+p.geometryLengthM)/2))!!,0.0001)
    }
    @Test fun missingOrInconsistentTimesStayUnknown() {
        for(change in listOf("missing","mismatch","zero")) {
            val root=raw()
            if(change=="missing")list(root).getJSONObject(1).remove("duration")
            else if(change=="mismatch")list(root).getJSONObject(1).put("duration",30)
            else { root.getJSONObject("raw_route").getJSONObject("summary").put("duration",0);for(i in 0 until list(root).length())list(root).getJSONObject(i).put("duration",0) }
            val b=SavedReplaySelection.parse(root.toString());val t=token(b)
            if(change!="zero") assertTrue(b.guides.all { it.routeDurationSec==null })
            assertNull(GuideProgressPlan.create(b,t).remainingSavedSeconds(t,ProgressMatch("MATCHED","synthetic",10.0)))
        }
    }
    @Test fun invalidDurationIsRejectedRatherThanCoerced() {
        for(value in listOf<Any>(-1,"20",true)) {
            val root=raw();list(root).getJSONObject(1).put("duration",value)
            try { SavedReplaySelection.parse(root.toString());fail() } catch (_: IllegalArgumentException) { }
        }
    }
    @Test fun uncertainStaleVersionAndStoppedProgressHaveNoTimeEstimate() {
        val b=SavedReplaySelection.parse(raw().toString());val t=token(b);val p=GuideProgressPlan.create(b,t)
        assertNull(p.remainingSavedSeconds(t.copy(version=2),ProgressMatch("MATCHED","synthetic",1.0)))
        for(m in listOf(ProgressMatch("UNCERTAIN","bad",1.0),ProgressMatch("STOPPED","stop"),ProgressMatch("MATCHED","bad",Double.NaN))) assertNull(p.remainingSavedSeconds(t,m))
    }
    @Test fun zeroLengthTimedIntervalsCannotInventASpeed() {
        val b=SavedReplaySelection.parse(raw().toString())
        val changed=b.copy(guides=b.guides.mapIndexed { i,g -> if(i==1)g.copy(latitude=37.0,geometryIndex=0) else g })
        val t=token(changed);val p=GuideProgressPlan.create(changed,t)
        assertNull(p.remainingSavedSeconds(t,ProgressMatch("MATCHED","synthetic",10.0)))
    }
}
