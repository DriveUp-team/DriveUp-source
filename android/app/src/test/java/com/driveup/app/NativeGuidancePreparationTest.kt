package com.driveup.app

import org.junit.Assert.*
import org.junit.Test

class NativeGuidancePreparationTest {
    @Test fun onlyLatestViewCanReceivePreparation() {
        val p=NativeGuidancePreparation();val first=p.begin("first");val second=p.begin("second")
        assertFalse(p.current("first",first));assertTrue(p.current("second",second))
    }
    @Test fun oldCleanupDoesNotCancelNewView() {
        val p=NativeGuidancePreparation();p.begin("first");val second=p.begin("second")
        p.cancel("first");assertTrue(p.current("second",second))
        p.cancel("second");assertFalse(p.current("second",second))
    }
    @Test fun pauseInvalidatesEvenTheSameViewIdentity() {
        val p=NativeGuidancePreparation();val old=p.begin("view");p.invalidate();val fresh=p.begin("view")
        assertFalse(p.current("view",old));assertTrue(p.current("view",fresh))
    }
}
