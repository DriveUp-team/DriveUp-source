package com.driveup.app

import org.junit.Assert.*
import org.junit.Test

class LiveMapHeadingTest {
    @Test fun turnsThroughNorthByTheShortestArc() {
        assertEquals(2.0, shortestHeadingTurn(359.0, 1.0), 0.0)
        assertEquals(-2.0, shortestHeadingTurn(1.0, 359.0), 0.0)
        assertTrue(smoothMapHeading(359.0, 1.0, 0.033) > 359.0)
        assertTrue(smoothMapHeading(1.0, 359.0, 0.033) < 1.0)
    }

    @Test fun aSharpTurnIsSpreadOverSeveralFrames() {
        var heading = 30.0
        repeat(15) {
            val next = smoothMapHeading(heading, 120.0, 0.033)
            assertTrue(next > heading && next - heading <= 64 * 0.033 + 0.001)
            heading = next
        }
        assertTrue(heading in 60.0..62.0)
        repeat(150) { heading = smoothMapHeading(heading, 120.0, 0.033) }
        assertEquals(120.0, heading, 0.02)
    }

    @Test fun rotationSpeedIsConsistentAcrossScreenRefreshRates() {
        fun afterTwoSeconds(rate: Int): Double {
            var angle=335.0
            repeat(rate*2) { angle=smoothMapHeading(angle, 65.0, 1.0/rate) }
            return angle
        }
        assertEquals(afterTwoSeconds(30), afterTwoSeconds(60), 0.2)
        assertTrue(afterTwoSeconds(60) in 58.0..65.0)
    }

    @Test fun bothFlatAndVerticalPhonesHaveAForwardDirection() {
        val flat = floatArrayOf(1f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 1f)
        val upright = floatArrayOf(1f, 0f, 0f, 0f, 0f, -1f, 0f, 1f, 0f)
        assertEquals(355.0, compassHeading(flat, -5f)!!, 0.0001)
        assertEquals(355.0, compassHeading(upright, -5f)!!, 0.0001)
    }

    @Test fun arrowUsesTravelCourseThenRoadDirectionThenLastReliableHeading() {
        assertEquals(120.0, navigationArrowHeading(120.0, 90.0, 45.0)!!, 0.0)
        assertEquals(90.0, navigationArrowHeading(null, 90.0, 45.0)!!, 0.0)
        assertEquals(45.0, navigationArrowHeading(null, null, 45.0)!!, 0.0)
        assertNull(navigationArrowHeading(null, null, null))
    }

    @Test fun slowOrImpreciseGpsDoesNotSupplyBearing() {
        assertNull(locationCourse(0f, 1f, 90f))
        assertNull(locationCourse(10f, 30f, 90f))
        assertNull(locationCourse(10f, 5f, null))
        assertEquals(95.0, locationCourse(10f, 5f, 95f)!!, 0.0001)
    }
    @Test fun southboundDriverSeesTheRoadAheadBeforeMatchingAndSmoothlyReturnsToRoadUp() {
        assertEquals(181.0, navigationCameraHeading(null, 181.0, 0.0, false, 0.0), 0.0)
        val acquiring = navigationCameraHeading(null, 185.0, 181.0, true, 0.05)
        assertTrue(acquiring in 181.01..185.0)
        val matched = navigationCameraHeading(160.0, 190.0, acquiring, true, 0.05)
        assertTrue(matched < acquiring && acquiring - matched <= 64 * 0.05)
        assertEquals(matched, navigationCameraHeading(null, null, matched, true, 0.1), 0.0)
    }
}
