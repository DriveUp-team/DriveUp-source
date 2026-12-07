package com.driveup.app

/** Hiding a map stops presentation work, but must not cancel an explicit record finalization. */
internal class NativeNavigationWork {
    private val guidance = NativeGuidanceWork()
    private val finishing = NativeGuidanceWork()
    private var finishOwner: String? = null

    suspend fun <T> run(owner: String, replace: Boolean = true, block: suspend () -> T): T {
        check(finishOwner == null) { "안내 종료를 확인하고 있습니다." }
        return guidance.run(owner, replace, block)
    }
    suspend fun <T> finish(owner: String, block: suspend () -> T): T {
        check(finishOwner == null) { "안내 종료를 확인하고 있습니다." }
        guidance.cancelAll()
        finishOwner = owner
        try { return finishing.run(owner, replace = false, block = block) }
        finally { finishOwner = null }
    }
    fun isFinishing(owner: String) = finishOwner == owner
    fun presentationLost(owner: String) { guidance.cancel(owner) }
    fun cancel(owner: String) { guidance.cancel(owner); finishing.cancel(owner) }
    fun cancelAll() { guidance.cancelAll(); finishing.cancelAll() }
}
