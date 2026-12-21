package org.appweaver.probe

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.IBinder
import android.os.Parcel
import android.os.SystemClock
import android.text.InputType
import android.text.TextWatcher
import android.text.Editable
import android.view.WindowInsets
import android.widget.Button
import android.widget.ArrayAdapter
import android.widget.AdapterView
import android.widget.Spinner
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import com.google.zxing.integration.android.IntentIntegrator
import org.json.JSONObject
import org.json.JSONArray
import java.time.Instant
import java.util.UUID

class MainActivity : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var status: TextView
    private var companionView: CompanionView? = null
    private var connectionState = "Disconnected"
    private var connectedPath: String? = null
    private var connectionBusy = false
    private lateinit var connectionHistory: MutableList<String>
    private val historyPrefs by lazy { getSharedPreferences("companion_history", MODE_PRIVATE) }
    private lateinit var result: TextView
    private lateinit var desktop: EditText
    private lateinit var desktopAddress: TextView
    private lateinit var port: EditText
    private lateinit var transit: EditText
    private lateinit var endpoint: EditText
    private lateinit var lanEndpoint: EditText
    private lateinit var modePicker: Spinner
    private lateinit var scan: Button
    private lateinit var toggle: Button
    private lateinit var preset: Button
    private lateinit var probeButton: Button
    private lateinit var copyButton: Button
    private var pendingSettings: JSONObject? = null
    private var pairingTicket: JSONObject? = null
    private data class CompanionConnect(
        val server: JSONObject,
        val modes: List<Transport>,
        val enrolling: Boolean,
        var index: Int = 0,
        var deadline: Long = 0,
        var draining: Boolean = false,
        var launched: Boolean = false,
        var checking: Boolean = false,
        var started: Long = SystemClock.elapsedRealtime(),
    )
    private var companion: CompanionConnect? = null
    private var foreground = false
    private var enrollmentScan = false
    private var worker: IBinder? = null
    private var bound = false
    private var info = JSONObject()
    private var request: String? = null
    private var stopRequested = false
    private var killing = false
    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            worker = binder
            pollWorker()
            refresh()
        }
        override fun onServiceDisconnected(name: ComponentName) {
            worker = null
            info = JSONObject()
            request = null
            stopRequested = false
            killing = false
            refresh()
        }
    }
    private val prefs by lazy { getSharedPreferences("fips_probe", MODE_PRIVATE) }
    private val tick = object : Runnable {
        override fun run() {
            pollWorker()
            advanceCompanion()
            refresh()
            handler.postDelayed(this, 500)
        }
    }

    private fun pollWorker() {
        val binder = worker ?: return
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        try {
            if (!binder.transact(MeshVpnService.STATUS, data, reply, 0)) return
            info = JSONObject(reply.readString() ?: "{}")
            if (request != null && request == info.optString("requestId")) request = null
            if (info.optJSONObject("session") == null && !info.optBoolean("stopping")) stopRequested = false
        } catch (_: android.os.RemoteException) {
            // ServiceConnection clears the old snapshot and reconnects after worker death.
        } finally {
            data.recycle()
            reply.recycle()
        }
    }

    private fun command(code: Int): Boolean {
        val data = Parcel.obtain()
        return try {
            worker?.transact(code, data, null, IBinder.FLAG_ONEWAY) == true
        } catch (_: android.os.RemoteException) {
            false
        } finally {
            data.recycle()
        }
    }

    private fun refresh() {
        val running = info.optBoolean("running")
        val session = info.optJSONObject("session")
        val requesting = pendingSettings != null || request != null
        val stopping = stopRequested || info.optBoolean("stopping") || (session == null && running)
        val active = session != null && !stopping
        if (!stopping) stoppingSince = null
        else if (stoppingSince == null) stoppingSince = SystemClock.elapsedRealtime()
        val stopDelayed = stoppingSince?.let { SystemClock.elapsedRealtime() - it >= 18_000 } == true
        val state = when {
            killing -> "Force stopping"
            requesting -> "Starting"
            stopDelayed -> "Shutdown stalled"
            stopping -> "Stopping"
            active -> "Active · ${transport(session!!.getString("mode")).label}"
            else -> "Inactive"
        }
        status.text = buildString {
            append("VPN: $state")
            val detail = info.optString("error").ifEmpty { info.optString("state").takeIf { running || it.startsWith("Error:") } }
            if (!detail.isNullOrEmpty()) append("\nFIPS: $detail")
            if (stopDelayed) append("\nForce stop VPN ends only the VPN worker.")
            if (active) append("\n${path(session!!)}")
            append("\n${counters(info)}")
        }
        toggle.text = when {
            killing -> "Force stopping VPN…"
            requesting -> "Starting VPN…"
            stopDelayed -> "Force stop VPN"
            stopping -> "Stopping VPN…"
            active -> "Stop VPN"
            else -> "Start VPN"
        }
        toggle.isEnabled = companion == null && worker != null && !requesting && !killing && (stopDelayed || !stopping && (active || !probeRunning))
        val editable = companion == null && !requesting && !stopping && !active && !killing
        for (view in listOf(desktop, modePicker, preset, scan)) view.isEnabled = editable
        val mode = selectedMode()
        transit.isEnabled = editable && mode == Transport.TCP
        endpoint.isEnabled = editable && mode == Transport.TCP
        lanEndpoint.isEnabled = editable && mode == Transport.LAN
        probeButton.isEnabled = companion == null && active && running && !probeRunning
        copyButton.isEnabled = lastProbeLog != null
        if (probeRunning || lastProbeLog != null) {
            val text = currentProbeText ?: lastProbeLog.orEmpty()
            if (result.text.toString() != text) result.text = text
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val savedHistory = runCatching { JSONArray(historyPrefs.getString("events", "[]")) }.getOrDefault(JSONArray())
        connectionHistory = (0 until savedHistory.length()).map { savedHistory.getString(it) }.toMutableList()
        val node = identity()
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val padding = (16 * resources.displayMetrics.density).toInt()
            setPadding(padding, padding, padding, padding)
        }
        fun label(text: String) = TextView(this).apply {
            this.text = text
            setTextIsSelectable(true)
            layout.addView(this)
        }
        fun field(hint: String, value: String) = EditText(this).apply {
            this.hint = hint
            setSingleLine()
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setText(value)
            layout.addView(this)
        }
        fun button(label: String, action: () -> Unit) = Button(this).apply {
            text = label
            setOnClickListener { action() }
            layout.addView(this)
        }
        label("AppWeaver connection")
        label("This phone\n${node.getString("npub")}\nMesh IPv6: ${node.getString("address")}")
        fun value(key: String, fallback: String) = savedInstanceState?.getString(key) ?: prefs.getString(key, fallback)!!
        label("Desktop npub")
        desktop = field("Desktop npub", value("desktop", ""))
        desktopAddress = label("")
        desktop.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = showDesktopAddress()
            override fun afterTextChanged(s: Editable?) = Unit
        })
        showDesktopAddress()
        label("AppWeaver port (used for each probe)")
        port = field("AppWeaver port", value("port", "5551")).apply { inputType = InputType.TYPE_CLASS_NUMBER }
        modePicker = Spinner(this).apply {
            adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, Transport.entries.map { it.label })
            setSelection(transport(value("mode", if (prefs.getBoolean("direct", false)) "lan" else "tcp")).ordinal)
            layout.addView(this)
        }
        label("Transit npub (TCP only)")
        transit = field("Transit npub", value("transit", TEST_NPUB))
        val legacyLan = prefs.getBoolean("direct", false) && !prefs.contains("mode")
        label("Transit server hostname and TCP port")
        endpoint = field("Transit host:port", value("tcpEndpoint", if (legacyLan) TEST_ENDPOINT else value("endpoint", TEST_ENDPOINT)))
        label("Mac LAN address and UDP port")
        lanEndpoint = field("LAN host:port", value("lanEndpoint", if (legacyLan) value("endpoint", "") else ""))
        preset = button("Use FIPS test mesh") {
            modePicker.setSelection(Transport.MESH_UDP.ordinal)
        }
        scan = button("Scan peer QR") {
            scanQr(enrollment = false)
        }
        toggle = button("Start VPN") {
            when {
                toggle.text == "Force stop VPN" -> killing = command(MeshVpnService.KILL)
                info.optJSONObject("session") != null -> stopRequested = command(MeshVpnService.STOP)
                else -> startProbeVpn()
            }
            refresh()
        }
        status = label("VPN: Inactive")
        probeButton = button("Probe /api/health") { probe() }
        copyButton = button("Copy last probe log") {
            val log = lastProbeLog ?: return@button
            getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("FIPS probe log", log))
            if (Build.VERSION.SDK_INT < 33) Toast.makeText(this, "Probe log copied", Toast.LENGTH_SHORT).show()
        }
        result = label("")
        pendingSettings = savedInstanceState?.getString("pendingSettings")?.let { JSONObject(it) }
        if (pendingSettings != null) savedInstanceState?.getString("companionPermissionRun")?.let { state ->
            val saved = JSONObject(state)
            val server = saved.getJSONObject("server")
            val modes = saved.getJSONArray("modes").let { items ->
                List(items.length()) { Transport.valueOf(items.getString(it)) }
            }
            val enrolling = saved.getBoolean("enrolling")
            if (enrolling) pairingTicket = server
            companion = CompanionConnect(server, modes, enrolling, index = saved.getInt("index"), launched = true)
            connectionState = "Waiting for VPN permission"
            connectionBusy = true
        }
        enrollmentScan = savedInstanceState?.getBoolean("enrollmentScan") ?: false
        modePicker.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: android.view.View?, position: Int, id: Long) = refresh()
            override fun onNothingSelected(parent: AdapterView<*>?) = Unit
        }
        val scroll = ScrollView(this).apply { addView(layout) }
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            scroll.setOnApplyWindowInsetsListener { view, insets ->
                val area = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                view.setPadding(area.left, area.top, area.right, area.bottom)
                insets
            }
        }
        if (CompanionView.isBundled(this)) {
            companionView = CompanionView(this, ::onCompanionAction, ::recordConnectionHistory).also { it.show() }
            publishConnection()
        } else setContentView(scroll)
        refresh()
    }

    private fun selectedMode() = Transport.entries.getOrElse(modePicker.selectedItemPosition) { Transport.TCP }

    private fun identity(desktop: String = ""): JSONObject {
        val secret = prefs.getString("secret", "")!!
        val node = NativeFips.checked(NativeFips.identity(secret, desktop))
        if (secret.isEmpty()) prefs.edit().putString("secret", node.getString("secret")).apply()
        return node
    }

    private fun showDesktopAddress() {
        val key = desktop.text.toString().trim()
        val address = if (key.isEmpty()) "enter the Mac’s npub" else try {
            identity(key).getString("remote")
        } catch (_: Exception) {
            "invalid desktop npub"
        }
        desktopAddress.text = "Desktop mesh IPv6 (from npub): $address"
    }

    private fun startProbeVpn(run: CompanionConnect? = null) {
        try {
            val desktopKey = run?.server?.getString("npub") ?: desktop.text.toString().trim()
            require(desktopKey.isNotEmpty()) { "Enter the desktop npub" }
            val webPort = run?.server?.getInt("port") ?: readPort()
            identity(desktopKey)
            val mode = run?.let { it.modes[it.index] } ?: selectedMode()
            val transitKey = when {
                run != null -> relayFor(run.server)?.npub.orEmpty()
                mode == Transport.MESH_UDP -> TEST_NPUB
                else -> transit.text.toString().trim()
            }
            val host = if (run != null) companionEndpoint(run.server, mode) else when (mode) {
                Transport.LAN -> lanEndpoint.text.toString().trim()
                Transport.TCP -> endpoint.text.toString().trim()
                Transport.MESH_UDP -> TEST_UDP_ENDPOINT
                Transport.NOSTR -> ""
            }
            pendingSettings = JSONObject().put("desktop", desktopKey).put("transit", transitKey).put("endpoint", host)
                .put("mode", mode.key)
            if (run == null) saveFields(webPort)
            val permission = VpnService.prepare(this)
            if (permission == null) connect() else {
                if (companion != null) connectionEvent("Waiting for VPN permission")
                startActivityForResult(permission, 1)
            }
        } catch (failure: Exception) {
            pendingSettings = null
            notifyUser(failure.message ?: "Invalid settings")
        }
    }

    private fun saveFields(webPort: Int) {
        prefs.edit().putString("desktop", desktop.text.toString().trim()).putString("port", webPort.toString())
            .putString("transit", transit.text.toString().trim()).putString("tcpEndpoint", endpoint.text.toString().trim())
            .putString("lanEndpoint", lanEndpoint.text.toString().trim())
            .putString("mode", selectedMode().key).apply()
    }

    private fun connect() {
        val settings = pendingSettings ?: return
        pendingSettings = null
        try {
            val id = UUID.randomUUID().toString()
            request = id
            MeshVpnService.launch(this, settings, requireNotNull(prefs.getString("secret", null)), id)
        } catch (failure: Exception) {
            request = null
            notifyUser(failure.message ?: "VPN startup failed")
        }
    }

    @Deprecated("Prototype VPN permission request")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        val scanned = IntentIntegrator.parseActivityResult(requestCode, resultCode, data)
        if (scanned != null) {
            val enrollment = enrollmentScan
            enrollmentScan = false
            scanned.contents?.let {
                if (!enrollment) previewPeer(it)
                else if (it.length <= 1024 && runCatching { JSONObject(it).optString("type") }.getOrNull() == "appweaver-enroll") {
                    previewEnrollment(JSONObject(it))
                } else connectionEvent("Invalid code; scan the pairing QR from AppWeaver’s Android App menu", busy = false)
            }
            if (enrollment && scanned.contents == null) connectionEvent("Scan canceled", busy = false)
            return
        }
        if (requestCode == CompanionView.REQUEST_PICK_FILES) {
            companionView?.onFilesPicked(resultCode, data)
            return
        }
        if (requestCode == CompanionView.REQUEST_SAVE_FILE) {
            companionView?.onSaveDestinationPicked(resultCode, data)
            return
        }
        if (requestCode == 1) {
            if (resultCode == RESULT_OK) {
                companion?.deadline = SystemClock.elapsedRealtime() + 12_000
                if (companion?.enrolling == true && (pairingTicket?.optLong("expires") ?: 0L) <= System.currentTimeMillis()) {
                    pendingSettings = null
                    failCompanion("Pairing code expired — generate a new QR")
                } else {
                    if (companion != null) connectionEvent("VPN permission granted; continuing connection")
                    connect()
                }
            } else {
                pendingSettings = null
                if (companion != null) failCompanion("VPN permission not granted")
                else notifyUser("VPN permission not granted")
            }
            refresh()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("desktop", desktop.text.toString())
        outState.putString("port", port.text.toString())
        outState.putString("transit", transit.text.toString())
        outState.putString("tcpEndpoint", endpoint.text.toString())
        outState.putString("lanEndpoint", lanEndpoint.text.toString())
        outState.putString("mode", selectedMode().key)
        outState.putString("pendingSettings", pendingSettings?.toString())
        if (pendingSettings != null) companion?.let { run ->
            outState.putString("companionPermissionRun", JSONObject().put("server", run.server)
                .put("modes", JSONArray(run.modes.map { it.name })).put("index", run.index)
                .put("enrolling", run.enrolling).toString())
        }
        outState.putBoolean("enrollmentScan", enrollmentScan)
        super.onSaveInstanceState(outState)
    }

    private fun previewPeer(text: String) {
        if (companionView != null && text.length <= 1024 &&
            runCatching { JSONObject(text).optString("type") }.getOrNull() == "appweaver-enroll") {
            previewEnrollment(JSONObject(text))
            return
        }
        try {
            require(text.length <= 1024) { "Peer QR is too large" }
            val settings = JSONObject(text)
            require(settings.optString("type") == "appweaver-peer" && settings.opt("version") == 1) { "Not an AppWeaver peer QR" }
            val key = settings.getString("npub")
            val address = identity(key).getString("remote")
            val webPort = settings.getInt("port")
            require(webPort in 1..65535) { "Invalid AppWeaver port" }
            val lan = settings.optString("lanEndpoint")
            require(lan.isEmpty() || Regex("[A-Za-z0-9.-]{1,253}:[0-9]{1,5}").matches(lan) &&
                lan.substringAfterLast(':').toInt() in 1..65535) { "Invalid LAN endpoint" }
            AlertDialog.Builder(this).setTitle("Import peer settings")
                .setMessage("$key\n$address\nAppWeaver port: $webPort" + if (lan.isNotEmpty()) "\nLAN UDP: $lan" else "")
                .setNegativeButton("Cancel", null).setPositiveButton("Apply") { _, _ ->
                    desktop.setText(key)
                    port.setText(webPort.toString())
                    if (lan.isNotEmpty()) {
                        modePicker.setSelection(Transport.LAN.ordinal)
                        lanEndpoint.setText(lan)
                    }
                    saveFields(webPort)
                }.show()
        } catch (failure: Exception) {
            notifyUser(failure.message ?: "Invalid peer QR")
        }
    }

    private fun previewEnrollment(ticket: JSONObject) {
        try {
            require(ticket.getInt("version") == 1 && ticket.getLong("expires") > System.currentTimeMillis()) { "Pairing QR expired or unsupported" }
            val key = ticket.getString("npub")
            val mesh = identity(key).getString("remote")
            val advertised = ticket.getString("mesh")
            require(advertised.matches(Regex("fd[0-9a-fA-F:]+")) &&
                java.net.InetAddress.getByName(mesh) == java.net.InetAddress.getByName(advertised)) { "Pairing QR has a mismatched server address" }
            require(ticket.getString("pin").matches(Regex("[0-9a-f]{64}")) && ticket.getString("secret").matches(Regex("[0-9a-f]{64}")))
            val webPort = ticket.getInt("port")
            require(webPort in 1..65535)
            val lan = ticket.optString("lanEndpoint")
            require(lan.isEmpty() || Regex("[A-Za-z0-9.-]{1,253}:[0-9]{1,5}").matches(lan) && lan.substringAfterLast(':').toInt() in 1..65535)
            relayFor(ticket)?.let { require(it.npub != key && it.npub != identity().getString("npub")); identity(it.npub) }
            pairingTicket = ticket
            connectCompanion(ticket)
        } catch (_: Exception) {
            connectionEvent("Pairing QR invalid or expired", busy = false)
        }
    }

    private fun onCompanionAction(action: String) {
        when (action) {
            "connection_connect" -> if (!connectionBusy && foreground) {
                CompanionDevice.saved(this)?.let(::connectCompanion)
                    ?: connectionEvent("No paired server — use Scan (New)")
            }
            "connection_scan" -> if (!connectionBusy && foreground) {
                connectionEvent("Scanning for a pairing QR", busy = true)
                scanQr(enrollment = true)
            }
            "connection_copy" -> if (foreground && connectionHistory.isNotEmpty()) {
                getSystemService(ClipboardManager::class.java)?.setPrimaryClip(
                    ClipData.newPlainText("AppWeaver connection history", connectionHistory.joinToString("\n")),
                )
                companionView?.copied()
            }
            "connection_clear" -> if (foreground) {
                connectionHistory.clear()
                historyPrefs.edit().remove("events").apply()
                publishConnection()
            }
            "socket_open" -> connectionEvent("Connected via ${connectedPath ?: "FIPS"}", busy = false)
            "socket_close" -> if (connectionState != "Chat disconnected; reconnecting") {
                connectionEvent("Chat disconnected; reconnecting", busy = false)
            }
        }
    }

    private fun connectionEvent(message: String, busy: Boolean = connectionBusy) {
        connectionState = message
        connectionBusy = busy
        recordConnectionHistory(message)
    }

    private fun recordConnectionHistory(message: String) {
        connectionHistory.add("${Instant.now()}  $message")
        if (connectionHistory.size > 1000) connectionHistory.removeAt(0)
        historyPrefs.edit().putString("events", JSONArray(connectionHistory).toString()).apply()
        publishConnection()
    }

    private fun publishConnection() {
        companionView?.updateConnection(JSONObject().put("status", connectionState).put("busy", connectionBusy)
            .put("history", JSONArray(connectionHistory)).put("canClearHistory", true))
    }

    private fun scanQr(enrollment: Boolean) {
        enrollmentScan = enrollment
        IntentIntegrator(this).setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
            .setOrientationLocked(false)
            .setBeepEnabled(false).setPrompt(if (enrollment) "Scan the AppWeaver pairing QR" else "Scan AppWeaver peer settings")
            .initiateScan()
    }

    private fun connectCompanion(server: JSONObject) {
        if (companion != null || pendingSettings != null || request != null || probeRunning) return
        val lan = server.optString("lanEndpoint")
        val relay = relayFor(server)
        val modes = buildList {
            if (isLocalLanEndpoint(lan)) add(Transport.LAN)
            add(Transport.NOSTR)
            if (relay?.udp != null) add(Transport.MESH_UDP)
            if (relay?.tcp != null) add(Transport.TCP)
        }
        companion = CompanionConnect(server, modes, pairingTicket != null)
        connectedPath = null
        companionView?.useDevice(null)
        connectionEvent("Trying ${modes.first().label} (${modes.joinToString(" → ") { it.label }})", busy = true)
        advanceCompanion()
        refresh()
    }

    private fun advanceCompanion() {
        val run = companion ?: return
        if (!foreground || worker == null || pendingSettings != null || run.checking) return
        val now = SystemClock.elapsedRealtime()
        val mode = run.modes[run.index]
        val session = info.optJSONObject("session")
        val running = info.optBoolean("running")
        if (run.draining) {
            if (running || session != null || info.optBoolean("stopping")) {
                if (now >= run.deadline) {
                    if (!killing && command(MeshVpnService.KILL)) {
                        killing = true
                        connectionEvent("VPN shutdown stalled; restarting the worker")
                        run.deadline = now + 5000
                    } else failCompanion("The previous VPN did not stop")
                }
                return
            }
            run.draining = false
            run.deadline = 0
        }
        if (run.launched && now >= run.deadline) {
            request = null
            nextCompanionPath(run, "VPN startup timed out")
            return
        }
        if (request != null) return

        val expectedEndpoint = companionEndpoint(run.server, mode)
        val expectedPeer = relayFor(run.server)?.npub
        if (session != null && !info.optBoolean("stopping") && !stopRequested && running &&
            session.optString("desktop") == run.server.getString("npub") && session.optString("mode") == mode.key &&
            session.optString("endpoint") == expectedEndpoint &&
            (!mode.isTransit || session.optString("transit") == expectedPeer)) {
            checkCompanionPath(run, mode, info.optString("requestId"))
            return
        }
        if (run.launched && session == null && !running) {
            nextCompanionPath(run, "VPN could not start")
            return
        }
        if (running || session != null || info.optBoolean("stopping")) {
            drainCompanionVpn(run)
            return
        }
        run.launched = true
        run.deadline = now + 12_000
        startProbeVpn(run)
        if (request == null && pendingSettings == null) nextCompanionPath(run, "VPN could not start")
    }

    private fun checkCompanionPath(run: CompanionConnect, mode: Transport, sessionId: String) {
        run.checking = true
        val budget = when (mode) {
            Transport.LAN -> 4500L
            Transport.NOSTR -> 24_000L
            Transport.MESH_UDP, Transport.TCP -> 15_000L
        }
        Thread {
            val outcome = runCatching { CompanionDevice(run.server).checkPath(run.enrolling, budget) }
            handler.post {
                if (isDestroyed || isFinishing || companion !== run) return@post
                run.checking = false
                if (!foreground) return@post
                pollWorker()
                val error = outcome.exceptionOrNull()
                if (error == null && info.optBoolean("running") && info.optString("requestId") == sessionId) {
                    val elapsed = SystemClock.elapsedRealtime() - run.started
                    connectionEvent("${mode.label}: server reached (${elapsed} ms)")
                    finishCompanionPath(run)
                } else if (error != null && (error !is java.io.IOException || error is javax.net.ssl.SSLException)) {
                    failCompanion(if (error is javax.net.ssl.SSLException) "Server certificate rejected" else "Server authentication or response rejected")
                } else {
                    nextCompanionPath(run, "Server unreachable")
                }
                refresh()
            }
        }.start()
    }

    private fun drainCompanionVpn(run: CompanionConnect) {
        run.draining = true
        run.deadline = SystemClock.elapsedRealtime() + 18_000
        if (info.optJSONObject("session") != null && !stopRequested) stopRequested = command(MeshVpnService.STOP)
    }

    private fun nextCompanionPath(run: CompanionConnect, reason: String) {
        val elapsed = SystemClock.elapsedRealtime() - run.started
        val result = "${run.modes[run.index].label}: $reason (${elapsed} ms)"
        connectionEvent(result)
        if (run.index + 1 >= run.modes.size) {
            failCompanion(if (run.enrolling) "All available paths failed. On Wi-Fi, try putting both devices on the same access point and scan a fresh QR."
                else "All available paths failed")
            return
        }
        run.index++
        run.started = SystemClock.elapsedRealtime()
        run.launched = false
        connectionEvent("Falling back to ${run.modes[run.index].label}")
        drainCompanionVpn(run)
    }

    private fun failCompanion(message: String) {
        companion = null
        pairingTicket = null
        if (info.optJSONObject("session") != null && !stopRequested) stopRequested = command(MeshVpnService.STOP)
        connectionEvent(message, busy = false)
    }

    @Suppress("DEPRECATION")
    private fun isLocalLanEndpoint(endpoint: String): Boolean {
        val octets = endpoint.substringBefore(':').split('.')
        if (octets.size != 4) return false
        val address = octets.map { it.toIntOrNull()?.takeIf { n -> n in 0..255 } ?: return false }
        val manager = getSystemService(android.net.ConnectivityManager::class.java) ?: return false
        return manager.allNetworks.any { network ->
            val caps = manager.getNetworkCapabilities(network) ?: return@any false
            if (!caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) &&
                !caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET)) return@any false
            manager.getLinkProperties(network)?.linkAddresses?.any { link ->
                val local = link.address.address
                local.size == 4 && (0 until link.prefixLength).all { bit ->
                    val mask = 0x80 shr (bit % 8)
                    (local[bit / 8].toInt() and mask) == (address[bit / 8] and mask)
                }
            } == true
        }
    }

    private fun finishCompanionPath(run: CompanionConnect) {
        val ticket = pairingTicket
        run.checking = true
        if (ticket != null) connectionEvent("Redeeming pairing QR")
        Thread {
            val outcome = runCatching {
                CompanionDevice(run.server).apply { if (ticket != null) enroll(applicationContext, ticket) }
            }
            handler.post {
                if (isDestroyed || isFinishing || companion !== run) return@post
                outcome.onSuccess { device ->
                    companion = null
                    pairingTicket = null
                    connectedPath = run.modes[run.index].label
                    connectionEvent(if (ticket == null) "Opening chat" else "Pairing complete; opening chat")
                    companionView?.useDevice(device)
                }.onFailure { failCompanion(if (ticket == null) "Could not open the paired server" else "Pairing failed; generate a new QR") }
            }
        }.start()
    }

    private fun readPort(): Int {
        val value = port.text.toString().trim().toIntOrNull()
        require(value != null && value in 1..65535) { "Enter a valid AppWeaver port" }
        return value
    }

    private fun notifyUser(message: String) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()

    private fun probe() {
        val before = info
        val session = before.optJSONObject("session") ?: return
        val sessionId = before.optString("requestId")
        if (probeRunning || stopRequested || before.optBoolean("stopping") || !before.optBoolean("running")) return
        val webPort = try {
            readPort()
        } catch (failure: IllegalArgumentException) {
            port.error = failure.message
            port.requestFocus()
            return
        }
        prefs.edit().putString("port", webPort.toString()).apply()
        val url = HealthProbe.url(session.getString("remote"), webPort)
        val header = "Target: $url\n${path(session)}\n" +
            "FIPS at start: ${before.optString("state")}\nBefore: ${counters(before)}"
        probeRunning = true
        currentProbeText = "$header\nProbing…"
        refresh()
        Thread {
            val result = HealthProbe.run(url)
            handler.post {
                pollWorker()
                val after = info
                val sameSession = after.optJSONObject("session") != null && after.optString("requestId") == sessionId
                val outcome = if (sameSession) "After: ${counters(after)}" else "VPN stopped or changed during the probe."
                lastProbeLog = "$header\n${result.describe()}\nElapsed: ${result.elapsedMs} ms\n$outcome"
                probeRunning = false
                currentProbeText = null
                if (!isDestroyed) refresh()
            }
        }.start()
    }

    override fun onStart() {
        super.onStart()
        foreground = true
        if (!bound) bound = bindService(Intent(this, MeshVpnService::class.java).setAction(MeshVpnService.CONTROL), connection, Context.BIND_AUTO_CREATE)
        handler.post(tick)
    }
    override fun onStop() {
        foreground = false
        handler.removeCallbacks(tick)
        super.onStop()
    }
    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (companionView?.dispatchBack() != true) super.onBackPressed()
    }

    override fun onDestroy() {
        companionView?.destroy()
        if (bound) unbindService(connection)
        super.onDestroy()
    }

    companion object {
        private var stoppingSince: Long? = null
        private var probeRunning = false
        private var currentProbeText: String? = null
        private var lastProbeLog: String? = null
        private fun transport(key: String) = Transport.entries.firstOrNull { it.key == key } ?: Transport.TCP
        private fun path(session: JSONObject): String {
            val mode = transport(session.getString("mode"))
            val peer = session.getString(if (mode.isTransit) "transit" else "desktop")
            val endpoint = if (mode == Transport.NOSTR) "Nostr/STUN rendezvous" else session.getString("endpoint")
            return "Path (selected): ${mode.label}\nFirst hop (configured): $peer\nEndpoint: $endpoint"
        }
        private fun counters(info: JSONObject) = "TUN packets: ${info.optLong("sent")} out, ${info.optLong("received")} in"
        private const val TEST_NPUB = "npub1qmc3cvfz0yu2hx96nq3gp55zdan2qclealn7xshgr448d3nh6lks7zel98"
        private const val TEST_ENDPOINT = "test-us01.fips.network:443"
        private const val TEST_UDP_ENDPOINT = "test-us01.fips.network:2121"
    }

    private enum class Transport(val key: String, val label: String) {
        LAN("lan", "Direct LAN UDP"), NOSTR("nostr", "Direct UDP via Nostr"), TCP("tcp", "TCP transit"),
        MESH_UDP("mesh-udp", "UDP via FIPS relay");

        val isTransit get() = this == MESH_UDP || this == TCP
    }

    private data class MeshPeer(val npub: String, val udp: String?, val tcp: String?)

    private fun relayFor(server: JSONObject): MeshPeer? {
        if (!server.has("meshPeer")) return MeshPeer(TEST_NPUB, TEST_UDP_ENDPOINT, TEST_ENDPOINT)
        if (server.isNull("meshPeer")) return null
        val peer = server.getJSONObject("meshPeer")
        val npub = peer.getString("npub")
        require(npub.matches(Regex("npub1[023456789acdefghjklmnpqrstuvwxyz]{58}")))
        fun endpoint(name: String): String? {
            if (peer.isNull(name)) return null
            val value = peer.getString(name)
            require(value.matches(Regex("[A-Za-z0-9.-]{1,253}:[0-9]{1,5}")) && value.substringAfterLast(':').toInt() in 1..65535)
            return value
        }
        val udp = endpoint("udp")
        val tcp = endpoint("tcp")
        require(udp != null || tcp != null)
        return MeshPeer(npub, udp, tcp)
    }

    private fun companionEndpoint(server: JSONObject, mode: Transport) = when (mode) {
        Transport.LAN -> server.optString("lanEndpoint")
        Transport.NOSTR -> ""
        Transport.MESH_UDP -> requireNotNull(relayFor(server)?.udp)
        Transport.TCP -> requireNotNull(relayFor(server)?.tcp)
    }
}
