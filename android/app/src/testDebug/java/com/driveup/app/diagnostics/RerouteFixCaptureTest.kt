package com.driveup.app.diagnostics

import org.junit.Assert.*
import org.junit.Test

class RerouteFixCaptureTest {
    private class Locations : LiveRouteLocationSource {
        var allowed=true;var failRemove=false;var failSubscribe=false;var subscriptions=0;var removals=0
        lateinit var fix: (CapturedFix)->Unit
        lateinit var unavailable: ()->Unit
        override fun precise()=allowed
        override fun subscribe(onFix: (CapturedFix)->Unit,onUnavailable: ()->Unit) {
            subscriptions++;fix=onFix;unavailable=onUnavailable;if(failSubscribe) error("synthetic")
        }
        override fun unsubscribe() {removals++;if(failRemove) error("synthetic")}
    }
    private class Rig {
        var now=10000L;val locations=Locations();val capture=RerouteFixCapture(locations) {now}
        val results=mutableListOf<CapturedFix?>()
        fun start(requiredFixes: Int=3)=capture.start(requiredFixes) {results.add(it)}
        fun send(accuracy: Float=1f,mocked: Boolean=false) {now+=1000;locations.fix(CapturedFix(37.0,127.0,now,accuracy,0f,null,mocked))}
    }
    @Test fun oneFreshOriginCompletesWithoutWaitingForArrivalOrRerouteEvidence() {
        val origin=Rig();origin.start(requiredFixes=1);origin.send()
        assertNotNull(origin.results.single());assertEquals(1,origin.locations.removals)
        assertEquals(1,origin.capture.receivedCount);assertEquals(1,origin.capture.acceptedCount)
        assertNull(origin.capture.lastRejection)
        val arrival=Rig();arrival.start(requiredFixes=3);arrival.send();arrival.send()
        assertTrue(arrival.results.isEmpty());assertTrue(arrival.capture.collecting)
        arrival.send();assertNotNull(arrival.results.single());assertEquals(3,arrival.capture.acceptedFixes.size)
    }
    @Test fun singleOriginStillRejectsCachedStaleCoarseZeroAccuracyAndMockFixes() {
        val r=Rig();r.start(requiredFixes=1)
        r.locations.fix(CapturedFix(37.0,127.0,9000,1f,0f,null,false))
        assertEquals(RerouteFixCapture.Rejection.STALE,r.capture.lastRejection)
        r.now=16000;r.locations.fix(CapturedFix(37.0,127.0,10000,1f,0f,null,false))
        assertEquals(RerouteFixCapture.Rejection.STALE,r.capture.lastRejection)
        r.send(accuracy=31f);assertEquals(RerouteFixCapture.Rejection.COARSE,r.capture.lastRejection)
        r.send(accuracy=0f);assertEquals(RerouteFixCapture.Rejection.COARSE,r.capture.lastRejection)
        r.send(mocked=true);assertEquals(RerouteFixCapture.Rejection.MOCK,r.capture.lastRejection)
        assertTrue(r.results.isEmpty());assertEquals(5,r.capture.receivedCount);assertEquals(0,r.capture.acceptedCount)
        r.send();assertNotNull(r.results.single());assertEquals(1,r.capture.acceptedCount)
    }
    @Test fun diagnosticsDistinguishNoFixPermissionAndUnstableSequence() {
        val empty=Rig();empty.start();empty.now+=15000;empty.capture.tick()
        assertEquals(0,empty.capture.receivedCount);assertEquals(RerouteFixCapture.Rejection.NO_FIX,empty.capture.lastRejection)
        val denied=Rig();denied.locations.allowed=false;denied.start()
        assertEquals(RerouteFixCapture.Rejection.PERMISSION,denied.capture.lastRejection)
        val unstable=Rig();unstable.start();unstable.send();unstable.now+=3000;unstable.send()
        assertEquals(RerouteFixCapture.Rejection.UNSTABLE,unstable.capture.lastRejection)
        assertEquals(2,unstable.capture.acceptedCount);assertEquals(1,unstable.capture.acceptedFixes.size)
        assertTrue(unstable.results.isEmpty())
    }
    @Test fun needsThreeNewQualityFixesAndUnsubscribesBeforeDelivery() {
        val r=Rig();r.start();r.send();r.send();assertTrue(r.results.isEmpty())
        r.send();assertEquals(1,r.results.size);assertNotNull(r.results[0])
        assertFalse(r.capture.collecting);assertFalse(r.capture.ownsSubscription);assertEquals(1,r.locations.removals)
        r.locations.fix(r.results[0]!!);assertEquals(1,r.results.size)
    }
    @Test fun staleMockPoorAndDuplicateInputsCannotComplete() {
        val r=Rig();r.start();r.locations.fix(CapturedFix(37.0,127.0,9000,1f,0f,null,false))
        r.send();r.locations.fix(CapturedFix(37.0,127.0,r.now,1f,0f,null,false))
        r.send(accuracy=50f);r.send();r.send(mocked=true);r.send();r.send()
        assertTrue(r.results.isEmpty());r.send();assertNotNull(r.results.single())
    }
    @Test fun timeoutPermissionAndProviderLossStopWithoutAFix() {
        val timed=Rig();timed.start();timed.now+=15000;timed.capture.tick()
        assertNull(timed.results.single());assertFalse(timed.capture.ownsSubscription)
        val denied=Rig();denied.locations.allowed=false;denied.start();assertNull(denied.results.single());assertEquals(0,denied.locations.subscriptions)
        val revoked=Rig();revoked.start();revoked.locations.allowed=false;revoked.capture.tick();assertNull(revoked.results.single())
        val lost=Rig();lost.start();lost.locations.unavailable();assertNull(lost.results.single());assertEquals(1,lost.locations.removals)
    }
    @Test fun failedRemovalCannotDeliverOriginOrCreateAnotherSubscription() {
        val r=Rig();r.start();r.locations.failRemove=true;repeat(3) {r.send()}
        assertNull(r.results.single());assertTrue(r.capture.ownsSubscription)
        try {r.start();fail()} catch (_: IllegalStateException) { }
        assertEquals(1,r.locations.subscriptions)
        r.locations.failRemove=false;r.capture.stop();assertFalse(r.capture.ownsSubscription)
        r.start();assertEquals(2,r.locations.subscriptions)
    }
    @Test fun cancellationAndPartialRegistrationInvalidateLateCallbacks() {
        val r=Rig();r.start();val old=r.locations.fix;r.capture.stop();r.start()
        repeat(3) {r.now+=1000;old(CapturedFix(37.0,127.0,r.now,1f,0f,null,false))}
        assertEquals(1,r.results.size);repeat(3) {r.send()};assertEquals(2,r.results.size)
        val partial=Rig();partial.locations.failSubscribe=true;partial.start()
        assertNull(partial.results.single());assertFalse(partial.capture.ownsSubscription);assertEquals(1,partial.locations.removals)
    }
}
