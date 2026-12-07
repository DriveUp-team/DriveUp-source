package com.driveup.app

import org.junit.Assert.*
import org.junit.Test

class GuidanceMapPositionTest {
    private val a=MapPoint(37.0,127.0)
    private val state=NativeRouteState("view",1,"REAL",routes=listOf(MapCandidate("route",listOf(a,MapPoint(37.001,127.0)))),selectedRouteId="route")
    private val position=GuidanceMapPosition("view","route",1,"LIVE",a,1000)
    @Test fun acceptedFixMustBelongToTheSelectedMapOwnerAndRoute() {
        assertTrue(positionMatchesMap(position,state))
        for(p in listOf(position.copy(owner="old"),position.copy(routeId="other"),position.copy(version=0),position.copy(source="MOCK"),position.copy(point=MapPoint(Double.NaN,127.0)))) assertFalse(positionMatchesMap(p,state))
        assertFalse(positionMatchesMap(position,state.copy(source="MOCK")))
    }
    @Test fun replayRemainsAnExplicitPositionSource() {
        assertTrue(positionMatchesMap(position.copy(source="REPLAY"),state))
        assertFalse(positionMatchesMap(position.copy(source="NONE"),state))
    }
    @Test fun geometryMayLagOnlyAnOwnersLiveVehicleWithoutRouteInstructions() {
        val oldMap = state.copy(guidanceVersion=1)
        val next = position.copy(routeId="replacement", version=2)
        assertTrue(vehicleDuringRouteChange(next, oldMap))
        assertTrue(vehicleDuringRouteChange(next, oldMap.copy(routes=emptyList(),selectedRouteId=null)))
        assertFalse(vehicleDuringRouteChange(position, oldMap.copy(guidanceVersion=2)))
        assertFalse(vehicleDuringRouteChange(next.copy(owner="other"), oldMap))
        assertFalse(vehicleDuringRouteChange(next.copy(progress=.2), oldMap))
        assertFalse(vehicleDuringRouteChange(next.copy(upcomingTurn=a), oldMap))
        assertFalse(vehicleDuringRouteChange(next.copy(source="REPLAY"), oldMap))
    }
}
