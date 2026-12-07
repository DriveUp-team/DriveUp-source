package com.driveup.app.diagnostics

interface ReplaySpeechEngine {
    fun speak(text: String, utteranceId: String): Boolean
    fun stop()
    fun shutdown()
}
interface ReplayVoice {
    val ready: Boolean
    fun activate(token: ReplayToken)
    fun speak(token: ReplayToken, guideId: String, stage: String, text: String): Boolean
    /** Buffered voices resolve the phrase against current route progress at playback time. */
    fun speakLatest(token: ReplayToken, guideId: String, stage: String, phrase: () -> String?): Boolean =
        phrase()?.let { speak(token, guideId, stage, it) } ?: false
    fun speakSafetyCue(token: ReplayToken, cueId: String, text: String): Boolean = speak(token, cueId, "SAFETY", text)
    fun discardPending(token: ReplayToken) {}
    fun cancel()
}

/** Main-thread gate. Never queues speech while initialization is pending. */
class ReplayVoiceGate : ReplayVoice {
    private var generation = 0L
    private var serial = 0L
    private var engine: ReplaySpeechEngine? = null
    private var initializingEngine: ReplaySpeechEngine? = null
    private val cleanupEngines = linkedSetOf<ReplaySpeechEngine>()
    val cleanupPending: Boolean get() = cleanupEngines.isNotEmpty()
    private var token: ReplayToken? = null
    private var utterance: String? = null
    private var speedWarning = false
    private var nextPhrase: (() -> String?)? = null
    val speaking: Boolean get() = utterance != null
    var silenceSpeedChime: (() -> Unit)? = null
    private val spoken = mutableSetOf<Triple<ReplayToken, String, String>>()
    var status = "음성 안내 시작 전"; private set
    var muted = false; private set
    override val ready: Boolean get() = !cleanupPending && (muted || engine != null)
    fun beginInitialization(): Long {
        close(); check(!cleanupPending) { "음성 안내를 종료하고 있어요." };status = "음성 안내 준비 중"
        return generation
    }
    fun pending(request: Long, value: ReplaySpeechEngine) {
        if (request != generation) retire(value) else initializingEngine = value
    }
    fun initialized(request: Long, value: ReplaySpeechEngine, koreanOfflineReady: Boolean) {
        if (request != generation) { retire(value); return }
        initializingEngine = null
        if (!koreanOfflineReady) {
            retire(value); if(!cleanupPending) status = "휴대폰 설정에서 한국어 안내 음성을 확인해 주세요."; return
        }
        engine = value; status = if (muted) "음소거" else "음성 안내 켜짐"
    }
    fun mute(value: Boolean) { if (value == muted) return; if (value) silenceSpeedChime?.invoke(); cancel(); muted = value; if(!cleanupPending) status = if (value) "음소거" else if (engine != null) "음성 안내 켜짐" else "한국어 안내 음성을 사용할 수 없어요." }
    override fun activate(token: ReplayToken) {
        if (this.token == token) return
        cancel(); spoken.clear()
        if(cleanupPending) return
        this.token = token
    }
    override fun speak(token: ReplayToken, guideId: String, stage: String, text: String): Boolean =
        text.isNotBlank() && speakLatest(token, guideId, stage) { text }

    override fun speakSafetyCue(token: ReplayToken, cueId: String, text: String): Boolean {
        if (speaking || muted) return false
        return speak(token, cueId, "SAFETY", text)
    }

    override fun discardPending(token: ReplayToken) { if (token == this.token) nextPhrase = null }

    override fun speakLatest(token: ReplayToken, guideId: String, stage: String, phrase: () -> String?): Boolean {
        if (token != this.token || !ready) return false
        if (!spoken.add(Triple(token, guideId, stage))) return false
        if (muted) { status = "음소거"; return true }
        if (speaking && !speedWarning) {
            nextPhrase = phrase
            return true
        }
        if (speedWarning) cancel()
        if (!ready || engine == null) return false
        return speakManeuver(phrase)
    }

    private fun speakManeuver(phrase: () -> String?): Boolean {
        val text = phrase()?.takeIf { it.isNotBlank() } ?: return false
        silenceSpeedChime?.invoke()
        return deliver(text)
    }

    fun speakSpeedWarning(limitKmh: Int): Boolean {
        if (limitKmh !in 10..130 || token == null || speaking || muted || !ready) return false
        return deliver("제한속도는 시속 ${limitKmh}킬로미터입니다. 속도를 줄여 주세요.", isSpeedWarning = true)
    }

    private fun deliver(text: String, isSpeedWarning: Boolean = false): Boolean {
        val id = "replay-$generation-${++serial}"
        utterance = id
        speedWarning = isSpeedWarning
        val accepted = try { engine?.speak(text, id) == true } catch (_: RuntimeException) { false }
        if (!accepted) { utterance = null; speedWarning = false; status = "음성 안내를 재생하지 못했어요." }
        else status = "음성 안내 중"
        return accepted
    }
    fun event(id: String?, failed: Boolean = false, done: Boolean = false): Boolean {
        if (id == null || id != utterance) return false
        status = when { failed -> "음성 안내를 재생하지 못했어요."; done -> "음성 안내 켜짐"; else -> "음성 안내 중" }
        if (failed || done) {
            utterance = null
            speedWarning = false
            val pending = nextPhrase
            nextPhrase = null
            if (pending != null && !muted && ready) speakManeuver(pending)
        }
        return true
    }
    fun interrupted(id: String?): Boolean {
        if (id == null || id != utterance) return false
        nextPhrase = null
        return event(id, done = true)
    }
    override fun cancel() {
        if (utterance != null) status = "음성 안내 켜짐"
        utterance = null
        speedWarning = false
        nextPhrase = null
        try { engine?.stop() } catch (_: RuntimeException) { close() }
    }
    private fun retire(value: ReplaySpeechEngine) {
        cleanupEngines.add(value)
        try { value.stop() } catch (_: RuntimeException) { }
        try { value.shutdown();cleanupEngines.remove(value) } catch (_: RuntimeException) { }
        if(cleanupPending) status="음성 안내를 종료하지 못했어요."
    }
    fun close() {
        silenceSpeedChime?.invoke()
        ++generation;utterance=null;speedWarning=false;nextPhrase=null;token=null;spoken.clear()
        val targets=(cleanupEngines+listOfNotNull(engine,initializingEngine)).toSet()
        initializingEngine=null;engine=null
        targets.forEach { retire(it) }
        status = if(cleanupPending) "음성 안내를 종료하지 못했어요." else "음성 안내 종료"
    }
}
