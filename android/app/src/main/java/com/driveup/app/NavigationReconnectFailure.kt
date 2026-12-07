package com.driveup.app

import android.util.Log
import java.io.IOException
import java.net.SocketTimeoutException

internal data class NavigationReconnectFailure(val reason: String, val status: Int?, val retryable: Boolean) {
    companion object {
        fun from(error: Exception): NavigationReconnectFailure = when (error) {
            is SocketTimeoutException -> NavigationReconnectFailure("TIMEOUT", null, true)
            is IOException -> NavigationReconnectFailure("NETWORK_IO", null, true)
            is MemberHttpException -> {
                val reason = error.navigationReason ?: when (error.status) {
                    408, 504 -> "TIMEOUT"
                    401, 403 -> "AUTH_REQUIRED"
                    409 -> "CONFLICT_UNSPECIFIED"
                    429 -> "RETRY_LATER"
                    in 500..599 -> "SERVER_ERROR"
                    else -> "HTTP_ERROR"
                }
                NavigationReconnectFailure(reason, error.status, error.status in setOf(408, 429) || error.status >= 500)
            }
            else -> NavigationReconnectFailure("LOCAL_STATE", null, false)
        }
    }
}

/** The diagnostic contains only an operation, an allowlisted reason, HTTP status and elapsed time. */
internal fun logNavigationReconnect(operation: String, error: Exception, elapsedMs: Long): NavigationReconnectFailure {
    val failure = NavigationReconnectFailure.from(error)
    Log.w("DriveUpNavReconnect", "operation=$operation reason=${failure.reason} status=${failure.status ?: "-"} elapsed_ms=$elapsedMs")
    return failure
}
