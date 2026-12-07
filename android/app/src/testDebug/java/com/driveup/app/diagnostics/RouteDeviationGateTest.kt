package com.driveup.app.diagnostics

import org.junit.Assert.*
import org.junit.Test

class RouteDeviationGateTest {
    private val token=MatchToken(1,"synthetic","route",1,ProbeSource.LIVE)
    private fun fix(t: Long,accuracy: Float=5f)=CapturedFix(37.0,127.001,t,accuracy,0f,null,false)
    private fun observe(g: RouteDeviationGate,t: Long,distance: Double=60.0) = g.observe(token,fix(t),t,true,distance)
    @Test fun isolatedSpikeAndAccuracyMarginCannotConfirm() {
        val g=RouteDeviationGate();g.start(token)
        observe(g,1000);observe(g,2000,0.0);observe(g,3000);observe(g,4000)
        assertFalse(g.confirmed)
        observe(g,5000,54.0);observe(g,6000);observe(g,7000)
        assertFalse(g.confirmed);observe(g,8000);assertTrue(g.confirmed)
    }
    @Test fun badQualitySourceAndStalenessResetConsecutiveCount() {
        for(bad in listOf(fix(2000,40f),fix(2000).copy(mocked=true),fix(2000).copy(latitude=Double.NaN))) {
            val g=RouteDeviationGate();g.start(token);observe(g,1000)
            g.observe(token,bad,2000,true,100.0)
            observe(g,3000);observe(g,4000);assertFalse(g.confirmed)
        }
        val g=RouteDeviationGate();g.start(token);observe(g,1000)
        g.observe(token,fix(2000),8000,true,100.0)
        observe(g,9000);observe(g,10000);assertFalse(g.confirmed)
        g.observe(token,fix(11000),11000,false,100.0)
        observe(g,12000);observe(g,13000);assertFalse(g.confirmed)
    }
    @Test fun duplicatesOldTokenAndLongGapNeverCountAsThreeFixes() {
        val g=RouteDeviationGate();g.start(token)
        repeat(3) { observe(g,1000) };assertFalse(g.confirmed)
        g.observe(token.copy(version=2),fix(2000),2000,true,100.0)
        observe(g,3000);assertFalse(g.confirmed)
        observe(g,7000);observe(g,8000);assertFalse(g.confirmed)
        observe(g,9000);assertTrue(g.confirmed)
    }
    @Test fun futureTimestampDoesNotPoisonWatermarkAndNewStartClearsLatch() {
        val g=RouteDeviationGate();g.start(token);observe(g,1000)
        g.observe(token,fix(900000),2000,true,100.0)
        observe(g,3000);observe(g,4000);assertFalse(g.confirmed)
        observe(g,5000);assertTrue(g.confirmed)
        g.stop();observe(g,6000);assertFalse(g.confirmed)
        g.start(token);observe(g,7000);assertFalse(g.confirmed)
    }
}
