package com.driveup.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Main-thread permission handoff only. No location collection or automatic restart. */
class NativeOriginPermission(
    private val launch: ()->Unit,
    private val foreground: ()->Boolean,
    private val generation: ()->Int,
    private val precise: ()->Boolean,
) {
    private data class Pending(val id: String,val generation: Int,val done: CompletableDeferred<Unit>,var returned: Boolean=false)
    private var pending: Pending?=null
    // Keep this latch after cancellation until the OS result arrives. A late result must not
    // be assigned to a newer permission request.
    private var dialogOpen=false
    suspend fun request(id: String) {
        require(id.matches(Regex("[a-zA-Z0-9-]{1,80}")))
        check(foreground())
        check(pending==null) {"위치 권한 확인이 진행 중이에요."}
        if(precise()) return
        check(!dialogOpen) {"이전 위치 권한 창을 먼저 닫아 주세요."}
        val work=Pending(id,generation(),CompletableDeferred())
        pending=work;dialogOpen=true
        var launched=false
        try {
            launch();launched=true
            try {withTimeout(45_000) {work.done.await()}}
            catch(_: TimeoutCancellationException) {currentCoroutineContext().ensureActive();throw IllegalStateException("위치 권한 확인 시간이 초과됐어요.")}
            check(pending===work && foreground() && generation()==work.generation) {"위치 권한 요청이 중지됐어요."}
        } finally {
            if(!launched) dialogOpen=false
            if(pending===work) pending=null
        }
    }
    fun returned() {
        dialogOpen=false
        pending?.returned=true
        resumed()
    }
    fun resumed() {
        val work=pending ?: return
        if(generation()!=work.generation) {invalidate();return}
        if(work.returned && foreground()) work.done.complete(Unit)
    }
    fun cancel(id: String) {if(pending?.id==id) invalidate()}
    fun invalidate() {
        val work=pending;pending=null
        work?.done?.completeExceptionally(IllegalStateException("위치 권한 요청이 중지됐어요."))
    }
}
