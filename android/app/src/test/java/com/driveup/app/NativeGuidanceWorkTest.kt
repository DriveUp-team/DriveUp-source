package com.driveup.app

import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class NativeGuidanceWorkTest {
    @Test fun ownerCancellationStopsWaitingAndReturnsAnError()=runBlocking {
        val gate=NativeGuidanceWork();val started=CompletableDeferred<Unit>();var released=false
        val job=async {runCatching {gate.run("view") {try {started.complete(Unit);awaitCancellation()} finally {released=true}}}}
        started.await();gate.cancel("view")
        assertTrue(withTimeout(1000) {job.await()}.exceptionOrNull() is IllegalStateException);assertTrue(released)
    }
    @Test fun oldCancellationAndOldFinallyCannotClearNewWork()=runBlocking {
        val gate=NativeGuidanceWork();val oldStarted=CompletableDeferred<Unit>();val newStarted=CompletableDeferred<Unit>();val release=CompletableDeferred<Int>()
        val old=async {runCatching {gate.run("old") {oldStarted.complete(Unit);awaitCancellation()}}};oldStarted.await()
        val next=async {runCatching {gate.run("new") {newStarted.complete(Unit);release.await()}}};newStarted.await();old.await()
        gate.cancel("old");assertTrue(next.isActive)
        gate.cancel("new");assertTrue(next.await().exceptionOrNull() is IllegalStateException)
    }
    @Test fun duplicateRerouteCannotReplacePendingRequest()=runBlocking {
        val gate=NativeGuidanceWork();val started=CompletableDeferred<Unit>();val release=CompletableDeferred<Int>()
        val first=async {gate.run("view",replace=false) {started.complete(Unit);release.await()}};started.await()
        assertTrue(runCatching {gate.run("view",replace=false) {99}}.exceptionOrNull() is IllegalStateException)
        assertTrue(first.isActive);release.complete(7);assertEquals(7,first.await())
    }
    @Test fun boundedWaitDoesNotBlockFollowingRequest()=runBlocking {
        val gate=NativeGuidanceWork(25)
        assertTrue(runCatching {gate.run("view") {awaitCancellation()}}.exceptionOrNull() is IllegalStateException)
        assertEquals(9,gate.run("view") {9})
    }
    @Test fun parentCancellationIsNotConvertedToOrdinaryFailure()=runBlocking {
        val gate=NativeGuidanceWork();val started=CompletableDeferred<Unit>();var released=false
        val job=launch {try {gate.run("view") {started.complete(Unit);awaitCancellation()};fail()} finally {released=true}}
        started.await();job.cancelAndJoin();assertTrue(job.isCancelled);assertTrue(released)
        assertEquals(4,gate.run("next") {4})
    }
}
