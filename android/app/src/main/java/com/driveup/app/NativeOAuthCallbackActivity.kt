package com.driveup.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import androidx.annotation.MainThread
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import java.net.URI

/** Receives the configured HTTPS App Link and hands it to the current in-memory login. */
class NativeOAuthCallbackActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val callback = if (intent.action == Intent.ACTION_VIEW) intent.dataString
            ?.takeIf { it.length <= 10_000 }?.let { runCatching { URI(it) }.getOrNull() } else null
        intent = Intent()
        val target = redirect
        if (callback != null && target != null && callback.scheme == target.scheme &&
            callback.rawAuthority == target.rawAuthority && callback.rawPath == target.rawPath &&
            waiter?.complete(callback) == true) {
            startActivity(Intent(this, DesignPreviewActivity::class.java).addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP,
            ))
        }
        finish()
    }

    companion object {
        internal val redirect: URI? = if(BuildConfig.DEBUG && BuildConfig.ANDROID_OAUTH_LOCAL_RELAY) URI("driveup-local://auth/callback") else BuildConfig.ANDROID_OAUTH_HOST.takeIf(String::isNotEmpty)
            ?.let { URI("https://$it/auth/android/callback") }
        private var waiter: CompletableDeferred<URI>? = null

        @MainThread
        internal suspend fun awaitReturn(openBrowser: () -> Unit): URI {
            check(redirect != null && waiter?.isActive != true)
            val next = CompletableDeferred<URI>(currentCoroutineContext()[Job])
            waiter = next
            try {
                openBrowser()
                return next.await()
            } finally {
                next.cancel()
                if (waiter === next) waiter = null
            }
        }
    }
}
