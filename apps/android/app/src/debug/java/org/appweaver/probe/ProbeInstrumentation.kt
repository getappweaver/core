package org.appweaver.probe

import android.app.Activity
import android.app.Instrumentation
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.VpnService
import android.os.Bundle
import android.os.IBinder
import android.os.Parcel
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** One complete start/probe/stop cycle, invoked by the authorized ADB shell. */
class ProbeInstrumentation : Instrumentation() {
    private lateinit var args: Bundle

    override fun onCreate(arguments: Bundle?) {
        super.onCreate(arguments)
        args = arguments ?: Bundle()
        start()
    }

    override fun onStart() {
        val result = JSONObject().put("ok", false)
        try {
            if (args.getString("command") == "network") {
                result.put("networks", networks()).put("ok", true)
            } else {
                require(args.getString("command", "probe") == "probe") { "Expected command=probe or network" }
                runProbe(result)
            }
        } catch (failure: Exception) {
            result.put("ok", false).put("error", failure.message ?: failure.javaClass.simpleName)
        }
        finish(if (result.optBoolean("ok")) Activity.RESULT_OK else Activity.RESULT_CANCELED, Bundle().apply {
            putString("probe_json", result.toString())
        })
    }

    private fun runProbe(result: JSONObject) {
        val context = targetContext
        val prefs = context.getSharedPreferences("fips_probe", Context.MODE_PRIVATE)
        fun setting(key: String, default: String = "") = args.getString(key) ?: prefs.getString(key, default).orEmpty()
        val mode = setting("mode", "tcp")
        val desktop = setting("desktop")
        val port = setting("port", "6662").toIntOrNull()
        val warmup = args.getString("warmup_ms", "0").toLongOrNull()
        val expected = args.getString("network", "any")
        require(mode in setOf("lan", "nostr", "tcp")) { "Expected mode=lan, nostr or tcp" }
        require(port != null && port in 1..65535) { "Invalid AppWeaver port" }
        require(warmup != null && warmup in 0..60_000) { "Invalid warmup_ms (0–60000)" }
        require(expected in setOf("any", "cellular", "wifi")) { "Expected network=any, cellular or wifi" }
        require(desktop.isNotBlank()) { "Provide the desktop npub or import it in the app" }
        val endpoint = when (mode) {
            "lan" -> setting("lanEndpoint")
            "tcp" -> setting("tcpEndpoint", prefs.getString("endpoint", "").orEmpty())
            else -> ""
        }
        val transit = if (mode == "tcp") setting("transit") else ""
        require(mode == "nostr" || endpoint.isNotBlank()) { "Provide the $mode endpoint" }
        require(mode != "tcp" || transit.isNotBlank()) { "Provide the transit npub" }
        check(VpnService.prepare(context) == null) { "Approve VPN consent once in the probe UI" }
        val secret = prefs.getString("secret", "").orEmpty()
        val identity = NativeFips.checked(NativeFips.identity(secret, desktop))
        val key = identity.getString("secret")
        if (secret.isEmpty()) check(prefs.edit().putString("secret", key).commit()) { "Could not save FIPS identity" }

        val settings = JSONObject().put("mode", mode).put("desktop", desktop)
            .put("endpoint", endpoint).put("transit", transit)
        result.put("mode", mode).put("target", HealthProbe.url(identity.getString("remote"), port))
            .put("firstHop", if (mode == "tcp") transit else desktop)
        val request = UUID.randomUUID().toString()
        val bind = Intent(context, MeshVpnService::class.java).setAction(MeshVpnService.CONTROL)
        val connected = LinkedBlockingQueue<IBinder>(1)
        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, binder: IBinder) { connected.offer(binder) }
            override fun onServiceDisconnected(name: ComponentName) = Unit
        }
        check(context.bindService(bind, connection, Context.BIND_AUTO_CREATE)) { "Cannot bind to VPN worker" }
        try {
            val binder = checkNotNull(connected.poll(5, TimeUnit.SECONDS)) { "VPN worker did not bind" }
            check(!status(binder).optBoolean("running")) { "VPN worker already running" }
            result.put("networksAtStart", checkNetwork(expected))
            MeshVpnService.launch(context, settings, key, request)
            try {
                waitFor(10_000) {
                    val info = status(binder)
                    if (info.optString("requestId") != request) return@waitFor false
                    check(info.isNull("error")) { info.optString("error") }
                    info.optBoolean("running") && info.optJSONObject("session") != null
                }.also { check(it) { "VPN startup timed out" } }
                SystemClock.sleep(warmup)
                result.put("networksBeforeProbe", checkNetwork(expected))
                val before = status(binder)
                check(active(before, request)) { "VPN stopped before probe: ${before.optString("state")}" }
                result.put("before", counters(before))
                val probe = HealthProbe.run(result.getString("target"))
                result.put("httpStatus", probe.status ?: JSONObject.NULL).put("body", probe.body ?: JSONObject.NULL)
                    .put("probeError", probe.error ?: JSONObject.NULL).put("elapsedMs", probe.elapsedMs)
                // The worker publishes counters every 250 ms; let a fast response reach the snapshot.
                SystemClock.sleep(350)
                val after = status(binder)
                check(active(after, request)) { "VPN stopped or changed during the probe" }
                result.put("after", counters(after)).put("networksAfterProbe", checkNetwork(expected))
                result.put("ok", probe.status == 200)
            } finally {
                command(binder, MeshVpnService.STOP)
                val stopped = waitFor(18_000) { !binder.isBinderAlive || !status(binder).optBoolean("running") }
                if (!stopped) command(binder, MeshVpnService.KILL)
                result.put("stop", when {
                    stopped -> "stopped"
                    waitFor(5_000) { !binder.isBinderAlive } -> "worker_killed"
                    else -> error("VPN worker did not stop")
                })
            }
        } finally {
            context.unbindService(connection)
        }
    }

    private fun active(info: JSONObject, request: String) = info.optString("requestId") == request &&
        info.optBoolean("running") && !info.optBoolean("stopping") && info.optJSONObject("session") != null

    private fun counters(info: JSONObject) = JSONObject().put("sent", info.optLong("sent"))
        .put("received", info.optLong("received"))

    private fun waitFor(ms: Long, condition: () -> Boolean): Boolean {
        val deadline = SystemClock.elapsedRealtime() + ms
        do {
            if (condition()) return true
            SystemClock.sleep(200)
        } while (SystemClock.elapsedRealtime() < deadline)
        return false
    }

    private fun status(binder: IBinder): JSONObject {
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        try {
            check(binder.transact(MeshVpnService.STATUS, data, reply, 0)) { "VPN status unavailable" }
            return JSONObject(requireNotNull(reply.readString()))
        } finally {
            reply.recycle()
            data.recycle()
        }
    }

    private fun command(binder: IBinder, code: Int) {
        if (!binder.isBinderAlive) return
        val data = Parcel.obtain()
        try {
            check(binder.transact(code, data, null, IBinder.FLAG_ONEWAY)) { "VPN control unavailable" }
        } catch (failure: android.os.DeadObjectException) {
            // A dead worker has already released its tunnel.
        } finally {
            data.recycle()
        }
    }

    @Suppress("DEPRECATION") // Enumerate visible physical networks; the active network may be the VPN.
    private fun networks(): JSONArray {
        val manager = requireNotNull(targetContext.getSystemService(ConnectivityManager::class.java))
        return JSONArray(manager.allNetworks.mapNotNull { network ->
            val caps = manager.getNetworkCapabilities(network) ?: return@mapNotNull null
            if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) return@mapNotNull null
            val type = when {
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                else -> "other"
            }
            JSONObject().put("transport", type)
                .put("internet", caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET))
                .put("validated", caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED))
        })
    }

    private fun checkNetwork(expected: String): JSONArray {
        val found = networks()
        val visible = (0 until found.length()).map { found.getJSONObject(it) }
        when (expected) {
            "wifi" -> check(visible.any { it.getString("transport") == "wifi" }) { "Wi-Fi is not connected: $found" }
            "cellular" -> check(visible.any { it.getString("transport") == "cellular" && it.getBoolean("internet") && it.getBoolean("validated") } &&
                visible.none { it.getString("transport") == "wifi" || it.getString("transport") == "other" && it.getBoolean("internet") }
            ) { "Cellular test requires validated mobile data and no connected Wi-Fi or other internet network: $found" }
        }
        return found
    }
}
