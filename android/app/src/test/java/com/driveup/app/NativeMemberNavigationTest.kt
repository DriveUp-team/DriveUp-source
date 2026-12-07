package com.driveup.app

import java.net.HttpURLConnection
import java.net.URI
import java.util.UUID
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.async
import kotlinx.coroutines.CompletableDeferred
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class NativeMemberNavigationTest {
    private val prefix=NativeMemberNavigation.PATH
    private val id="11111111-1111-4111-8111-111111111111"
    private fun attempt(state:String="READY", version:Int=1, generation:Int=0)=JSONObject()
        .put("id",id).put("search_id",if(version==1) "search-one" else "search-two")
        .put("route_id",if(version==1) "route-one" else "route-two")
        .put("route_version",version).put("reroute_generation",generation)
        .put("location_source","LIVE").put("state",state)
        .put("completion_kind",if(state in setOf("ABORTED","ARRIVAL_ESTIMATED")) state else JSONObject.NULL)
    private fun bundle(version:Int=1)=JSONObject().put("navigation_attempt_id",id)
        .put("route_version",version).put("stored_route_version",1)
        .put("search_id",if(version==1) "search-one" else "search-two")
        .put("route_id",if(version==1) "route-one" else "route-two")
    private fun selection()=JSONObject().put("search_id","search-one").put("route_id","route-one").put("request_id","start-one")
    private fun rerouteBody(request:String="reroute-one")=JSONObject().put("search_id","search-one")
        .put("route_id","route-one").put("route_version",1).put("request_id",request)
        .put("fix",JSONObject().put("latitude",37.0).put("longitude",127.0)
            .put("accuracy_m",5.0).put("observed_at_ms",1000))

    @Test fun liveSamplesFlushForSupportedRouteVersions() = runBlocking {
        val cases = listOf(Triple(1, false, false), Triple(1, true, false),
            Triple(2, true, false), Triple(2, false, true))
        for ((version, passagesSupported, distanceSupported) in cases) {
            val calls = mutableListOf<String>()
            val timestamps = mutableListOf<Long>()
            val navigation = NativeMemberNavigation { path, _, body ->
                when (path) {
                    prefix -> attempt("NAVIGATING", version).put("supports_passage_samples", passagesSupported)
                        .put("supports_distance_samples", distanceSupported)
                    "$prefix/$id/guidance" -> bundle(version)
                    "$prefix/$id/samples" -> {
                        calls.add("samples")
                        assertEquals(version, requireNotNull(body).getInt("route_version"))
                        val fixes = requireNotNull(body).getJSONArray("fixes")
                        for (i in 0 until fixes.length()) timestamps.add(fixes.getJSONObject(i).getLong("observed_at_ms"))
                        JSONObject().put("accepted", true)
                    }
                    "$prefix/$id/finish" -> { calls.add("finish"); attempt("ARRIVAL_ESTIMATED",version) }
                    else -> error("Unexpected member call")
                }
            }
            navigation.prepare("view", selection())
            val now = System.currentTimeMillis()
            for (time in listOf(now-1000L, now))
                navigation.observeSample("view", version.toLong(), JSONObject().put("observed_at_ms", time), this)
            navigation.chooseFinish("view", "ARRIVAL_ESTIMATE")
            navigation.finish("view", JSONArray().put(JSONObject().put("observed_at_ms", now)))
            assertEquals("finish", calls.last())
            val supported = (version == 1 && passagesSupported) || distanceSupported
            assertEquals(if (supported) listOf(now-1000L, now) else emptyList<Long>(), timestamps)
        }
    }

    @Test fun currentAddressUsesFreshMemberPositionAndOnlyReturnsAddressText()=runBlocking {
        val live = GuidanceMapPosition("view", "route-one", 1, "LIVE", MapPoint(37.0, 127.0), 6000)
        var position: GuidanceMapPosition? = live
        var retireDuringRequest = false
        var addressRequests = 0
        val coordinator = NativeMemberNavigation { path, method, body ->
            when (path) {
                prefix -> attempt("NAVIGATING")
                "$prefix/$id/guidance" -> bundle()
                "/api/v1/places/current-address" -> {
                    addressRequests++
                    assertEquals("POST", method)
                    assertEquals(2, body!!.length())
                    assertEquals(37.0, body.getDouble("latitude"), 0.0)
                    assertEquals(127.0, body.getDouble("longitude"), 0.0)
                    if (retireDuringRequest) position = null
                    JSONObject().put("road_name", " 중앙로 ").put("road_address", JSONObject.NULL)
                        .put("longitude", 127.0)
                }
                else -> error("Unexpected request")
            }
        }
        coordinator.prepare("view", selection())
        suspend fun lookup() = coordinator.currentAddress("view", 1, { position }, { 10_000L })
        val address = lookup()
        assertEquals(setOf("road_name", "road_address", "locality"), address.keys().asSequence().toSet())
        assertEquals("중앙로", address.getString("road_name"))
        assertEquals("", address.getString("road_address"))
        assertEquals("", address.getString("locality"))
        for (invalid in listOf(null, live.copy(source="REPLAY"), live.copy(lastKnown=true),
            live.copy(capturedMs=4999), live.copy(owner="other"), live.copy(version=2), live.copy(routeId="old"))) {
            position = invalid
            assertTrue(runCatching { lookup() }.isFailure)
        }
        assertEquals(1, addressRequests)
        position = live
        retireDuringRequest = true
        assertTrue(runCatching { lookup() }.isFailure)
        assertEquals(2, addressRequests)
    }

    @Test fun lostArrivalResponseRecoversWithoutAnotherLocationCapture()=runBlocking {
        var latest=attempt("NAVIGATING")
        var finishes=0
        val coordinator=NativeMemberNavigation {path,method,body ->
            when {
                path==prefix -> latest
                path.endsWith("/guidance") -> bundle()
                path.endsWith("/finish") -> {
                    finishes++
                    assertEquals("ARRIVAL_ESTIMATED",body!!.getString("outcome"))
                    latest=attempt("ARRIVAL_ESTIMATED")
                    throw IllegalStateException("Synthetic lost successful reply")
                }
                method=="GET" -> latest
                else -> error("Unexpected request")
            }
        }
        coordinator.prepare("view",selection())
        assertEquals("ARRIVAL_ESTIMATED",coordinator.chooseFinish("view","ARRIVAL_ESTIMATE"))
        assertTrue(runCatching {coordinator.finish("view",JSONArray().put(rerouteBody().getJSONObject("fix")))}.isFailure)
        assertEquals("ARRIVAL_ESTIMATED",coordinator.chooseFinish("view","ABORTED"))
        assertEquals("ARRIVAL_ESTIMATED",coordinator.ended()!!.getString("state"))
        assertEquals("ARRIVAL_ESTIMATED",coordinator.finish("view").getString("state"))
        assertEquals(1,finishes)
    }

    @Test fun foregroundAndBackgroundArrivalUseOnePostWithOneFix() = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val reply = CompletableDeferred<Unit>()
        var writes = 0
        val coordinator = NativeMemberNavigation {path, method, body ->
            when (path) {
                prefix -> attempt("NAVIGATING")
                "$prefix/$id/guidance" -> bundle()
                "$prefix/$id/finish" -> {
                    assertEquals("POST", method)
                    assertEquals(1, body!!.getJSONArray("fixes").length())
                    writes++
                    entered.complete(Unit)
                    reply.await()
                    attempt("ARRIVAL_ESTIMATED")
                }
                else -> error("Unexpected request")
            }
        }
        coordinator.prepare("view", selection())
        coordinator.chooseFinish("view", "ARRIVAL_ESTIMATE")
        val background = async { coordinator.finish("view", JSONArray().put(rerouteBody().getJSONObject("fix"))) }
        entered.await()
        val foreground = async { coordinator.finish("view") }
        reply.complete(Unit)
        assertEquals(background.await().toString(), foreground.await().toString())
        assertEquals(1,writes)
    }

    @Test fun repeatedRerouteKeepsOriginalFixAndSeparatesStoredVersion()=runBlocking {
        var calls=0
        var original:String?=null
        val coordinator=NativeMemberNavigation {path,_,body ->
            when {
                path==prefix -> attempt("NAVIGATING")
                path.endsWith("/guidance") -> bundle()
                path.endsWith("/reroute") -> {
                    calls++
                    if(calls==1) {
                        assertEquals(89, body!!.getInt("course_deg"))
                        original=body.toString();throw IllegalStateException("Synthetic network loss")
                    }
                    assertEquals(original,body!!.toString())
                    JSONObject().put("request_id","reroute-one").put("attempt",attempt("READY",2,1)).put("bundle",bundle(2))
                }
                else -> attempt("NAVIGATING").put("supports_reroute_course", true)
            }
        }
        coordinator.prepare("view",selection())
        assertTrue(runCatching {coordinator.reroute("view",rerouteBody().put("course_deg",89))}.isFailure)
        val changed=rerouteBody().also {it.getJSONObject("fix").put("observed_at_ms",2000)}
        val response=coordinator.reroute("view",changed)
        assertEquals(2,coordinator.attempt!!.getInt("route_version"))
        assertEquals(1,response.getJSONObject("bundle").getInt("route_version"))
        assertEquals(1L,response.getLong("base_route_version"))
    }

    @Test fun failedReservationUsesLatestGenerationForNextRequest()=runBlocking {
        var latest=attempt("NAVIGATING")
        var calls=0
        val coordinator=NativeMemberNavigation {path,_,body ->
            when {
                path==prefix -> latest
                path.endsWith("/guidance") -> bundle()
                path.endsWith("/reroute") -> {
                    calls++
                    if(calls==1) {latest=attempt("REROUTING",1,1);throw IllegalStateException("Synthetic provider failure")}
                    assertEquals("Next retry must use server generation after failed reservation",1,body!!.getInt("generation"))
                    JSONObject().put("request_id","reroute-two").put("attempt",attempt("READY",2,2)).put("bundle",bundle(2))
                }
                else -> latest
            }
        }
        coordinator.prepare("view",selection())
        assertTrue(runCatching {coordinator.reroute("view",rerouteBody())}.isFailure)
        coordinator.reroute("view",rerouteBody("reroute-two"))
        assertEquals(2,coordinator.attempt!!.getInt("reroute_generation"))
    }

    @Test fun lostSuccessfulRerouteAdoptsCurrentBundleWithoutSecondProviderRequest()=runBlocking {
        var latest=attempt("NAVIGATING")
        var requests=0
        val coordinator=NativeMemberNavigation {path,_,_ ->
            when {
                path==prefix -> latest
                path.endsWith("/guidance") -> bundle(latest.getInt("route_version"))
                path.endsWith("/reroute") -> {
                    requests++;latest=attempt("READY",2,1)
                    throw IllegalStateException("Successful reroute reply lost")
                }
                else -> latest
            }
        }
        coordinator.prepare("view",selection())
        assertTrue(runCatching {coordinator.reroute("view",rerouteBody())}.isFailure)
        val response=coordinator.reroute("view",rerouteBody("new-retry"))
        assertEquals(1,requests)
        assertEquals(2,coordinator.attempt!!.getInt("route_version"))
        assertEquals("search-two",response.getJSONObject("bundle").getString("search_id"))
        assertEquals(1,response.getJSONObject("bundle").getInt("route_version"))
        // The server and coordinator can advance while a paused screen still has the old version.
        val resumed = coordinator.reroute("view",rerouteBody("resume-after-pause"))
        assertEquals(1, requests)
        assertEquals(1L, resumed.getLong("base_route_version"))
        assertEquals("search-two", resumed.getJSONObject("bundle").getString("search_id"))
    }

    @Test fun realLocalFixtureMemberCoordinatorRoundTrip()=runBlocking {
        val base=System.getenv("DRIVEUP_MEMBER_FIXTURE_URL")
        assumeTrue("Opt-in isolated FastAPI/SQLite fixture",base!=null)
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
        http("/health")
        val previous=http("$prefix/active").optJSONObject("attempt")
        if(previous!=null) http("$prefix/${previous.getString("id")}/finish","POST",JSONObject().put("route_version",previous.getInt("route_version")).put("outcome","ABORTED"))
        val route=http("/api/v1/routes/analyze","POST",JSONObject()
            .put("origin",JSONObject().put("latitude",37.0).put("longitude",127.0))
            .put("destination",JSONObject().put("latitude",37.002).put("longitude",127.0)))
        val coordinator=NativeMemberNavigation {path,method,body ->http(path,method,body)}
        val selection=JSONObject().put("request_id",UUID.randomUUID().toString()).put("search_id",route.getString("search_id"))
            .put("route_id",route.getJSONArray("routes").getJSONObject(0).getString("id"))
        coordinator.prepare("native-http-test",selection)
        coordinator.matched("native-http-test",1,JSONObject().put("latitude",37.0).put("longitude",127.0)
            .put("accuracy_m",5.0).put("observed_at_ms",System.currentTimeMillis()))
        coordinator.chooseFinish("native-http-test","ARRIVAL_ESTIMATE")
        val beforeGrowth=http("/api/v1/growth")
        val fixes=JSONArray().also {a ->for(age in listOf(300,200,100)) a.put(JSONObject().put("latitude",37.002).put("longitude",127.0)
            .put("accuracy_m",5.0).put("observed_at_ms",System.currentTimeMillis()-age))}
        val result=coordinator.finish("native-http-test",fixes)
        assertEquals("ARRIVAL_ESTIMATED",result.getString("state"))
        assertEquals("AWARDED",result.getString("reward_status"))
        assertEquals(20,result.getInt("awarded_xp"))
        assertEquals(result.toString(),coordinator.finish("native-http-test").toString())
        val retryBody=JSONObject().put("route_version",1).put("outcome","ARRIVAL_ESTIMATED").put("fixes",fixes)
        val retried=http("$prefix/${result.getString("id")}/finish","POST",retryBody)
        assertEquals(result.getString("completion_id"),retried.getString("completion_id"))
        assertEquals(20,retried.getInt("awarded_xp"))
        val growth=http("/api/v1/growth")
        assertEquals(beforeGrowth.getInt("xp")+20,growth.getInt("xp"))
        assertEquals(beforeGrowth.getInt("completed_sessions")+1,growth.getInt("completed_sessions"))
        assertTrue(http("$prefix/active").isNull("attempt"))
    }
}
