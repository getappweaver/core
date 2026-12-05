package org.appweaver.probe

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.Handler
import android.os.Binder
import android.os.IBinder
import android.os.Looper
import android.os.Parcel
import android.os.ParcelFileDescriptor
import android.os.Process
import android.system.OsConstants
import org.json.JSONObject

internal class MeshVpnService : VpnService() {
    private var tun: ParcelFileDescriptor? = null
    private val handler = Handler(Looper.getMainLooper())
    private var session: JSONObject? = null
    private var errorText: String? = null
    private var stopping = false
    private var requestId: String? = null
    @Volatile private var snapshot = "{}"

    private val control = object : Binder() {
        override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
            if (getCallingUid() != Process.myUid()) return false
            when (code) {
                STATUS -> reply?.writeString(snapshot)
                STOP -> handler.post { beginStop() }
                KILL -> Process.killProcess(Process.myPid())
                else -> return super.onTransact(code, data, reply, flags)
            }
            return true
        }
    }

    override fun onBind(intent: Intent?): IBinder? =
        if (intent?.action == CONTROL) control else super.onBind(intent)

    private fun publish(info: JSONObject = JSONObject(NativeFips.status())) {
        snapshot = info.put("session", session ?: JSONObject.NULL)
            .put("requestId", requestId).put("error", errorText).put("stopping", stopping).toString()
    }
    private val watch = object : Runnable {
        override fun run() {
            val info = JSONObject(NativeFips.status())
            if (info.optBoolean("running")) {
                publish(info)
                handler.postDelayed(this, 250)
            } else {
                errorText = info.optString("state").takeIf { it.startsWith("Error:") }
                closeTunnel()
                stopping = false
                publish(info)
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (session != null || stopping) return START_NOT_STICKY
        requestId = intent?.getStringExtra(REQUEST)
        errorText = null
        try {
            startForeground(1, notification())
            val launch = requireNotNull(intent)
            val input = JSONObject(requireNotNull(launch.getStringExtra(SETTINGS)))
            val secret = requireNotNull(launch.getStringExtra(SECRET))
            val node = NativeFips.checked(NativeFips.identity(secret, input.getString("desktop")))
            val fd = Builder()
                .setSession("AppWeaver FIPS Probe")
                .setMtu(1280)
                .setBlocking(false)
                .addAddress(node.getString("address"), 128)
                .addRoute(node.getString("remote"), 128)
                .allowFamily(OsConstants.AF_INET)
                .addAllowedApplication(packageName)
                .establish() ?: error("VPN permission was not granted")
            tun = fd
            NativeFips.checked(NativeFips.start(fd.fd, input.put("secret", secret).toString()))
            input.remove("secret")
            session = input.put("remote", node.getString("remote"))
            handler.post(watch)
        } catch (failure: Exception) {
            errorText = failure.message ?: "VPN startup failed"
            closeTunnel()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
        } finally {
            publish()
        }
        return START_NOT_STICKY
    }

    private fun notification(): Notification {
        requireNotNull(getSystemService(NotificationManager::class.java)).createNotificationChannel(
            NotificationChannel("mesh", "FIPS probe", NotificationManager.IMPORTANCE_LOW),
        )
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, "mesh")
            .setSmallIcon(android.R.drawable.ic_menu_compass)
            .setContentTitle("AppWeaver FIPS Probe")
            .setContentText("VPN active for the configured desktop address")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    override fun onRevoke() {
        handler.post { beginStop() }
    }

    private fun beginStop() {
        if (session == null || stopping) return
        stopping = true
        NativeFips.stop()
        closeTunnel()
        publish()
    }

    private fun closeTunnel() {
        session = null
        val fd = tun
        tun = null
        runCatching { fd?.close() }
    }

    override fun onDestroy() {
        handler.removeCallbacks(watch)
        NativeFips.stop()
        closeTunnel()
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    companion object {
        const val SETTINGS = "probe_settings"
        const val SECRET = "probe_secret"
        const val REQUEST = "probe_request"
        const val CONTROL = "org.appweaver.probe.CONTROL"
        const val STATUS = IBinder.FIRST_CALL_TRANSACTION
        const val STOP = STATUS + 1
        const val KILL = STATUS + 2

        fun launch(context: Context, settings: JSONObject, secret: String, request: String) {
            context.startForegroundService(Intent(context, MeshVpnService::class.java)
                .putExtra(SETTINGS, settings.toString()).putExtra(SECRET, secret).putExtra(REQUEST, request))
        }
    }
}
