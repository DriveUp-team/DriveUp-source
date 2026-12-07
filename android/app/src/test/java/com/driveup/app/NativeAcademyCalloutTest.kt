package com.driveup.app

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NativeAcademyCalloutTest {
    private val near = MapPoint(37.1, 127.2)
    private val far = MapPoint(37.5, 127.5)
    private val a = NativeAcademyPin("a", near, "학교", "720,000원")
    private val b = NativeAcademyPin("b", far, "학원", "미공시")
    private val state = NativeAcademyMap("test", listOf(a, b), null, null, null, null)

    @Test fun nearbySearchOrActualVisibleWidthTriggersSchoolBubbles() {
        assertTrue(useAcademyCallouts(false, 20_000f))
        assertFalse(useAcademyCallouts(false, 20_001f))
        assertTrue(useAcademyCallouts(true, 45_000f))
        assertTrue(useAcademyCallouts(true, null))
        assertFalse(useAcademyCallouts(false, null))
        assertFalse(useAcademyCallouts(false, Float.NaN))
        assertFalse(useAcademyCallouts(false, 0f))
    }

    @Test fun feesSelectionAndReorderingDoNotRefitTheCamera() {
        assertTrue(state.copy(pins = listOf(b, a.copy(feeLabel = "780,000원")), selected = "a").hasSameArea(state))
        assertFalse(state.copy(pins = listOf(a.copy(point = far), b)).hasSameArea(state))
        assertFalse(state.copy(origin = near).hasSameArea(state))
        assertFalse(state.copy(owner = "other").hasSameArea(state))
    }

    @Test fun groupsUseBubbleFootprintOnlyAtDetailedScale() {
        assertTrue(academyPinsOverlap(75f, 40f, true))
        assertFalse(academyPinsOverlap(75f, 40f, false))
        assertTrue(academyPinsOverlap(20f, 10f, false))
        assertFalse(academyPinsOverlap(88f, 0f, true))
        assertFalse(academyPinsOverlap(0f, 52f, true))
    }

    @Test fun nationwideMapEnvelopeAndSelectedLocationReachTheAcademyParser() {
        val point = JSONObject().put("latitude", near.latitude).put("longitude", near.longitude)
        val pins = org.json.JSONArray()
        val schoolCount = 336
        repeat(schoolCount) { index ->
            pins.put(JSONObject().put("id", "10000-$index").put("point", point)
                .put("name", "운전면허 자동차운전전문학원 $index").put("feeLabel", "720,000원"))
        }
        val focus = JSONObject().put("point", point).put("sequence", 1)
        val selected = "10000-${schoolCount - 1}"
        val payload = JSONObject().put("owner", "academy").put("pins", pins).put("location", point)
            .put("focus", focus).put("selected", selected)
        val envelope = JSONObject().put("id", "request").put("action", "map.academies").put("payload", payload).toString()
        val bytes = envelope.toByteArray(Charsets.UTF_8).size
        assertTrue(envelope.length > 32_768)
        assertTrue(bytes > envelope.length)
        assertTrue(bridgeActionFits("map.academies", envelope.length, bytes))
        val parsed = NativeAcademyMap.parse(JSONObject(envelope).getJSONObject("payload"))
        assertEquals(schoolCount, parsed.pins.size)
        assertEquals(selected, parsed.selected)
        assertEquals(near, parsed.location)
        assertEquals(near, parsed.focus?.point)
    }

    @Test fun onlyTheAcademyActionGetsTheDedicatedUtf8Allowance() {
        assertTrue(bridgeActionFits("map.academies", 100_000, 256 * 1024))
        assertFalse(bridgeActionFits("map.academies", 100_000, 256 * 1024 + 1))
        assertTrue(bridgeActionFits("map.routes", 300_000, 800_000))
        assertFalse(bridgeActionFits("map.routes", 3_000_000, NativeRouteState.MAX_BYTES + 1))
        assertTrue(bridgeActionFits("map.layout", 32_768, 75_000))
        assertFalse(bridgeActionFits("map.layout", 32_769, 75_000))
    }

    @Test fun bridgeAcceptsCurrentLabelsAndOlderPins() {
        val payload = JSONObject("""{"owner":"map","pins":[
            {"id":"a","point":{"latitude":37.1,"longitude":127.2},"name":"학교","feeLabel":"720,000원"},
            {"id":"b","point":{"latitude":37.5,"longitude":127.5}}]}""")
        val pins = NativeAcademyMap.parse(payload).pins
        assertEquals(a, pins[0])
        assertEquals("", pins[1].name)
        assertEquals("", pins[1].feeLabel)
    }

    @Test fun searchAreaAndDeviceFixRemainIndependent() {
        val point = JSONObject().put("latitude", near.latitude).put("longitude", near.longitude)
        val payload = JSONObject().put("owner", "test").put("pins", org.json.JSONArray()).put("origin", point)
        assertNull(NativeAcademyMap.parse(payload).location)
        assertEquals(near, NativeAcademyMap.parse(payload.put("location", point)).location)
        assertNull(NativeAcademyMap.parse(payload.put("location", JSONObject.NULL)).location)
    }
}
