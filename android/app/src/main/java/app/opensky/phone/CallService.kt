package app.opensky.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/** Shows that Opensky is connected while the screen is off or another app is open. */
class CallService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == HANG_UP) {
            Remote.hangUp()
            stopSelf()
            return START_NOT_STICKY
        }
        val note = note()
        if (Build.VERSION.SDK_INT >= 30) startForeground(1, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        else startForeground(1, note)
        return START_NOT_STICKY
    }

    // Swiped away. Nothing keeps listening after that.
    override fun onTaskRemoved(rootIntent: Intent?) {
        Remote.hangUp()
        stopSelf()
    }

    private fun note(): Notification {
        val channel = NotificationChannel("call", getString(R.string.connected), NotificationManager.IMPORTANCE_LOW)
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val end =
            PendingIntent.getService(
                this,
                1,
                Intent(this, CallService::class.java).setAction(HANG_UP),
                PendingIntent.FLAG_IMMUTABLE,
            )
        return Notification.Builder(this, "call")
            .setSmallIcon(R.drawable.ic_mic)
            .setContentTitle(getString(R.string.connected_to, Remote.name))
            .setContentText(getString(R.string.connected_detail))
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, getString(R.string.disconnect), end).build())
            .setOngoing(true)
            .build()
    }

    companion object {
        const val HANG_UP = "app.opensky.phone.HANG_UP"
    }
}
