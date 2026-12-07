package com.driveup.app.diagnostics

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONObject
import java.util.UUID
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** In-memory, explicit-start only. No GPS, tokens, route text or destination in the notification. */
class BackgroundGuidanceService : Service() {
    private data class Request(val token: String, val host: DebugNativeGuidanceHost, val owner: String,
        val payload: JSONObject, val continuation: CancellableContinuation<JSONObject>)
    companion object {
        private const val CHANNEL="driveup-guidance"
        private const val NOTIFICATION=1041
        private var pending: Request?=null
        private var running: BackgroundGuidanceService?=null
        suspend fun start(context: Context, host: DebugNativeGuidanceHost, owner: String, payload: JSONObject): JSONObject =
            suspendCancellableCoroutine { continuation ->
                check(Looper.myLooper()==Looper.getMainLooper())
                check(pending==null && running==null) {"기존 백그라운드 안내를 먼저 중지해 주세요."}
                check(NotificationManagerCompat.from(context).areNotificationsEnabled()) {"알림을 허용한 뒤 다시 시작해 주세요."}
                check(context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED)
                val request=Request(UUID.randomUUID().toString(),host,owner,JSONObject(payload.toString()),continuation)
                pending=request
                continuation.invokeOnCancellation { Handler(Looper.getMainLooper()).post {cancel(request.token)} }
                try {context.startForegroundService(Intent(context,BackgroundGuidanceService::class.java).putExtra("token",request.token))}
                catch(error: RuntimeException) {pending=null;continuation.resumeWithException(error)}
            }
        private fun cancel(token: String) {
            if(pending?.token==token) {pending?.continuation?.cancel();pending=null}
            running?.takeIf {it.request?.token==token}?.finish(true)
        }
        fun stop(host: DebugNativeGuidanceHost) {
            pending?.takeIf {it.host===host}?.let {cancel(it.token)}
            running?.takeIf {it.request?.host===host}?.finish(true)
        }
    }
    private var request: Request?=null
    private var cleaning=false
    private var destroying=false
    private var wake: PowerManager.WakeLock?=null
    private var wakeAt=0L
    private val handler=Handler(Looper.getMainLooper())
    private val pulse=object: Runnable {
        override fun run() {
            val current=request ?: return
            if(cleaning) {finish(true);return}
            val notifications=getSystemService(NotificationManager::class.java)
            if(!NotificationManagerCompat.from(this@BackgroundGuidanceService).areNotificationsEnabled() ||
                notifications.getNotificationChannel(CHANNEL)?.importance==NotificationManager.IMPORTANCE_NONE) {finish(true);return}
            if(!current.host.servicePulse(current.owner)) {finish(false);return}
            if(SystemClock.elapsedRealtime()-wakeAt>=30000) holdWake()
            handler.postDelayed(this,1000)
        }
    }
    override fun onBind(intent: Intent?): IBinder?=null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val token=intent?.getStringExtra("token")
        if(intent?.action=="STOP") {
            if(request?.token==token) finish(true) else if(request==null) stopSelf(startId)
            return START_NOT_STICKY
        }
        // A stale launch cannot replace or stop a newer service owner.
        if(request!=null) return START_NOT_STICKY
        val next=pending?.takeIf {it.token==token && it.continuation.isActive}
        if(next==null) {stopSelf(startId);return START_NOT_STICKY}
        pending=null;request=next;running=this
        try {
            val manager=getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(NotificationChannel(CHANNEL,"DriveUp 안내",NotificationManager.IMPORTANCE_LOW))
            check(manager.getNotificationChannel(CHANNEL).importance!=NotificationManager.IMPORTANCE_NONE)
            ServiceCompat.startForeground(this,NOTIFICATION,notification(next.token),
                if(Build.VERSION.SDK_INT>=29) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0)
            holdWake()
            val state=next.host.serviceStarted(next.owner,next.payload)
            check(state.optBoolean("background_active")) {"백그라운드 안내 시작을 확인하지 못했어요."}
            next.continuation.resume(state)
            handler.postDelayed(pulse,1000)
        } catch(error: RuntimeException) {
            finish(true)
            if(next.continuation.isActive) next.continuation.resumeWithException(error)
        }
        return START_NOT_STICKY
    }
    private fun notification(token: String): Notification {
        val stop=Intent(this,BackgroundGuidanceService::class.java).setAction("STOP")
            .setData(Uri.parse("driveup-background:$token")).putExtra("token",token)
        val action=PendingIntent.getService(this,0,stop,PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return NotificationCompat.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_menu_directions)
            .setContentTitle(if(cleaning) "DriveUp 안내 중지 · 자원 정리 중" else "DriveUp 안내 실행 중")
            .setContentText(if(cleaning) "위치·음성 해제를 다시 확인하고 있어요." else "화면이 꺼져도 안내해요. 경로 이탈 시 새 경로를 확인해요.")
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOngoing(true).setOnlyAlertOnce(true).addAction(0,"안내 중지",action).build()
    }
    private fun finish(stopGuidance: Boolean) {
        val current=request
        request=null
        handler.removeCallbacks(pulse)
        if(running===this) running=null
        val pendingCleanup=current?.host?.serviceEnded(stopGuidance)==true
        if(pendingCleanup && !destroying) {
            request=current;running=this;cleaning=true
            getSystemService(NotificationManager::class.java).notify(NOTIFICATION,notification(current.token))
            holdWake();handler.postDelayed(pulse,1000)
            return
        }
        wake?.let {if(it.isHeld) it.release()};wake=null
        cleaning=false
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }
    private fun holdWake() {
        val lock=wake ?: getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"DriveUp:guidance").apply {setReferenceCounted(false)}.also {wake=it}
        lock.acquire(60000);wakeAt=SystemClock.elapsedRealtime()
    }
    override fun onTaskRemoved(rootIntent: Intent?) {finish(true);super.onTaskRemoved(rootIntent)}
    override fun onDestroy() {destroying=true;finish(true);super.onDestroy()}
}
