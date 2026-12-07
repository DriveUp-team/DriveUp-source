package com.driveup.app.diagnostics

import com.driveup.app.NativeMemberNavigation
import java.net.HttpURLConnection
import java.net.URI
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Actual member HTTP bundles through the Android parser/controller; sensors and voice are fake. */
class MemberStoredGuidanceHttpTest {
    private class Locations : LiveRouteLocationSource {
        var subscriptions=0
        var removals=0
        lateinit var fix:(CapturedFix)->Unit
        override fun precise()=true
        override fun enabled()=true
        override fun subscribe(onFix:(CapturedFix)->Unit,onUnavailable:()->Unit) {subscriptions++;fix=onFix}
        override fun unsubscribe() {removals++}
    }
    private class Voice : ReplayVoice {
        override val ready=true
        var activations=0
        var spoken=0
        override fun activate(token:ReplayToken) {activations++}
        override fun cancel() {}
        override fun speak(token:ReplayToken,guideId:String,stage:String,text:String):Boolean {spoken++;return true}
    }
    private class Rig {
        var now=0L
        val locations=Locations()
        val voice=Voice()
        val controller=EmbeddedGuidanceController(locations,voice,{}, {}, {},
            {JSONObject().put("ready",true).put("muted",false).put("status","synthetic").put("cleanup_pending",false)}) {now}
        fun fix(latitude:Double,longitude:Double) {
            now+=1000
            locations.fix(CapturedFix(latitude,longitude,now,1f,0f,null,false))
            controller.command("native-http-controller","status",JSONObject())
            controller.tick()
        }
    }

    @Test fun actualMemberBundleLoadsMatchesAndResumesReroutedVersionInController()=runBlocking {
        val base=System.getenv("DRIVEUP_MEMBER_FIXTURE_URL")
        assumeTrue("Requires isolated synthetic FastAPI/SQLite fixture",base!=null)
        val uri=URI(base!!)
        require(uri.scheme=="http" && uri.host=="127.0.0.1" && uri.rawUserInfo==null && uri.rawQuery==null && uri.rawFragment==null)
        fun http(path:String,method:String="GET",body:JSONObject?=null):JSONObject {
            val connection=URI(base.trimEnd('/')+path).toURL().openConnection() as HttpURLConnection
            try {
                connection.requestMethod=method;connection.instanceFollowRedirects=false
                connection.connectTimeout=5000;connection.readTimeout=10000
                connection.setRequestProperty("Authorization","Bearer a.b.c")
                if(body!=null) {connection.doOutput=true;connection.setRequestProperty("Content-Type","application/json");connection.outputStream.use {it.write(body.toString().toByteArray())}}
                assertEquals("synthetic-only",connection.getHeaderField("X-DriveUp-Test-Fixture"))
                assertEquals(200,connection.responseCode)
                return JSONObject(connection.inputStream.bufferedReader().use {it.readText()})
            } finally {connection.disconnect()}
        }
        val prefix=NativeMemberNavigation.PATH
        val owner="native-http-controller"
        http("/health")
        http("$prefix/active").optJSONObject("attempt")?.let {previous ->
            http("$prefix/${previous.getString("id")}/finish","POST",JSONObject().put("route_version",previous.getInt("route_version")).put("outcome","ABORTED"))
        }
        val analyzed=http("/api/v1/routes/analyze","POST",JSONObject()
            .put("origin",JSONObject().put("latitude",37.0).put("longitude",127.0))
            .put("destination",JSONObject().put("latitude",37.0054).put("longitude",127.0)))
        val coordinator=NativeMemberNavigation {path,method,body ->http(path,method,body)}
        val raw=coordinator.prepare(owner,JSONObject().put("request_id",UUID.randomUUID().toString())
            .put("search_id",analyzed.getString("search_id"))
            .put("route_id",analyzed.getJSONArray("routes").getJSONObject(0).getString("id")))
        assertEquals("LIVE",raw.getString("location_source"))
        assertEquals(1,raw.getInt("stored_route_version"))
        val parsed=SavedReplaySelection.parse(raw.toString())
        val plan=GuideProgressPlan.create(parsed,MatchToken(1,parsed.searchId,parsed.routeId,parsed.version,ProbeSource.LIVE))
        assertEquals(raw.getJSONArray("guides").length(),plan.anchors.size)
        assertTrue(plan.anchors.all {it.guide.geometryIndex!=null})
        val rig=Rig()
        val prepared=rig.controller.load(owner,raw)
        assertEquals("READY",prepared.getString("state"))
        assertEquals(parsed.version,prepared.getLong("route_version"))
        assertEquals(0,rig.locations.subscriptions)
        rig.controller.requireMemberMatch()
        rig.controller.command(owner,"start",JSONObject().put("source","LIVE"))
        repeat(3) {rig.fix(37.0,127.0)}
        assertEquals("STARTING",rig.controller.observe().getString("state"))
        assertEquals(0,rig.voice.activations)
        assertEquals(0,rig.voice.spoken)
        val match=checkNotNull(rig.controller.memberMatchFix())
        coordinator.matched(owner,parsed.version,match)
        rig.controller.approveMemberMatch(parsed.version)
        rig.controller.tick()
        assertEquals("RUNNING",rig.controller.observe().getString("state"))
        assertEquals("NAVIGATING",coordinator.attempt!!.getString("state"))
        rig.controller.dispose()
        assertEquals(rig.locations.subscriptions,rig.locations.removals)

        // A rerouted bundle has navigation version 2 but stored version 1. Resume
        // through the same prepare/parser/controller chain as the actual screen.
        val reroute=coordinator.reroute(owner,JSONObject().put("request_id",UUID.randomUUID().toString())
            .put("search_id",parsed.searchId).put("route_id",parsed.routeId).put("route_version",1)
            .put("fix",JSONObject().put("latitude",37.001).put("longitude",127.001)
                .put("accuracy_m",5.0).put("observed_at_ms",System.currentTimeMillis())))
        assertEquals(1,reroute.getJSONObject("bundle").getInt("route_version"))
        val resumed=NativeMemberNavigation {path,method,body ->http(path,method,body)}
        val after=resumed.prepare(owner,JSONObject().put("attempt_id",coordinator.attempt!!.getString("id")))
        assertEquals(2,after.getInt("route_version"))
        assertEquals(1,after.getInt("stored_route_version"))
        val next=SavedReplaySelection.parse(after.toString())
        val nextPlan=GuideProgressPlan.create(next,MatchToken(2,next.searchId,next.routeId,next.version,ProbeSource.LIVE))
        assertEquals(after.getJSONArray("guides").length(),nextPlan.anchors.size)
        val resumedRig=Rig()
        val restored=resumedRig.controller.load(owner,after)
        assertEquals(2L,restored.getLong("route_version"))
        assertEquals("READY",restored.getString("state"))
        assertEquals(0,resumedRig.locations.subscriptions)
        assertEquals(0,resumedRig.voice.activations)
        resumed.chooseFinish(owner,"ABORTED")
        assertEquals("ABORTED",resumed.finish(owner).getString("state"))
        resumedRig.controller.dispose()
    }
}
