package com.driveup.app.diagnostics

/** Public framework fused provider is available from API 31; GPS remains the fallback. */
internal object LiveLocationProviderPolicy {
    fun select(apiLevel: Int, fusedEnabled: Boolean, gpsEnabled: Boolean): String? = when {
        apiLevel >= 31 && fusedEnabled -> "fused"
        gpsEnabled -> "gps"
        else -> null
    }
}
