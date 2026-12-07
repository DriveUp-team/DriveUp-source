package com.driveup.app.diagnostics

/** Confirm sustained deviation before replacing a route. */
class RouteDeviationGate {
    private var token: MatchToken?=null
    private var received=-1L
    private var lastFar=-1L
    private var count=0
    var confirmed=false;private set
    var confirmedFix: CapturedFix?=null;private set
    fun start(value: MatchToken) { stop();token=value }
    fun observe(value: MatchToken,fix: CapturedFix,now: Long,precise: Boolean,distanceM: Double?, travelingOpposite: Boolean = false, acquiringMemberRoute: Boolean = false) {
        if(value!=token || fix.capturedMs<=received || confirmed) return
        if(fix.capturedMs<0 || fix.capturedMs>now) { count=0;lastFar=-1;return }
        received=fix.capturedMs
        val valid=precise && fix.capturedMs>=0 && now>=fix.capturedMs &&
            ProbeGate.fresh(now-fix.capturedMs,fix.accuracyM) && fix.mocked==(value.source==ProbeSource.REPLAY) &&
            fix.latitude.isFinite() && fix.longitude.isFinite() && fix.latitude in -90.0..90.0 && fix.longitude in -180.0..180.0 &&
            distanceM!=null && distanceM.isFinite() && distanceM>=0
        val outside = distanceM != null && if (acquiringMemberRoute)
            fix.accuracyM > 0 && distanceM > MEMBER_MATCH_RADIUS_M
        else distanceM >= 50.0 + fix.accuracyM
        if(!valid || (!travelingOpposite && !outside)) { count=0;lastFar=-1;return }
        count=if(lastFar>=0 && fix.capturedMs-lastFar<=3000) count+1 else 1
        lastFar=fix.capturedMs;confirmed=count>=3
        if(confirmed) confirmedFix=fix
    }
    fun stop() { token=null;received=-1;lastFar=-1;count=0;confirmed=false;confirmedFix=null }
}
