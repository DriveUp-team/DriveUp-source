package com.driveup.app

import kotlinx.coroutines.*

/** Main-thread owner of one bounded preparation/reroute task. No server session semantics. */
class NativeGuidanceWork(private val timeoutMs: Long=65_000) {
    private data class Work(val owner: String,val task: Deferred<*>)
    private var pending: Work?=null
    suspend fun <T> run(owner: String,replace: Boolean=true,block: suspend ()->T): T = supervisorScope {
        require(owner.matches(Regex("[a-zA-Z0-9-]{1,80}")))
        check(replace || pending==null) {"안내 요청이 이미 진행 중입니다."}
        val task=async(start=CoroutineStart.LAZY) {withTimeout(timeoutMs) {block()}}
        val work=Work(owner,task)
        pending?.task?.cancel();pending=work;task.start()
        try {task.await()}
        catch(error: CancellationException) {
            // A stopped child gets an error reply; destruction still cancels the parent normally.
            currentCoroutineContext().ensureActive()
            throw IllegalStateException("안내 요청이 중지되거나 대기 시간이 초과됐습니다.")
        } finally {if(pending===work) pending=null}
    }
    fun cancel(owner: String) {if(pending?.owner==owner) cancelAll()}
    fun cancelAll() {val old=pending;pending=null;old?.task?.cancel()}
}
