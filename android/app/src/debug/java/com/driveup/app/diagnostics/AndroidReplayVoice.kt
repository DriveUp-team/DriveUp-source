package com.driveup.app.diagnostics

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

/** Android effects only. Never changes volume or installs/downloads voice data. */
@Suppress("OVERRIDE_DEPRECATION")
class AndroidReplayVoice(private val context: Context,
                         private val readyListener: ((Boolean) -> Unit)? = null,
                         private val completionListener: (() -> Unit)? = null) {
    val gate = ReplayVoiceGate()
    private val main = Handler(Looper.getMainLooper())
    private var arrivalVoice: AndroidReplayVoice? = null

    private fun cancelArrival() { arrivalVoice?.close(); arrivalVoice = null }
    fun mute(value: Boolean) { if (value) cancelArrival(); gate.mute(value) }

    /** A terminal phrase can finish after the route TTS and GPS have been released. */
    fun announceArrival(token: ReplayToken, text: String) {
        cancelArrival()
        lateinit var speaker: AndroidReplayVoice
        val release = Runnable { if (arrivalVoice === speaker) cancelArrival() }
        speaker = AndroidReplayVoice(context, { ready ->
            if (arrivalVoice === speaker && ready) {
                speaker.gate.activate(token)
                if (!speaker.gate.speak(token, "destination", "ARRIVAL", text)) release.run()
            } else release.run()
        }, { main.removeCallbacks(release); release.run() })
        arrivalVoice = speaker
        main.postDelayed(release, 12000)
        speaker.initialize()
    }
    fun initialize() {
        cancelArrival()
        val request = gate.beginInitialization()
        var tts: TextToSpeech? = null
        var disposed = false
        val engine = object : ReplaySpeechEngine {
            override fun speak(text: String, utteranceId: String): Boolean = try {
                text.length < TextToSpeech.getMaxSpeechInputLength() &&
                    // ReplayVoiceGate submits one utterance at a time and explicitly stops on navigation boundaries.
                    tts?.speak(text, TextToSpeech.QUEUE_ADD, null, utteranceId) == TextToSpeech.SUCCESS
            } catch (_: Exception) { false }
            override fun stop() { try { tts?.stop() } catch (_: Exception) { } }
            override fun shutdown() { if (!disposed) { tts?.shutdown();disposed=true;tts=null } }
        }
        try {
            tts = TextToSpeech(context.applicationContext) { result ->
                main.post {
                    val ready = try {
                        val current = tts
                        if (result != TextToSpeech.SUCCESS || current == null || current.setLanguage(Locale.KOREAN) < TextToSpeech.LANG_AVAILABLE) false
                        else {
                            val voice = current.voices?.filter { it.locale.language == "ko" && !it.isNetworkConnectionRequired &&
                                !it.features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) }
                                ?.sortedBy { if (it.locale.country == "KR") 0 else 1 }?.firstOrNull()
                            voice != null && current.setVoice(voice) == TextToSpeech.SUCCESS
                        }
                    } catch (_: Exception) { false }
                    gate.initialized(request, engine, ready)
                    readyListener?.invoke(ready && gate.ready)
                }
            }
            gate.pending(request, engine)
            tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String?) { main.post { gate.event(id) } }
                override fun onDone(id: String?) { main.post { if (gate.event(id, done = true)) completionListener?.invoke() } }
                override fun onStop(id: String?, interrupted: Boolean) {
                    main.post { if (gate.interrupted(id)) completionListener?.invoke() }
                }
                @Deprecated("Android callback")
                override fun onError(id: String?) { main.post { if (gate.event(id, failed = true)) completionListener?.invoke() } }
                override fun onError(id: String?, code: Int) { main.post { if (gate.event(id, failed = true)) completionListener?.invoke() } }
            })
        } catch (_: Exception) { gate.initialized(request, engine, false); readyListener?.invoke(false) }
    }
    fun close() { gate.close() }
}
