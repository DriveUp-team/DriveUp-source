package com.driveup.app.diagnostics

import org.junit.Assert.*
import org.junit.Test

class RouteProgressProbeTest {
    private fun bundle(points: List<SavedGeometryPoint> = listOf(SavedGeometryPoint(127.0,37.0),SavedGeometryPoint(127.0,37.01))) =
        SavedReplaySelection("search","r",1,"2026-10-29",points,emptyList(),1100.0,100.0)
    private fun fix(t: Long, y: Double=37.00001, accuracy: Float=5f, bearing: Float?=0f, mock: Boolean=false) =
        CapturedFix(y,127.0,t,accuracy,2f,bearing,mock)
    @Test fun threeFreshFixesRequiredAndGeometryProgressIsMonotonic() {
        val p=RouteProgressProbe(); val token=p.start(bundle())
        assertFalse(p.accept(token,fix(1000),1000,true)); assertNull(p.result.progressM)
        assertFalse(p.accept(token,fix(2000,37.00002),2000,true))
        assertTrue(p.accept(token,fix(3000,37.00003),3000,true)); assertEquals("MATCHED",p.result.state)
        val old=p.result.progressM!!
        assertTrue(p.accept(token,fix(4000,37.00002),4000,true)); assertTrue(p.result.progressM!!>=old)
    }
    @Test fun inaccurateOldFutureMockAndPermissionInputsNeverMatch() {
        for (f in listOf(fix(1000,accuracy=40f),fix(1000,mock=true),fix(1000,bearing=180f),fix(1000,bearing=null),fix(9000))) {
            val p=RouteProgressProbe(); val token=p.start(bundle())
            assertFalse(p.accept(token,f,2000,true)); assertNull(p.result.progressM)
        }
        val p=RouteProgressProbe(); val token=p.start(bundle())
        assertFalse(p.accept(token,fix(1000),9000,true)); assertFalse(p.accept(token,fix(10000),10000,false))
    }
    @Test fun stopVersionChangeAndOldTokenCannotReviveProgress() {
        val p=RouteProgressProbe(); val old=p.start(bundle()); p.stop()
        assertFalse(p.accept(old,fix(1000),1000,true)); assertEquals("STOPPED",p.result.state)
        val next=p.start(bundle().copy(version=2))
        assertFalse(p.accept(old,fix(2000),2000,true)); assertEquals(2L,next.version)
        assertFalse(p.accept(next,fix(2000),2000,true)); assertFalse(p.accept(next,fix(2000),2000,true))
    }
    @Test fun staleGapRequiresManualRestartAndClearsVisibleProgress() {
        val p=RouteProgressProbe(); val token=p.start(bundle())
        (1..3).forEach { p.accept(token,fix(it*1000L),it*1000L,true) }
        p.tick(9000); assertNull(p.result.progressM); assertEquals("UNCERTAIN",p.result.state)
        assertFalse(p.accept(token,fix(10000),10000,true)); assertNull(p.result.progressM)
    }
    @Test fun memberJoinsMidRouteAndRecoversAfterGpsGapWithoutRestart() {
        val probe = RouteProgressProbe().apply { continuousLive = true }
        val route = probe.start(bundle())
        for (t in 1..3) probe.accept(route, fix(t * 1000L, 37.005), t * 1000L, true)
        assertEquals("MATCHED", probe.result.state)
        val progress = probe.result.progressM!!
        probe.tick(10000)
        assertEquals("UNCERTAIN", probe.result.state)
        assertFalse(probe.requiresRestart)
        for (t in 10..12) probe.accept(route, fix(t * 1000L, 37.005, bearing = null), t * 1000L, true)
        assertEquals(progress, probe.result.progressM!!, 0.001)
        assertTrue(probe.accept(route, fix(13000, 37.00523, bearing = null).copy(speedMps = 26f), 13000, true))
        assertTrue(probe.result.progressM!! > progress)
        assertEquals(route, probe.token)
    }

    @Test fun middleJoinBackwardJumpAndOffRouteAreHeld() {
        val p=RouteProgressProbe(); val token=p.start(bundle())
        assertFalse(p.accept(token,fix(1000,37.005),1000,true))
        p.accept(token,fix(2000),2000,true)
        assertFalse(p.accept(token,fix(3000,37.004),3000,true)); assertNull(p.result.progressM)
        assertFalse(p.accept(token,fix(4000).copy(longitude=127.01),4000,true))
        val fresh=p.start(bundle())
        p.accept(fresh,fix(5000,37.0002),5000,true)
        assertFalse(p.accept(fresh,fix(6000,37.0),6000,true))
        assertTrue(p.result.reason.contains("역방향"))
    }
    @Test fun nearbyNonAdjacentRouteSegmentsAreAmbiguousEvenWithHeading() {
        val p=RouteProgressProbe()
        val token=p.start(bundle(listOf(SavedGeometryPoint(127.0,37.0),SavedGeometryPoint(127.0,37.01),
            SavedGeometryPoint(127.0001,37.01),SavedGeometryPoint(127.0001,37.0))))
        assertFalse(p.accept(token,fix(1000),1000,true)); assertTrue(p.result.reason.contains("모호"))
    }
    @Test fun memberJoinsTheCorrectLegOfAReturnRoadWhenDrivingButHoldsAtRest() {
        val path=bundle(listOf(SavedGeometryPoint(127.0,37.0),SavedGeometryPoint(127.0,37.01),
            SavedGeometryPoint(127.0001,37.01),SavedGeometryPoint(127.0001,37.0)))
        val p=RouteProgressProbe().apply {continuousLive=true}
        val token=p.start(path)
        fun sample(t: Long,speed: Float)=fix(t,37.0045+t*0.00000005,bearing=0f)
            .copy(longitude=127.00006,accuracyM=8f,speedMps=speed)
        for(t in 1..3) p.accept(token,sample(t*1000L,0f),t*1000L,true)
        assertNull(p.result.progressM)
        for(t in 4..6) p.accept(token,sample(t*1000L,7f),t*1000L,true)
        assertEquals("MATCHED",p.result.state);assertEquals(0.0,requireNotNull(p.result.heading),0.001)
        assertTrue(requireNotNull(p.result.progressM)<1000)
    }
    @Test fun interchangeDoesNotLoseItsMatchOrJumpToTheFarSideOfALoopWhenCourseIsUnavailable() {
        val scale = 6371008.8 * Math.PI / 180
        val metresPerDegreeEast = scale * kotlin.math.cos(Math.toRadians(37.0))
        fun point(x: Int, y: Int) = SavedGeometryPoint(127.0 + x / metresPerDegreeEast, 37.0 + y / scale)
        val ramp = bundle(listOf(point(0, 0), point(0, 150), point(110, 150), point(110, 100), point(-50, 100)))
        val probe = RouteProgressProbe().apply { continuousLive = true }
        val token = probe.start(ramp)
        fun receive(t: Long, x: Int, y: Int): Boolean {
            val p = point(x, y)
            return probe.accept(token, CapturedFix(p.latitude, p.longitude, t, 4f, 15f, null, false), t, true)
        }
        assertFalse(receive(1000, 0, 45))
        assertFalse(receive(2000, 0, 60))
        assertTrue(receive(3000, 0, 78))
        // GPS is slightly nearer the later east-west section of the route.
        assertTrue(receive(4000, 3, 99))
        assertEquals(99.0, requireNotNull(probe.result.progressM), 0.1)
        assertEquals(0.0, requireNotNull(probe.result.heading), 0.1)
        assertTrue(receive(5000, 0, 116))
        assertEquals(116.0, requireNotNull(probe.result.progressM), 0.1)
        // After a long gap it is no longer safe to assume that the same road is under the GPS point.
        assertFalse(receive(20000, 0, 100))
        assertTrue(probe.result.ambiguousRoad)
    }
    @Test fun storedRouteCanAcquireOnlyAtItsActualGeometryStart() {
        val path=System.getProperty("driveup.privateGuidance")
        org.junit.Assume.assumeTrue(path != null && java.io.File(path).exists())
        val stored=SavedReplaySelection.parse(java.io.File(path!!).readText())
        val p=RouteProgressProbe(); val token=p.start(stored)
        val first=stored.geometry.first()
        for(i in 1..3) p.accept(token,CapturedFix(first.latitude,first.longitude,i*1000L,1f,0f,null,false),i*1000L,true)
        assertEquals("MATCHED",p.result.state)
        assertEquals(stored.routeId,token.routeId); assertEquals(stored.version,token.version)
        p.stop(); assertNull(p.result.progressM)
    }
    @Test fun repeatedJunctionIsNotSilentlyMatchedToNearestOccurrence() {
        val p=RouteProgressProbe()
        val token=p.start(bundle(listOf(SavedGeometryPoint(127.0,37.0),SavedGeometryPoint(127.0,37.01),
            SavedGeometryPoint(127.01,37.01),SavedGeometryPoint(127.0,37.0))))
        assertFalse(p.accept(token,fix(1000),1000,true)); assertNull(p.result.progressM)
    }
}
