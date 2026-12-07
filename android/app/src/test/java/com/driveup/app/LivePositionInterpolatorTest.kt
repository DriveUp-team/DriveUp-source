package com.driveup.app

import org.junit.Assert.*
import org.junit.Test

class LivePositionInterpolatorTest {
    private fun point(movement: Double) = MapPoint(37.0 + movement / 100_000.0, 127.0)

    @Test fun smoothConstantMotionBetweenGpsFixesWithNoExtrapolationAtAStop() {
        val motion = LivePositionInterpolator()
        motion.offer(point(0.0), 1000, 1200)
        assertNull(motion.progress(1200))
        motion.offer(point(0.0), 1000, 1200, 0.0)
        for (second in 2..4) {
            val previous = (second-2)*20.0
            val arrived = second*1000L+200
            motion.offer(point(previous+20), second*1000L, arrived, (previous+20)/100)
            for (quarter in 0..4) {
                assertEquals(point(previous+quarter*5).latitude,
                    motion.position(arrived+250*quarter)!!.latitude, 1e-10)
                assertEquals((previous+quarter*5)/100, motion.progress(arrived+250*quarter)!!, 1e-10)
            }
        }
        assertEquals(point(60.0),motion.position(6900))
    }

    @Test fun earlyFixRetargetsFromVisiblePositionAndAnOldFixCannotRewind() {
        val motion = LivePositionInterpolator()
        motion.offer(point(0.0),1000,1200)
        motion.offer(point(20.0),2000,2200)
        val shown = motion.position(2900)
        motion.offer(point(32.0),2800,2900)
        assertEquals(shown,motion.position(2900))
        motion.offer(point(-30.0),1500,3000)
        assertEquals(point(32.0),motion.position(3750))
        motion.offer(point(95.0),9800,9900)
        assertEquals(point(95.0),motion.position(9900))
        motion.reset()
        assertNull(motion.position(10000))
    }

    @Test fun changingRoadGeometryPreservesInterpolatedVehicleButDropsOldRouteProgress() {
        val motion = LivePositionInterpolator()
        motion.offer(point(0.0), 1000, 1000, 0.85)
        motion.offer(point(12.0), 2000, 2000, 0.95)
        val before = motion.position(2500)
        motion.clearProgress()
        assertEquals(before, motion.position(2500))
        assertNull(motion.progress(2500))
        motion.offer(point(18.0), 2500, 2500, 0.02)
        assertEquals(before, motion.position(2500))
        assertEquals(0.02, motion.progress(2500)!!, 1e-10)
    }
}
