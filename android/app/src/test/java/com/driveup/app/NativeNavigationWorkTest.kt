package com.driveup.app

import kotlinx.coroutines.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NativeNavigationWorkTest {
    @Test fun hidingMapDuringFirstFinishStillWritesOneAbortedRecord() = runBlocking {
        val work=NativeNavigationWork()
        val recovering=CompletableDeferred<Unit>();val response=CompletableDeferred<Unit>()
        val id="00000000-0000-0000-0000-000000000001"
        var server=JSONObject().put("id",id).put("route_version",1).put("location_source","LIVE").put("state","READY")
        var finishing=false;var writes=0
        val member=NativeMemberNavigation { path,method,body ->
            when {
                path==NativeMemberNavigation.PATH -> server
                path.endsWith("/guidance") -> JSONObject().put("navigation_attempt_id",id).put("route_version",1)
                path.endsWith("/finish") -> {
                    assertEquals("POST",method);assertEquals("ABORTED",body!!.getString("outcome"))
                    assertFalse(body.has("fixes"));writes++
                    server=JSONObject(server.toString()).put("state","ABORTED").put("completion_kind","ABORTED")
                    server
                }
                else -> {if(finishing) {recovering.complete(Unit);response.await()};server}
            }
        }
        member.prepare("view",JSONObject().put("search_id","search").put("route_id","route"))
        val job=async {work.finish("view") {
            member.chooseFinish("view","ABORTED");finishing=true
            member.ended() ?: member.finish("view")
        }}
        recovering.await()
        // React's exit panel unmounts the map while the explicit finish GET is suspended.
        work.presentationLost("view")
        assertTrue(work.isFinishing("view"));assertTrue(job.isActive);assertEquals(0,writes)
        response.complete(Unit)
        assertEquals("ABORTED",job.await().getString("state"));assertEquals(1,writes)
        assertFalse(work.isFinishing("view"))
    }
    @Test fun mapHideCancelsPresentationButCloseAndLifecycleCancelFinalization() = runBlocking {
        val work=NativeNavigationWork();val entered=CompletableDeferred<Unit>()
        val presentation=async {runCatching {work.run("view") {entered.complete(Unit);awaitCancellation()}}}
        entered.await();work.presentationLost("view")
        assertTrue(presentation.await().exceptionOrNull() is IllegalStateException)
        for(cancelAll in listOf(false,true)) {
            val pending=CompletableDeferred<Unit>();var cleaned=false
            val finish=async {runCatching {work.finish("view") {try {pending.complete(Unit);awaitCancellation()} finally {cleaned=true}}}}
            pending.await()
            if(cancelAll) work.cancelAll() else work.cancel("view")
            assertTrue(finish.await().exceptionOrNull() is IllegalStateException)
            assertTrue(cleaned);assertFalse(work.isFinishing("view"))
        }
    }
    @Test fun finishCancelsAlreadyPendingPreparationForAnotherOwner() = runBlocking {
        val work=NativeNavigationWork();val preparing=CompletableDeferred<Unit>();val finishing=CompletableDeferred<Unit>();val release=CompletableDeferred<Int>()
        val preparation=async {runCatching {work.run("other-view") {preparing.complete(Unit);awaitCancellation()}}}
        preparing.await()
        val finish=async {work.finish("view") {finishing.complete(Unit);release.await()}}
        finishing.await()
        assertTrue(preparation.await().exceptionOrNull() is IllegalStateException)
        assertTrue(work.isFinishing("view"));release.complete(1);assertEquals(1,finish.await())
    }
    @Test fun pendingFinishRejectsReplacementAndWrongOwnerCannotCancelIt() = runBlocking {
        val work=NativeNavigationWork();val entered=CompletableDeferred<Unit>();val release=CompletableDeferred<Int>()
        val first=async {work.finish("view") {entered.complete(Unit);release.await()}}
        entered.await()
        assertTrue(runCatching {work.run("next") {1}}.isFailure)
        assertTrue(runCatching {work.finish("view") {2}}.isFailure)
        work.cancel("old");assertTrue(first.isActive)
        release.complete(7);assertEquals(7,first.await())
        assertEquals(9,work.run("next") {9})
    }
}
