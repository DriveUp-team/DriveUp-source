package com.driveup.app.diagnostics

/** Captures a fresh reroute origin. The same subscription may keep the vehicle visible during an active member request. */
class RerouteFixCapture(private val locations: LiveRouteLocationSource,private val now: ()->Long) {
    var collecting=false;private set
    var ownsSubscription=false;private set
    private var generation=0L
    private var started=0L
    private var received=-1L
    private var good=-1L
    private var count=0
    var acceptedFixes: List<CapturedFix> = emptyList();private set
    enum class Rejection { NO_FIX, STALE, COARSE, MOCK, UNSTABLE, PERMISSION }
    var receivedCount = 0; private set
    var acceptedCount = 0; private set
    var lastRejection: Rejection? = Rejection.NO_FIX; private set
    private var completion: ((CapturedFix?)->Unit)?=null
    private fun precise()=try {locations.precise()} catch (_: RuntimeException) {false}
    fun start(requiredFixes: Int = 3, trackWhileRouting: Boolean = false, done: (CapturedFix?)->Unit) {
        require(requiredFixes == 1 || requiredFixes == 3)
        check(!collecting && !ownsSubscription)
        started=now();received=-1;good=-1;count=0;acceptedFixes=emptyList();completion=done
        receivedCount=0;acceptedCount=0;lastRejection=Rejection.NO_FIX
        if(!precise()) {lastRejection=Rejection.PERMISSION;finish(null);return}
        collecting=true;ownsSubscription=true;val request=++generation
        try {
            locations.subscribe({fix ->
                if(request==generation && collecting) {
                    receivedCount++
                    val time=now()
                    if(!precise()) {lastRejection=Rejection.PERMISSION;finish(null)}
                    else if(time<started || (completion != null && time-started>=15000)) {lastRejection=Rejection.STALE;finish(null)}
                    else if(fix.capturedMs>=started && fix.capturedMs>received) {
                        if(fix.capturedMs<=time) received=fix.capturedMs
                        val rejection=when {
                            fix.mocked -> Rejection.MOCK
                            fix.capturedMs>time || time-fix.capturedMs>5000 -> Rejection.STALE
                            !fix.accuracyM.isFinite() || fix.accuracyM<=0f || fix.accuracyM>30f -> Rejection.COARSE
                            !fix.latitude.isFinite() || !fix.longitude.isFinite() || fix.latitude !in -90.0..90.0 || fix.longitude !in -180.0..180.0 -> Rejection.UNSTABLE
                            else -> null
                        }
                        if(rejection!=null) {
                            lastRejection=rejection;count=0;good=-1;acceptedFixes=emptyList()
                        } else {
                            acceptedCount++
                            lastRejection=if(requiredFixes==3 && good>=0 && fix.capturedMs-good>3000) Rejection.UNSTABLE else null
                            count=if(good>=0 && fix.capturedMs-good<=3000) count+1 else 1
                            acceptedFixes=if(count==1) listOf(fix) else (acceptedFixes+fix).takeLast(3)
                            good=fix.capturedMs
                            if(count>=requiredFixes && completion != null) {
                                if (trackWhileRouting) {
                                    val submit = completion
                                    completion = null
                                    submit?.invoke(fix)
                                } else finish(fix)
                            }
                        }
                    } else lastRejection=if(fix.capturedMs<started) Rejection.STALE else Rejection.UNSTABLE
                }
            },{if(request==generation) finish(null)})
        } catch (_: RuntimeException) {finish(null)}
    }
    fun tick() {
        val time=now()
        if(collecting && !precise()) {lastRejection=Rejection.PERMISSION;finish(null)}
        else if(collecting && (time<started || (completion != null && time-started>=15000))) finish(null)
    }
    private fun finish(fix: CapturedFix?) {
        ++generation;collecting=false
        val done=completion;completion=null
        if(ownsSubscription) try {locations.unsubscribe();ownsSubscription=false} catch (_: RuntimeException) { }
        done?.invoke(if(ownsSubscription) null else fix)
    }
    fun stop() {finish(null)}
}
