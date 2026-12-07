package com.driveup.app

import org.junit.Assert.*
import org.junit.Test

class OriginLocationPolicyTest {
    @Test fun onlyFreshAccurateActualFixesCanBecomeAnOrigin() {
        assertTrue(OriginLocationPolicy.valid(37.0,127.0,12f,500,false))
        assertTrue(OriginLocationPolicy.valid(37.0,127.0,200f,30_000,false))
        assertFalse(OriginLocationPolicy.valid(37.0,127.0,200.1f,100,false))
        assertFalse(OriginLocationPolicy.valid(37.0,127.0,12f,30_001,false))
        assertFalse(OriginLocationPolicy.valid(37.0,127.0,12f,-1,false))
        assertFalse(OriginLocationPolicy.valid(37.0,127.0,12f,0,true))
        assertFalse(OriginLocationPolicy.valid(Double.NaN,127.0,12f,0,false))
        assertFalse(OriginLocationPolicy.valid(91.0,127.0,12f,0,false))
        assertFalse(OriginLocationPolicy.valid(37.0,181.0,12f,0,false))
        assertFalse(OriginLocationPolicy.valid(37.0,127.0,Float.NaN,0,false))
    }
}
