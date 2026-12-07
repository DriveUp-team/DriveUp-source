package com.driveup.app.diagnostics

import org.junit.Assert.*
import org.junit.Test

class ProbeGateTest {
    @Test fun stopRejectsLateLocationAndVoice() {
        val gate = ProbeGate(); val old = gate.start()
        assertTrue(gate.accepts(old)); gate.stop()
        assertFalse(gate.accepts(old)); assertFalse(gate.claimSpeech(old))
        val next = gate.start()
        assertFalse(gate.accepts(old)); assertTrue(gate.accepts(next))
    }
    @Test fun duplicateSpeechOnlyResetsOnNewTrialOrFailure() {
        val gate = ProbeGate(); val token = gate.start()
        assertTrue(gate.claimSpeech(token)); assertFalse(gate.claimSpeech(token))
        gate.speechFailed(token); assertTrue(gate.claimSpeech(token))
        val next = gate.start()
        assertTrue(gate.claimSpeech(next)); gate.speechFailed(token)
        assertFalse(gate.claimSpeech(next))
    }
    @Test fun qualityBoundariesAreExplicitAndNotArrival() {
        assertTrue(ProbeGate.fresh(5000, 30f))
        assertFalse(ProbeGate.fresh(5001, 30f))
        assertFalse(ProbeGate.fresh(-1, 1f))
        assertFalse(ProbeGate.fresh(0, Float.NaN))
        assertFalse(ProbeGate.fresh(0, 30.1f))
    }
}
