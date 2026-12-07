package com.driveup.app.diagnostics

import java.io.File
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class StoredGuidanceReplayTest {
    @Test fun persistedHttpSelectionUsesEveryGuideAndRejectsStaleWork() {
        val path = System.getProperty("driveup.privateStoredGuidance")
        assumeTrue(path != null && File(path).exists())
        val text = File(path!!).readText()
        val json = JSONObject(text)
        val value = SavedReplaySelection.parse(text)
        assertEquals("REAL", json.getString("route_source"))
        assertEquals("REPLAY", json.getString("location_source"))
        assertEquals("UNKNOWN", value.observedDate)
        assertNotNull(value.receivedAt)
        val list = json.getJSONArray("guides")
        assertEquals(list.length(), value.guides.size)
        value.guides.forEachIndexed { index, guide ->
            assertEquals(list.getJSONObject(index).getString("text"), guide.text)
            assertEquals(list.getJSONObject(index).getInt("geometry_index"), guide.geometryIndex)
        }
        var now = 1000L
        val driver = SavedReplayDriver { ++now }
        val old = driver.beginLoad()
        val latest = driver.beginLoad()
        assertFalse(driver.load(old, text))
        assertTrue(driver.load(latest, text))
        driver.start()
        val token = driver.controller.token!!
        assertEquals(value.routeId, token.routeId)
        assertEquals(value.version, token.version)
        value.guides.indices.forEach { assertTrue(driver.step(it)); assertFalse(driver.step(it)) }
        assertEquals(value.guides.size, driver.voiceEvents)
        driver.stop()
        assertFalse(driver.subscribed)
        assertNull(driver.currentGuide)
        assertEquals("", driver.lastVoice)
        assertFalse(driver.step(0))
        assertFalse(driver.load(latest, text))
        assertFalse(driver.controller.voice(token, value.guides[0].id, "NEAR", ++now))
        driver.start()
        assertNotEquals(token, driver.controller.token)
        assertEquals(ReplayGuidanceState.READY, driver.controller.state)
    }

    @Test fun normalizedListCannotDisagreeWithSpokenSource() {
        val path = System.getProperty("driveup.privateStoredGuidance")
        assumeTrue(path != null && File(path).exists())
        val json = JSONObject(File(path!!).readText())
        json.getJSONArray("guides").getJSONObject(0).put("text", "different text")
        try { SavedReplaySelection.parse(json.toString()); fail("disagreement accepted") }
        catch (_: IllegalArgumentException) { }
    }
}
