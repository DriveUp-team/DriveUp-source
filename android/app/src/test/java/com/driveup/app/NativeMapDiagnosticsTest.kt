package com.driveup.app

import com.kakao.vectormap.MapAuthException
import com.kakao.vectormap.MapTimeoutException
import com.kakao.vectormap.RenderViewException
import org.junit.Assert.*
import org.junit.Test

class NativeMapDiagnosticsTest {
    @Test fun onlyFixedCategoriesAndAuthNumericCodeAreExposed() {
        val secret="private-key https://private.test/coords?token=do-not-expose"
        assertEquals("AUTH" to 401,NativeMapDiagnostics.classify(MapAuthException(401,secret)))
        assertEquals("TIMEOUT" to null,NativeMapDiagnostics.classify(MapTimeoutException(secret)))
        assertEquals("RENDER_VIEW" to null,NativeMapDiagnostics.classify(RenderViewException(secret)))
        assertEquals("SDK_ERROR" to null,NativeMapDiagnostics.classify(IllegalStateException(secret)))
    }
    @Test fun missingConfigurationIsExplicitAndHasNoSecretFields() {
        val diagnostic=NativeMapDiagnostics()
        assertEquals("ABSENT",diagnostic.snapshot().getString("phase"))
        diagnostic.missingKey()
        val state=diagnostic.snapshot()
        assertTrue(state.getBoolean("failed"));assertEquals("KEY_MISSING",state.getString("error_kind"))
        assertTrue(state.isNull("error_code"));assertFalse(state.has("message"));assertFalse(state.has("key"))
    }
}
