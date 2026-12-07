package com.driveup.app.diagnostics

import android.content.Context
import android.os.SystemClock
import com.driveup.app.NativeGuidancePreview
import org.json.JSONObject

/** Android effects adapter. Only the in-app debug bridge creates this implementation. */
class AndroidGuidancePreview(context: Context) : NativeGuidancePreview {
    private val voice = AndroidReplayVoice(context)
    private val session = GuidancePreviewSession(voice.gate, voice::initialize, voice::close,
        LegacyPreviewLocation(context)) { SystemClock.elapsedRealtime() }
    override val routeId get() = session.routeId
    override fun load(text: String) = session.load(text)
    override fun command(action: String, payload: JSONObject) = session.command(action,payload)
    override fun pause() = session.pause()
    override fun close() = session.close()
}
