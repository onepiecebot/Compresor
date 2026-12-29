package com.onepiecebot.compresor

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.PowerManager

/** Mantiene viva la app mientras comprime, aunque se salga de ella o se apague la pantalla. */
class Trabajo : Service() {
    private var despierto: PowerManager.WakeLock? = null

    override fun onBind(i: Intent?) = null

    override fun onStartCommand(i: Intent?, flags: Int, id: Int): Int {
        if (i?.action == CANCELAR) {
            MainActivity.actual?.js("document.getElementById('stop').click()")
            return START_NOT_STICKY
        }
        startForeground(1, aviso(this, "Trabajando…", -1), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        // Sin esto el procesador se duerme con la pantalla apagada
        if (despierto == null) {
            despierto = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "compresor:trabajo").apply { acquire(12 * 3600_000L) }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        despierto?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }

    companion object {
        const val CANCELAR = "cancelar"

        fun canales(c: Context) = c.getSystemService(NotificationManager::class.java).createNotificationChannels(
            listOf(
                NotificationChannel("progreso", "Progreso", NotificationManager.IMPORTANCE_LOW),
                NotificationChannel("fin", "Cola terminada", NotificationManager.IMPORTANCE_DEFAULT),
            ),
        )

        fun abrir(c: Context): PendingIntent = PendingIntent.getActivity(
            c, 0, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        fun aviso(c: Context, titulo: String, pct: Int): Notification = Notification.Builder(c, "progreso")
            .setSmallIcon(R.drawable.aviso)
            .setContentTitle(titulo)
            .setContentText(if (pct >= 0) "$pct %" else null)
            .setProgress(100, maxOf(pct, 0), pct < 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(abrir(c))
            .addAction(
                Notification.Action.Builder(
                    null, "Cancelar",
                    PendingIntent.getService(c, 1, Intent(c, Trabajo::class.java).setAction(CANCELAR), PendingIntent.FLAG_IMMUTABLE),
                ).build(),
            )
            .build()
    }
}
