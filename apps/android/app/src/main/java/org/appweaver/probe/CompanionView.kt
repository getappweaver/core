package org.appweaver.probe

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebView
import android.webkit.WebViewClient
import android.view.WindowInsets
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import android.widget.LinearLayout
import android.widget.Toast
import androidx.core.view.ContentInfoCompat
import androidx.core.view.ViewCompat
import androidx.core.view.inputmethod.EditorInfoCompat
import androidx.core.view.inputmethod.InputConnectionCompat
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.InputStream
import android.net.Uri
import android.provider.OpenableColumns
import okhttp3.Call
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Hosts the bundled client and its private message port. */
internal class CompanionView(
    private val activity: Activity,
    private val action: (String) -> Unit,
    private val recordDiagnostic: (String) -> Unit,
) {
    private lateinit var web: WebView
    private lateinit var layout: LinearLayout
    private val io = Executors.newSingleThreadExecutor()
    private val updateIo = Executors.newSingleThreadExecutor()
    private val apkUpdates = CompanionApkUpdates(activity)
    private val apkIo = Executors.newSingleThreadExecutor()
    private var apkOffer: CompanionApkUpdates.Offer? = null
    private var apkCheckRunning = false
    private var lastApkCheck: Long? = null
    private var apkDownloading = false
    private var apkStatus = ""
    private var verifiedApk: Pair<CompanionApkUpdates.Offer, java.io.File>? = null
    private var hostUiStatus: JSONObject? = null
    private var hostUiBusy = false
    private var hostUiMessage = ""
    private val iconIo = Executors.newSingleThreadExecutor()
    private val fragmentIo = Executors.newFixedThreadPool(MAX_FRAGMENT_REQUESTS)
    private val fragmentReads = mutableMapOf<Pair<WebMessagePort, Long>, TrackedRead>()
    private val transferIo = Executors.newFixedThreadPool(2)
    private val piperIo = Executors.newFixedThreadPool(2)
    private val piperReads = mutableMapOf<Pair<WebMessagePort, Long>, TrackedRead>()
    private val piperAudio = LinkedHashMap<String, ByteArray>()
    private val pickedFiles = LinkedHashMap<String, List<CompanionTransfers.PickedFile>>()
    private var pendingPick: Pair<WebMessagePort, Long>? = null
    private var pendingDownload: PendingDownload? = null

    private data class PendingDownload(
        val channel: WebMessagePort,
        val id: Long,
        val transferId: String,
        val filename: String,
        val device: CompanionDevice,
    )
    private val updater = CompanionUi(activity)
    private val onboarding = activity.getSharedPreferences("companion-onboarding", Context.MODE_PRIVATE)
    private val icons = CompanionIcons(activity)
    private val handler = Handler(Looper.getMainLooper())
    private var startup: Runnable? = null
    private var page = ""
    private var revision = 0L
    private var pageReady = false
    private var trial = false
    private var previous: CompanionUi.Bundle? = null
    @Volatile private var bundle: CompanionUi.Bundle? = null
    private var offer: CompanionUi.Manifest? = null
    private var updateState = "idle"
    private var updateText = ""
    private var port: WebMessagePort? = null
    private var handlesBack = false
    private var unregisterBack: (() -> Unit)? = null
    private var socket: WebSocket? = null
    private var generation = 0L
    @Volatile private var device: CompanionDevice? = null
    @Volatile private var iconPeer: String? = null
    private var iconRevision = ""
    private var snapshot = "{}"

    fun show() {
        layout = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        if (Build.VERSION.SDK_INT >= 30) {
            activity.window.setDecorFitsSystemWindows(false)
            layout.setOnApplyWindowInsetsListener { layout, insets ->
                val area = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                layout.setPadding(area.left, area.top, area.right, area.bottom)
                insets
            }
        }
        activity.setContentView(layout)
        createWebView()
        val savedPeer = CompanionDevice.saved(activity)?.let { runCatching { CompanionDevice.uiPeer(it) }.getOrNull() }
        iconPeer = savedPeer
        load(savedPeer?.let(updater::preferred))
    }

    private class CompanionWebView(context: Context) : WebView(context) {
        override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
            val base = super.onCreateInputConnection(outAttrs) ?: return null
            EditorInfoCompat.setContentMimeTypes(outAttrs, PASTE_MIME_TYPES)
            return InputConnectionCompat.createWrapper(this, base, outAttrs)
        }
    }

    private fun createWebView() {
        web = CompanionWebView(activity).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            // The isolated Companion UI queues speech after the speaker tap.
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            settings.setSupportMultipleWindows(true)
            ViewCompat.setOnReceiveContentListener(this, PASTE_MIME_TYPES) { _, payload ->
                handleReceivedContent(payload)
            }
            webChromeClient = object : WebChromeClient() {
                override fun onCreateWindow(
                    view: WebView,
                    isDialog: Boolean,
                    isUserGesture: Boolean,
                    resultMsg: Message?,
                ): Boolean {
                    if (!isUserGesture || resultMsg == null) return false
                    val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
                    val popup = WebView(view.context).apply {
                        settings.javaScriptEnabled = false
                        settings.allowFileAccess = false
                        settings.allowContentAccess = false
                        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                        settings.cacheMode = WebSettings.LOAD_NO_CACHE
                    }
                    var finished = false
                    val cleanup = Runnable {
                        if (finished) return@Runnable
                        finished = true
                        runCatching {
                            popup.stopLoading()
                            popup.destroy()
                        }
                    }
                    fun finish(uri: Uri?) {
                        if (finished) return
                        finished = true
                        handler.removeCallbacks(cleanup)
                        openExternalUrl(uri)
                        handler.post {
                            runCatching {
                                popup.stopLoading()
                                popup.destroy()
                            }
                        }
                    }
                    popup.webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(popupView: WebView, request: WebResourceRequest): Boolean {
                            val url = request.url
                            if (url.toString() != "about:blank") {
                                finish(url)
                            }
                            return true
                        }

                        override fun onPageStarted(popupView: WebView, url: String?, favicon: Bitmap?) {
                            if (url != null && url != "about:blank") {
                                finish(Uri.parse(url))
                            }
                        }

                        override fun shouldInterceptRequest(popupView: WebView, request: WebResourceRequest): WebResourceResponse =
                            missing()
                    }
                    handler.postDelayed(cleanup, 5_000)
                    transport.webView = popup
                    resultMsg.sendToTarget()
                    return true
                }
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (request.isForMainFrame && request.hasGesture()) {
                        openExternalUrl(request.url)
                    }
                    return true
                }

                override fun onPageFinished(view: WebView, url: String) {
                    if (view === web && url == page && port == null) attach()
                }

                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    if (view !== web) return true
                    layout.removeView(view)
                    view.destroy()
                    createWebView()
                    if (bundle != null) failedPage() else load(null)
                    return true
                }

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                    val uri = request.url
                    val serving = bundle
                    if (request.method != "GET" || uri.scheme != "https" || uri.encodedAuthority != host(serving)) {
                        return missing()
                    }
                    val path = if (uri.encodedPath == "/") "index.html" else uri.encodedPath.orEmpty().removePrefix("/")
                    val mediaHash = MEDIA_PATH.matchEntire(path)?.groupValues?.get(1)
                    if (mediaHash != null) {
                        if (request.isForMainFrame) return missing()
                        return mediaResponse(mediaHash, request.requestHeaders)
                    }
                    val type = assetMime(path) ?: return missing()
                    val iconType = CompanionIcons.mime(path)
                    if (iconType != null) {
                        if (request.isForMainFrame || uri.encodedQuery?.matches(Regex("icons=[a-f0-9]{64}")) == false) return missing()
                        val data = (serving?.peer ?: iconPeer)?.let { icons.read(path, it) }
                        if (data != null) return iconResponse(iconType, data)
                    }
                    val directory = serving?.directory
                    val stream = try {
                        if (directory == null) activity.assets.open("companion/$path") else java.io.File(directory, path).inputStream()
                    } catch (_: FileNotFoundException) {
                        return if (iconType == null) missing() else iconResponse("image/svg+xml", CompanionIcons.placeholder)
                    }
                    return WebResourceResponse(type, if (type.startsWith("text/") || type == "application/javascript") "UTF-8" else null,
                        200, "OK", mapOf("Content-Security-Policy" to CSP, "X-Content-Type-Options" to "nosniff", "Cache-Control" to "no-store"), stream)
                }
            }
        }
        layout.addView(web, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
    }

    private fun load(next: CompanionUi.Bundle?) {
        setBackHandler(false)
        clearPiperAudio()
        startup?.let(handler::removeCallbacks)
        fragmentReads.values.forEach { it.cancel() }
        clearPickedFiles()
        pendingPick = null
        pendingDownload = null
        port?.close()
        port = null
        pageReady = false
        generation = 0
        socket?.cancel()
        socket = null
        web.stopLoading()
        bundle = next
        page = "https://${host(next)}/?load=${++revision}"
        if (next != null) {
            startup = Runnable { failedPage() }.also { handler.postDelayed(it, 15_000) }
        }
        web.loadUrl(page)
    }

    private fun failedPage() {
        val failed = bundle ?: return
        val fallback = if (trial) previous else null
        updater.forget(failed)
        trial = false
        previous = null
        offer = null
        update("retry", "The new UI could not start. Restored the previous UI.")
        load(fallback)
    }

    private fun readyPage() {
        if (pageReady) return
        startup?.let(handler::removeCallbacks)
        startup = null
        pageReady = true
        if (trial) {
            val installed = checkNotNull(bundle)
            if (!updater.activate(installed)) {
                failedPage()
                return
            }
            trial = false
            previous = null
            offer = null
            update("current", "UI updated from the paired server.")
            updateIo.execute { updater.prune(installed) }
        }
        emit("connection", 0, snapshot)
        emit("icon_revision", 0, iconRevision)
        emit("fragment_bridge", 0, "1")
        emit("transfer_bridge", 0, "1")
        emit("piper_bridge", 0, "1")
        emit("ready", 0, (device != null).toString())
        emitHostInstallHint()
        emitUpdate()
        emitHostUi()
        emitApkOffer()
        checkApkUpdate()
    }

    fun updateConnection(data: JSONObject) {
        snapshot = data.toString()
        emit("connection", 0, snapshot)
    }

    fun copied() = emit("connection_copied", 0, "")

    fun useDevice(next: CompanionDevice?) {
        fragmentReads.values.forEach { it.cancel() }
        if (device !== next) clearPiperAudio()
        device = next
        hostUiStatus = null
        hostUiBusy = false
        hostUiMessage = ""
        emitHostUi()
        if (next != null && iconPeer != next.uiPeer) {
            iconPeer = next.uiPeer
            iconRevision = ""
            if (pageReady) emit("icon_revision", 0, iconRevision)
        }
        offer = null
        update("idle", "")
        val old = generation
        generation = 0
        socket?.cancel()
        socket = null
        if (next != null && bundle?.let { it.peer != next.uiPeer } == true) {
            trial = false
            previous = null
            load(null)
        } else if (pageReady) {
            emit("ready", 0, (next != null).toString())
            emitHostInstallHint()
        }
        if (old != 0L) emit("close", old, "")
        if (next != null) {
            checkUpdate(next)
            iconIo.execute {
                val hash = runCatching { icons.sync(next) }.getOrNull() ?: return@execute
                activity.runOnUiThread {
                    if (activity.isDestroyed || activity.isFinishing || device !== next) return@runOnUiThread
                    iconRevision = hash
                    if (pageReady) emit("icon_revision", 0, hash)
                }
            }
        }
    }

    private fun checkUpdate(current: CompanionDevice) {
        if (updateState == "checking" || updateState == "downloading") return
        update("checking", "Checking the paired server for UI updates…")
        updateIo.execute {
            val result = runCatching { updater.manifest(current) }
            activity.runOnUiThread {
                if (activity.isDestroyed || activity.isFinishing || device !== current) return@runOnUiThread
                result.onSuccess { info ->
                    val currentVersion = bundle?.version ?: updater.bundledVersion
                    val older = info != null && currentVersion != null && updater.compareVersions(info.version, currentVersion) < 0
                    offer = info?.takeIf { it.bridge == CompanionUi.BRIDGE && it.sha256 != bundle?.sha256 && !older }
                    when {
                        info == null -> update("unavailable", "This server does not offer UI updates.")
                        info.bridge != CompanionUi.BRIDGE -> update("unavailable", "This server UI requires a different Android app version.")
                        older -> update("current", "Using UI $currentVersion. Server UI ${info.version} is older.")
                        offer != null && bundle == null && info.version == currentVersion ->
                            update("matching", "Using the APK’s built-in UI $currentVersion. No update is needed for this host version.")
                        offer != null -> update("available", "Server UI ${info.version} is available.")
                        else -> update("current", "Using server UI ${info.version}.")
                    }
                }.onFailure { update("retry", "Could not check for a UI update.") }
            }
        }
    }

    private fun updateAction() {
        val current = device ?: return
        if (updateState == "retry") {
            checkUpdate(current)
            return
        }
        if (updateState != "available" && updateState != "matching") return
        val info = offer ?: return
        update("downloading", "Downloading and verifying server UI ${info.version}…")
        updateIo.execute {
            val result = runCatching { updater.download(current, info) }
            activity.runOnUiThread {
                if (activity.isDestroyed || activity.isFinishing) return@runOnUiThread
                result.exceptionOrNull()?.let { failure ->
                    val diagnostic = (failure as? CompanionUi.DownloadFailure)?.diagnostic
                        ?: "UI ${info.version} download failed (${failure.javaClass.simpleName})"
                    recordDiagnostic(diagnostic)
                }
                if (device !== current) return@runOnUiThread
                result.onSuccess { downloaded ->
                    previous = bundle
                    trial = true
                    load(downloaded)
                }.onFailure { update("retry", "UI download failed. The current UI is unchanged.") }
            }
        }
    }

    private fun update(state: String, message: String) {
        updateState = state
        updateText = message
        emitUpdate()
    }

    private fun emitUpdate() {
        if (!pageReady) return
        emit("ui_update", 0, JSONObject().put("state", updateState).put("message", updateText).toString())
    }

    private fun emitHostUi() {
        if (!pageReady) return
        emit("host_ui", 0, JSONObject().put("connected", device != null)
            .put("busy", hostUiBusy).put("message", hostUiMessage)
            .put("status", hostUiStatus ?: JSONObject.NULL).toString())
    }

    private fun manageHostUi(action: CompanionDevice.HostUiAction) {
        val current = device ?: return
        if (hostUiBusy) return
        hostUiBusy = true
        hostUiMessage = when (action) {
            CompanionDevice.HostUiAction.STATUS -> "Checking host UI…"
            CompanionDevice.HostUiAction.BUILD -> "Building UI on the host…"
            CompanionDevice.HostUiAction.RESTART -> "Requesting host restart…"
        }
        emitHostUi()
        updateIo.execute {
            val result = runCatching {
                val client = current.client.newBuilder().readTimeout(135, TimeUnit.SECONDS)
                    .callTimeout(140, TimeUnit.SECONDS).build()
                client.newCall(current.authorizeHostUi(action)).execute().use { response ->
                    if (response.code == 404) error("Host UI controls are unavailable. Update AppWeaver on the host.")
                    val body = response.peekBody(4097).bytes()
                    check(body.size <= 4096)
                    val data = JSONObject(body.toString(Charsets.UTF_8))
                    if (!response.isSuccessful) {
                        val reason = data.optString("error").takeIf { it.length in 1..160 }
                        error(reason ?: "Host UI request failed (HTTP ${response.code}).")
                    }
                    data
                }
            }
            activity.runOnUiThread {
                if (activity.isDestroyed || activity.isFinishing || device !== current) return@runOnUiThread
                hostUiBusy = false
                result.onSuccess { data ->
                    if (action == CompanionDevice.HostUiAction.RESTART) {
                        hostUiStatus = null
                        hostUiMessage = "Restart requested. Tap Check host UI after the host is back."
                    } else {
                        hostUiStatus = data
                        hostUiMessage = if (action == CompanionDevice.HostUiAction.BUILD) "Host UI build complete." else ""
                        checkUpdate(current)
                    }
                }.onFailure {
                    hostUiMessage = if (it is IllegalStateException) it.message?.take(160) ?: "Host UI request failed."
                        else "Could not reach the host UI controls. Try again when connected."
                }
                emitHostUi()
            }
        }
    }

    private fun confirmHostRestart() {
        val current = device ?: return
        if (hostUiBusy || hostUiStatus?.optBoolean("needsRestart") != true) return
        android.app.AlertDialog.Builder(activity).setTitle("Restart AppWeaver host?")
            .setMessage("Chat and widgets will briefly disconnect.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Restart host") { _, _ ->
                if (device === current) manageHostUi(CompanionDevice.HostUiAction.RESTART)
            }.show()
    }

    private fun emitApkOffer() {
        emit("apk_offer", 0, apkOffer?.version.orEmpty())
        emit("apk_install_state", 0, JSONObject().put("busy", apkDownloading).put("message", apkStatus).toString())
    }

    private fun checkApkUpdate() {
        val now = android.os.SystemClock.elapsedRealtime()
        if (apkDownloading || apkCheckRunning || lastApkCheck?.let { now - it < 60_000 } == true) return
        lastApkCheck = now
        apkCheckRunning = true
        apkIo.execute {
            val result = runCatching { apkUpdates.check() }
            activity.runOnUiThread {
                if (activity.isDestroyed || activity.isFinishing) return@runOnUiThread
                apkCheckRunning = false
                result.onSuccess { apkOffer = it }
                emitApkOffer()
            }
        }
    }

    private fun downloadAndInstallApk() {
        val offer = apkOffer ?: return
        if (apkDownloading) return
        if (!activity.packageManager.canRequestPackageInstalls()) {
            apkStatus = "Allow installs from AppWeaver in Android settings, then tap Download & install again."
            emitApkOffer()
            try {
                activity.startActivity(android.content.Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.fromParts("package", activity.packageName, null)))
            } catch (_: android.content.ActivityNotFoundException) {
                apkStatus = "Allow installs from AppWeaver in Android settings."
                emitApkOffer()
            }
            return
        }
        val ready = verifiedApk?.takeIf { it.first == offer && it.second.isFile }?.second
        if (ready != null) {
            openApkInstaller(ready)
            return
        }
        apkDownloading = true
        apkStatus = "Downloading APK ${offer.version}…"
        emitApkOffer()
        apkIo.execute {
            val result = runCatching {
                apkUpdates.download(offer) { percent ->
                    activity.runOnUiThread {
                        apkStatus = if (percent == 100) "Verifying APK…" else "Downloading APK ${offer.version} · $percent%"
                        emitApkOffer()
                    }
                }
            }
            activity.runOnUiThread {
                if (activity.isDestroyed || activity.isFinishing) return@runOnUiThread
                apkDownloading = false
                result.onSuccess { file ->
                    verifiedApk = offer to file
                    openApkInstaller(file)
                }.onFailure {
                    apkStatus = "Could not download or verify the APK. Tap Download & install to retry."
                    emitApkOffer()
                }
            }
        }
    }

    private fun openApkInstaller(file: java.io.File) {
        try {
            val uri = androidx.core.content.FileProvider.getUriForFile(activity, "${activity.packageName}.companion-apk", file)
            val intent = android.content.Intent(android.content.Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
            activity.startActivity(intent)
            apkStatus = "Confirm the update in Android’s installer."
        } catch (_: android.content.ActivityNotFoundException) {
            apkStatus = "Android’s APK installer is unavailable."
        } catch (_: SecurityException) {
            apkStatus = "Android blocked the installer. Check that AppWeaver can install apps from this source."
        }
        emitApkOffer()
    }

    private fun showHostInstallHint(): Boolean = device == null &&
        !onboarding.getBoolean("host-installed", false) && CompanionDevice.saved(activity) == null

    private fun emitHostInstallHint() = emit("host_install_hint", 0, showHostInstallHint().toString())

    private fun openHostInstallGuide() {
        if (!showHostInstallHint()) return
        try {
            activity.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW,
                Uri.parse("https://getappweaver.com/install/")))
        } catch (_: android.content.ActivityNotFoundException) {
            android.widget.Toast.makeText(activity, "Open getappweaver.com/install/ on your computer.", android.widget.Toast.LENGTH_LONG).show()
        }
    }

    private fun openExternalUrl(uri: Uri?) {
        if (uri == null || activity.isDestroyed || activity.isFinishing) return
        val scheme = uri.scheme?.lowercase() ?: return
        if (scheme == "http" || scheme == "https") {
            val host = uri.host?.lowercase().orEmpty()
            if (host.isEmpty() || host == HOST || host.endsWith(".$HOST")) return
        } else if (scheme != "mailto") {
            return
        }
        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
        }
        try {
            activity.startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(activity, "No app available to open this link.", Toast.LENGTH_SHORT).show()
        }
    }

    private fun attach() {
        val channel = web.createWebMessageChannel()
        port = channel[0]
        channel[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
                if (port !== this@CompanionView.port) return
                val text = message.data ?: return
                if (text.length > 2_000_000) return
                val body = runCatching { JSONObject(text) }.getOrNull() ?: return
                val id = body.optLong("id")
                val current = device
                if (body.optString("type") == "ui_ready") {
                    readyPage()
                    return
                }
                if (!pageReady && bundle != null) return
                when (body.optString("type")) {
                    "back_handler" -> setBackHandler(body.optBoolean("enabled"))
                    "connection_state" -> {
                        emit("connection", 0, snapshot)
                        emit("fragment_bridge", 0, "1")
                        emit("transfer_bridge", 0, "1")
                        emit("piper_bridge", 0, "1")
                        emit("ready", 0, (current != null).toString())
                        emitHostInstallHint()
                    }
                    "host_install_open" -> openHostInstallGuide()
                    "host_install_dismiss" -> {
                        if (showHostInstallHint()) onboarding.edit().putBoolean("host-installed", true).apply()
                        emitHostInstallHint()
                    }
                    "connection_connect", "connection_scan", "connection_copy", "connection_clear" -> action(body.getString("type"))
                    "connection_update" -> updateAction()
                    "host_ui_status" -> manageHostUi(CompanionDevice.HostUiAction.STATUS)
                    "host_ui_build" -> manageHostUi(CompanionDevice.HostUiAction.BUILD)
                    "host_ui_restart" -> confirmHostRestart()
                    "apk_check" -> {
                        emitApkOffer()
                        checkApkUpdate()
                    }
                    "apk_download" -> downloadAndInstallApk()
                    "open" -> {
                        if (current == null) {
                            emit("close", id, "")
                            return
                        }
                        generation = id
                        socket?.cancel()
                        socket = null
                        openSocket(current, id, revision)
                    }
                    "close" -> if (id == generation) {
                        generation = 0
                        socket?.cancel()
                        socket = null
                    }
                    "send" -> if (id == generation) socket?.send(body.optString("data"))
                    "fragment_get" -> readFragment(port to id, body.optString("fragmentId"), current)
                    "fragment_cancel" -> fragmentReads[port to id]?.cancel()
                    "piper_generate" -> preparePiperAudio(port to id, body.optString("text"), current)
                    "piper_cancel" -> piperReads.remove(port to id)?.cancel()
                    "piper_release" -> synchronized(piperAudio) { piperAudio.remove(body.optString("key")) }
                    "transfer_download" -> downloadTransfer(
                        channel = port,
                        id = id,
                        transferId = body.optString("transferId"),
                        filename = body.optString("filename"),
                        mimeType = body.optString("mimeType"),
                        current = current,
                    )
                    "transfer_prepare_media" -> prepareMediaTransfer(
                        channel = port,
                        id = id,
                        transferId = body.optString("transferId"),
                        filename = body.optString("filename"),
                        mimeType = body.optString("mimeType"),
                        byteLength = body.optLong("byteLength"),
                        cacheKey = body.optString("cacheKey"),
                        current = current,
                    )
                    "transfer_pick_files" -> startFilePicker(
                        channel = port,
                        id = id,
                        multiple = body.optBoolean("multiple", true),
                        accept = body.optString("accept", ""),
                    )
                    "transfer_pick_release" -> {
                        CompanionTransfers.cleanupPickedFiles(pickedFiles.remove(body.optString("pickId")))
                    }
                    "transfer_upload" -> uploadTransfer(
                        channel = port,
                        id = id,
                        pickId = body.optString("pickId"),
                        transferId = body.optString("transferId"),
                        current = current,
                    )
                    "get" -> io.execute {
                        val result = runCatching {
                            val request = checkNotNull(current).authorize(body.optString("path"))
                            current.client.newCall(request).execute().use {
                                JSONObject().put("status", it.code).put("body", it.peekBody(2_000_000).string())
                            }
                        }.getOrElse { JSONObject().put("error", "HTTP request failed") }
                        activity.runOnUiThread { if (port === this@CompanionView.port) emit("response", id, result.toString()) }
                    }
                }
            }
        })
        web.postWebMessage(WebMessage("appweaver-companion-v1", arrayOf(channel[1])), Uri.parse("https://${host(bundle)}"))
    }

    private class TrackedRead(private val timeoutSeconds: Long?) {
        private var cancelled = false
        private var call: Call? = null

        @Synchronized fun track(next: Call): Call {
            check(!cancelled)
            call = next
            timeoutSeconds?.let { next.timeout().timeout(it, TimeUnit.SECONDS) }
            return next
        }

        @Synchronized fun cancel() {
            cancelled = true
            call?.cancel()
        }
    }

    private fun readFragment(key: Pair<WebMessagePort, Long>, fragmentId: String, current: CompanionDevice?) {
        val (channel, id) = key
        if (fragmentReads.containsKey(key)) return
        if (current == null || fragmentReads.size >= MAX_FRAGMENT_REQUESTS) {
            emit("response", id, JSONObject().put("error", "Widget fragment request unavailable").toString())
            return
        }
        val read = TrackedRead(12)
        fragmentReads[key] = read
        fragmentIo.execute {
            val result = runCatching {
                val request = current.authorizeFragment(fragmentId) { read.track(current.client.newCall(it)) }
                read.track(current.client.newCall(request)).execute().use {
                    val bytes = it.peekBody(MAX_FRAGMENT_BYTES + 1L).bytes()
                    check(bytes.size <= MAX_FRAGMENT_BYTES)
                    JSONObject().put("status", it.code).put("body", bytes.toString(Charsets.UTF_8))
                }
            }.getOrElse { JSONObject().put("error", "Widget fragment request failed") }
            activity.runOnUiThread {
                fragmentReads.remove(key)
                if (channel === port) {
                    val body = if (device === current) result else JSONObject().put("error", "Paired connection changed")
                    emit("response", id, body.toString())
                }
            }
        }
    }

    private fun downloadTransfer(
        channel: WebMessagePort,
        id: Long,
        transferId: String,
        filename: String,
        mimeType: String,
        current: CompanionDevice?,
    ) {
        if (current == null) {
            emit("response", id, JSONObject().put("error", "Android companion is not linked").toString())
            return
        }
        if (pendingDownload != null) {
            emit("response", id, JSONObject().put("error", "A save dialog is already open").toString())
            return
        }
        val safeName = CompanionTransfers.sanitizeFilename(filename)
        val safeMime = CompanionTransfers.sanitizeMimeType(mimeType)
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = safeMime
            putExtra(Intent.EXTRA_TITLE, safeName)
        }
        pendingDownload = PendingDownload(
            channel = channel,
            id = id,
            transferId = transferId,
            filename = safeName,
            device = current,
        )
        try {
            @Suppress("DEPRECATION")
            activity.startActivityForResult(intent, REQUEST_SAVE_FILE)
        } catch (_: ActivityNotFoundException) {
            pendingDownload = null
            emit("response", id, JSONObject().put("error", "No file manager app available to save files").toString())
        }
    }

    private fun mediaCacheDir(): File =
        File(activity.cacheDir, "companion-media-v1").apply { mkdirs() }

    private fun clearPiperAudio() {
        piperReads.values.forEach { it.cancel() }
        piperReads.clear()
        synchronized(piperAudio) { piperAudio.clear() }
    }

    private fun preparePiperAudio(request: Pair<WebMessagePort, Long>, text: String, current: CompanionDevice?) {
        val (channel, id) = request
        fun fail(message: String) = emit("response", id, JSONObject().put("error", message).toString())
        if (current == null) return fail("Android Companion is not linked.")
        if (text.isBlank() || text.length > 20_000) return fail("Invalid Piper speech text.")
        if (piperReads.containsKey(request)) return
        if (piperReads.size >= 2) return fail("Piper is busy. Try again shortly.")

        val read = TrackedRead(null)
        piperReads[request] = read
        piperIo.execute {
            val result = runCatching {
                val authorized = current.authorizePiper(text) { read.track(current.client.newCall(it)) }
                read.track(current.transferClient.newCall(authorized)).execute().use { response ->
                    if (response.code == 404) error("Update the paired host to use Piper on Android Companion.")
                    if (!response.isSuccessful) {
                        val detail = runCatching { JSONObject(response.peekBody(4096).string()).getString("error") }.getOrNull()
                        error(detail ?: "Piper request failed (${response.code}).")
                    }
                    check(response.header("Content-Type") == "audio/wav") { "Expected WAV audio from Piper." }
                    val bytes = response.peekBody(MAX_PIPER_AUDIO_BYTES + 1L).bytes()
                    check(bytes.isNotEmpty() && bytes.size <= MAX_PIPER_AUDIO_BYTES) { "Invalid Piper audio size." }
                    bytes
                }
            }
            activity.runOnUiThread {
                if (piperReads[request] !== read) return@runOnUiThread
                piperReads.remove(request)
                if (channel !== port) return@runOnUiThread
                if (device !== current) return@runOnUiThread fail("Paired connection changed.")
                result.fold(onSuccess = { bytes ->
                    val key = "${UUID.randomUUID()}${UUID.randomUUID()}".replace("-", "")
                    synchronized(piperAudio) {
                        if (piperAudio.size >= 4) piperAudio.remove(piperAudio.keys.first())
                        piperAudio[key] = bytes
                    }
                    emit("response", id, JSONObject().put("src", "/media/$key").toString())
                }, onFailure = { failure -> fail(failure.message ?: "Piper request failed.") })
            }
        }
    }

    private fun mediaHash(cacheKey: String): String =
        MessageDigest.getInstance("SHA-256")
            .digest(cacheKey.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

    private fun prepareMediaTransfer(
        channel: WebMessagePort,
        id: Long,
        transferId: String,
        filename: String,
        mimeType: String,
        byteLength: Long,
        cacheKey: String,
        current: CompanionDevice?,
    ) {
        if (current == null) {
            emit("response", id, JSONObject().put("error", "Android companion is not linked").toString())
            return
        }
        if (!Regex("[a-f0-9]{32}").matches(transferId) || cacheKey.isBlank() || cacheKey.length > 512) {
            emit("response", id, JSONObject().put("error", "Invalid media request").toString())
            return
        }
        val safeMime = CompanionTransfers.sanitizeMimeType(mimeType)
        val safeName = CompanionTransfers.sanitizeFilename(filename)
        val hash = mediaHash(cacheKey)
        transferIo.execute {
            val result = runCatching {
                val dir = mediaCacheDir()
                val data = File(dir, "$hash.bin")
                val meta = File(dir, "$hash.json")
                val complete = data.isFile && byteLength > 0 && data.length() == byteLength
                if (!complete) {
                    val temp = File(dir, "$hash.download")
                    val request = current.authorizeDownloadTransfer(transferId, current.mediaClient::newCall)
                    current.mediaClient.newCall(request).execute().use { response ->
                        if (!response.isSuccessful) {
                            val rawError = runCatching { response.peekBody(4096).string() }.getOrNull()
                            val parsedError = rawError?.let { runCatching { JSONObject(it).optString("error") }.getOrNull() }
                                ?.takeIf { it.isNotBlank() }
                            throw IllegalStateException(parsedError ?: "Media download failed (${response.code})")
                        }
                        val body = response.body ?: throw IllegalStateException("Empty media response")
                        temp.outputStream().use { out -> body.byteStream().copyTo(out, bufferSize = 64 * 1024) }
                    }
                    if (byteLength > 0 && temp.length() != byteLength) {
                        temp.delete()
                        throw IllegalStateException("Media download incomplete")
                    }
                    data.delete()
                    check(temp.renameTo(data)) { "Could not store buffered media" }
                    meta.writeText(
                        JSONObject()
                            .put("mimeType", safeMime)
                            .put("bytes", data.length())
                            .put("name", safeName)
                            .toString(),
                    )
                }
                JSONObject().put("ok", true).put("src", "/media/$hash")
            }.getOrElse { failure ->
                JSONObject().put("error", failure.message?.takeIf { it.isNotBlank() } ?: "Media buffering failed")
            }
            activity.runOnUiThread {
                if (channel === port) {
                    val body = if (device === current) result else JSONObject().put("error", "Paired connection changed")
                    emit("response", id, body.toString())
                }
            }
        }
    }

    private fun parseMediaRange(header: String?, length: Long): Pair<Long, Long>? {
        val value = header?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        require(length > 0) { "Range not satisfiable" }
        val spec = value.removePrefix("bytes=").trim()
        require(value.startsWith("bytes=") && ',' !in spec) { "Invalid range" }
        val parts = spec.split('-')
        require(parts.size == 2) { "Invalid range" }
        val (startRaw, endRaw) = parts
        if (startRaw.isEmpty()) {
            val suffix = endRaw.toLongOrNull() ?: throw IllegalArgumentException("Invalid range")
            require(suffix > 0) { "Invalid range" }
            val start = maxOf(0L, length - suffix)
            return start to length - 1
        }
        val start = startRaw.toLongOrNull() ?: throw IllegalArgumentException("Invalid range")
        val end = endRaw.toLongOrNull()?.coerceAtMost(length - 1) ?: length - 1
        require(start in 0 until length && end >= start) { "Range not satisfiable" }
        return start to end
    }

    private fun mediaResponse(hash: String, headers: Map<String, String>): WebResourceResponse {
        val speech = synchronized(piperAudio) { piperAudio[hash] }
        val data = if (speech == null) File(mediaCacheDir(), "$hash.bin") else null
        if (speech == null && data?.isFile != true) return missing()
        val mime = if (speech != null) "audio/wav" else runCatching {
            JSONObject(File(checkNotNull(data).parentFile, "$hash.json").readText()).optString("mimeType")
        }.getOrNull()?.takeIf { it.contains('/') } ?: "application/octet-stream"
        val length = speech?.size?.toLong() ?: checkNotNull(data).length()
        val rangeHeader = headers["Range"] ?: headers["range"]
        val range = try {
            parseMediaRange(rangeHeader, length)
        } catch (_: IllegalArgumentException) {
            return WebResourceResponse(
                mime, null, 416, "Range Not Satisfiable",
                mapOf(
                    "Content-Range" to "bytes */$length",
                    "Accept-Ranges" to "bytes",
                    "Cache-Control" to "no-store",
                ),
                ByteArrayInputStream(byteArrayOf()),
            )
        }
        val start = range?.first ?: 0L
        val end = range?.second ?: length - 1
        val rangeLength = if (length == 0L) 0L else end - start + 1
        val source = if (speech != null) ByteArrayInputStream(speech) else FileInputStream(checkNotNull(data))
        val stream: InputStream = BoundedInputStream(source.also { input ->
            var remainingSkip = start
            while (remainingSkip > 0) {
                val skipped = input.skip(remainingSkip)
                if (skipped > 0) {
                    remainingSkip -= skipped
                } else {
                    if (input.read() == -1) break
                    remainingSkip--
                }
            }
        }, rangeLength)
        val responseHeaders = mutableMapOf(
            "Accept-Ranges" to "bytes",
            "Content-Length" to rangeLength.toString(),
            "Cache-Control" to "no-store",
            "X-Content-Type-Options" to "nosniff",
        )
        return if (range == null) {
            WebResourceResponse(mime, null, 200, "OK", responseHeaders, stream)
        } else {
            responseHeaders["Content-Range"] = "bytes $start-$end/$length"
            WebResourceResponse(mime, null, 206, "Partial Content", responseHeaders, stream)
        }
    }

    private class BoundedInputStream(
        private val source: InputStream,
        private var remaining: Long,
    ) : InputStream() {
        override fun read(): Int {
            if (remaining <= 0) return -1
            val value = source.read()
            if (value >= 0) remaining--
            return value
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (remaining <= 0) return -1
            val toRead = minOf(length.toLong(), remaining).toInt()
            val read = source.read(buffer, offset, toRead)
            if (read > 0) remaining -= read
            return read
        }

        override fun close() = source.close()
    }

    fun onSaveDestinationPicked(resultCode: Int, data: Intent?) {
        val pending = pendingDownload ?: return
        pendingDownload = null
        val destinationUri = if (resultCode == Activity.RESULT_OK) data?.data else null
        if (destinationUri == null) {
            if (pending.channel === port) {
                emit("response", pending.id, JSONObject().put("cancelled", true).toString())
            }
            return
        }
        transferIo.execute {
            val result = runCatching {
                val request = pending.device.authorizeDownloadTransfer(pending.transferId)
                pending.device.transferClient.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) {
                        val rawError = runCatching { response.peekBody(4096).string() }.getOrNull()
                        val parsedError = rawError?.let { runCatching { JSONObject(it).optString("error") }.getOrNull() }
                            ?.takeIf { it.isNotBlank() }
                        runCatching { android.provider.DocumentsContract.deleteDocument(activity.contentResolver, destinationUri) }
                        throw IllegalStateException(parsedError ?: "File download failed (${response.code})")
                    }
                    val body = response.body ?: throw IllegalStateException("Empty download response")
                    val savedName = CompanionTransfers.writeToDocumentUri(
                        context = activity,
                        destinationUri = destinationUri,
                        fallbackFilename = pending.filename,
                        stream = body.byteStream(),
                    )
                    JSONObject().put("ok", true).put("savedName", savedName)
                }
            }.getOrElse { failure ->
                JSONObject().put("error", failure.message?.takeIf { it.isNotBlank() } ?: "File download failed")
            }
            activity.runOnUiThread {
                if (result.optBoolean("ok")) {
                    val savedName = result.optString("savedName", pending.filename)
                    Toast.makeText(activity, "Saved: $savedName", Toast.LENGTH_SHORT).show()
                }
                if (pending.channel === port) {
                    val body = if (device === pending.device) result else JSONObject().put("error", "Paired connection changed")
                    emit("response", pending.id, body.toString())
                }
            }
        }
    }

    private fun startFilePicker(
        channel: WebMessagePort,
        id: Long,
        multiple: Boolean,
        accept: String,
    ) {
        if (pendingPick != null) {
            emit("response", id, JSONObject().put("error", "A file picker is already open").toString())
            return
        }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
            val mimes = accept.split(',').map { it.trim() }.filter { it.contains('/') }
            if (mimes.isNotEmpty() && mimes.all { !it.startsWith(".") }) {
                putExtra(Intent.EXTRA_MIME_TYPES, mimes.toTypedArray())
            }
        }
        pendingPick = channel to id
        try {
            @Suppress("DEPRECATION")
            activity.startActivityForResult(intent, REQUEST_PICK_FILES)
        } catch (_: ActivityNotFoundException) {
            pendingPick = null
            emit("response", id, JSONObject().put("error", "No file picker app available").toString())
        }
    }

    fun onFilesPicked(resultCode: Int, data: Intent?) {
        val pending = pendingPick ?: return
        pendingPick = null
        val (channel, id) = pending
        if (resultCode != Activity.RESULT_OK || data == null) {
            if (channel === port) emit("response", id, JSONObject().put("cancelled", true).toString())
            return
        }
        val uris = mutableListOf<Uri>()
        val clip = data.clipData
        if (clip != null) {
            for (index in 0 until clip.itemCount) {
                clip.getItemAt(index)?.uri?.let(uris::add)
            }
        } else {
            data.data?.let(uris::add)
        }
        if (uris.isEmpty()) {
            if (channel === port) emit("response", id, JSONObject().put("cancelled", true).toString())
            return
        }
        transferIo.execute {
            val result = runCatching {
                val files = CompanionTransfers.inspectPickedUris(activity, uris)
                val pickId = UUID.randomUUID().toString()
                val filesJson = JSONArray()
                for (item in files) {
                    filesJson.put(
                        JSONObject()
                            .put("name", item.name)
                            .put("size", item.size)
                            .put("mimeType", item.mimeType),
                    )
                }
                Triple(pickId, files, JSONObject().put("cancelled", false).put("pickId", pickId).put("files", filesJson))
            }
            activity.runOnUiThread {
                if (channel !== port) {
                    CompanionTransfers.cleanupPickedFiles(result.getOrNull()?.second)
                    return@runOnUiThread
                }
                result.onSuccess { (pickId, files, payload) ->
                    storePickedBatch(pickId, files)
                    emit("response", id, payload.toString())
                }.onFailure { failure ->
                    emit("response", id, JSONObject().put("error", failure.message ?: "Could not inspect selected files").toString())
                }
            }
        }
    }

    private fun clearPickedFiles() {
        pickedFiles.values.forEach(CompanionTransfers::cleanupPickedFiles)
        pickedFiles.clear()
    }

    private fun storePickedBatch(pickId: String, files: List<CompanionTransfers.PickedFile>) {
        while (pickedFiles.size >= MAX_PICKED_BATCHES) {
            val oldest = pickedFiles.keys.firstOrNull() ?: break
            CompanionTransfers.cleanupPickedFiles(pickedFiles.remove(oldest))
        }
        pickedFiles[pickId] = files
    }

    private data class OpenedPastedStream(
        val stream: InputStream,
        val suggestedName: String,
        val mimeType: String,
    )

    private fun handleReceivedContent(payload: ContentInfoCompat): ContentInfoCompat? {
        val split = payload.partition { it.uri != null }
        val uriContent = split.first
        val remaining = split.second
        if (uriContent == null) return remaining

        val activePort = port
        if (activePort == null || device == null) return remaining

        val clip = uriContent.clip
        val fallbackMime = (0 until clip.description.mimeTypeCount)
            .map { clip.description.getMimeType(it) }
            .firstOrNull { it.startsWith("image/") && !it.endsWith("/*") }
            ?: "image/png"

        val resolver = activity.contentResolver
        val opened = mutableListOf<OpenedPastedStream>()
        for (index in 0 until clip.itemCount) {
            val uri = clip.getItemAt(index).uri ?: continue
            val mime = resolver.getType(uri)?.takeIf { it.isNotBlank() } ?: fallbackMime
            var name = ""
            runCatching {
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (idx >= 0 && !cursor.isNull(idx)) name = cursor.getString(idx)
                    }
                }
            }
            val stream = runCatching { resolver.openInputStream(uri) }.getOrNull() ?: continue
            opened.add(OpenedPastedStream(stream = stream, suggestedName = name, mimeType = mime))
        }
        if (opened.isEmpty()) return remaining

        transferIo.execute {
            val staged = mutableListOf<CompanionTransfers.PickedFile>()
            val result = runCatching {
                for (item in opened) {
                    staged.add(
                        CompanionTransfers.stagePastedStream(
                            context = activity,
                            input = item.stream,
                            suggestedName = item.suggestedName,
                            rawMimeType = item.mimeType,
                        ),
                    )
                }
                val pickId = UUID.randomUUID().toString()
                val filesJson = JSONArray()
                for (item in staged) {
                    filesJson.put(
                        JSONObject()
                            .put("name", item.name)
                            .put("size", item.size)
                            .put("mimeType", item.mimeType),
                    )
                }
                Triple(pickId, staged.toList(), JSONObject().put("pickId", pickId).put("files", filesJson))
            }
            if (result.isFailure) {
                opened.forEach { runCatching { it.stream.close() } }
                CompanionTransfers.cleanupPickedFiles(staged)
            }
            activity.runOnUiThread {
                result.onSuccess { (pickId, files, payloadJson) ->
                    if (activePort !== port) {
                        CompanionTransfers.cleanupPickedFiles(files)
                        return@onSuccess
                    }
                    storePickedBatch(pickId, files)
                    emit("transfer_pasted", 0, payloadJson.toString())
                }.onFailure { failure ->
                    Toast.makeText(
                        activity,
                        failure.message?.takeIf { it.isNotBlank() } ?: "Could not paste image",
                        Toast.LENGTH_SHORT,
                    ).show()
                }
            }
        }
        return remaining
    }

    private fun uploadTransfer(
        channel: WebMessagePort,
        id: Long,
        pickId: String,
        transferId: String,
        current: CompanionDevice?,
    ) {
        val files = pickedFiles.remove(pickId)
        if (current == null) {
            CompanionTransfers.cleanupPickedFiles(files)
            emit("response", id, JSONObject().put("error", "Android companion is not linked").toString())
            return
        }
        if (files == null || files.isEmpty()) {
            emit("response", id, JSONObject().put("error", "Selected files are no longer available. Pick them again.").toString())
            return
        }
        transferIo.execute {
            val result = try {
                runCatching {
                    val multipartBody = CompanionTransfers.buildMultipartBody(activity, files)
                    val request = current.authorizeUploadTransfer(transferId, multipartBody)
                    current.transferClient.newCall(request).execute().use { response ->
                        val responseBody = response.peekBody(256 * 1024L).string()
                        JSONObject().put("status", response.code).put("body", responseBody)
                    }
                }.getOrElse { failure ->
                    JSONObject().put("error", failure.message?.takeIf { it.isNotBlank() } ?: "File upload failed")
                }
            } finally {
                CompanionTransfers.cleanupPickedFiles(files)
            }
            activity.runOnUiThread {
                if (channel === port) {
                    val body = if (device === current) result else JSONObject().put("error", "Paired connection changed")
                    emit("response", id, body.toString())
                }
            }
        }
    }

    private fun openSocket(device: CompanionDevice, id: Long, revision: Long) {
        io.execute {
            runCatching {
                val request = device.authorize("/ws")
                activity.runOnUiThread {
                    if (revision != this.revision || id != generation || activity.isDestroyed || activity.isFinishing) return@runOnUiThread
                    socket = device.client.newWebSocket(request, object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) = socketEvent(revision, id, "open")
                        override fun onMessage(webSocket: WebSocket, text: String) = socketEvent(revision, id, "message", text)
                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(code, null) }
                        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = socketEvent(revision, id, "close", reason)
                        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = socketEvent(revision, id, "close", "Connection failed")
                    })
                }
            }.onFailure { socketEvent(revision, id, "close", "WebSocket authorization failed") }
        }
    }

    private fun socketEvent(revision: Long, id: Long, type: String, data: String = "") {
        activity.runOnUiThread {
            if (revision != this.revision || id != generation || activity.isDestroyed || activity.isFinishing) return@runOnUiThread
            if (type == "open") action("socket_open")
            if (type == "close") action("socket_close")
            emit(type, id, data)
        }
    }

    private fun emit(type: String, id: Long, data: String) {
        if (activity.isDestroyed || activity.isFinishing) return
        port?.postMessage(WebMessage(JSONObject().put("type", type).put("id", id).put("data", data).toString()))
    }

    fun dispatchBack(): Boolean {
        if (!handlesBack || !pageReady || port == null) return false
        emit("back", 0, "")
        return true
    }

    private fun setBackHandler(enabled: Boolean) {
        if (handlesBack == enabled) return
        handlesBack = enabled
        unregisterBack?.invoke()
        unregisterBack = null
        if (enabled && Build.VERSION.SDK_INT >= 33) {
            val dispatcher = activity.onBackInvokedDispatcher
            val callback = OnBackInvokedCallback { dispatchBack() }
            dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback)
            unregisterBack = { dispatcher.unregisterOnBackInvokedCallback(callback) }
        }
    }

    fun destroy() {
        setBackHandler(false)
        clearPiperAudio()
        startup?.let(handler::removeCallbacks)
        generation = 0
        socket?.cancel()
        fragmentReads.values.forEach { it.cancel() }
        clearPickedFiles()
        pendingPick = null
        pendingDownload = null
        port?.close()
        port = null
        io.shutdownNow()
        updateIo.shutdownNow()
        apkUpdates.cancel()
        apkIo.shutdownNow()
        iconIo.shutdownNow()
        fragmentIo.shutdownNow()
        transferIo.shutdownNow()
        piperIo.shutdownNow()
        if (::web.isInitialized) {
            (web.parent as? LinearLayout)?.removeView(web)
            web.destroy()
        }
    }

    companion object {
        const val REQUEST_PICK_FILES = 2
        const val REQUEST_SAVE_FILE = 3
        private val PASTE_MIME_TYPES = arrayOf("image/*")
        private const val MAX_PICKED_BATCHES = 8
        private const val MAX_FRAGMENT_REQUESTS = 2
        private const val MAX_FRAGMENT_BYTES = 256 * 1024 // WEB_FRAGMENT_MAX_BYTES
        private const val MAX_PIPER_AUDIO_BYTES = 8 * 1024 * 1024
        private const val HOST = "appweaver.invalid"
        private fun host(bundle: CompanionUi.Bundle?) = bundle?.let { "${it.peer.take(32)}.$HOST" } ?: HOST
        private const val CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'"
        private val SAFE_PATH = Regex("[A-Za-z0-9_./-]+")
        private val MEDIA_PATH = Regex("media/([a-f0-9]{64})")
        private val MEDIA_TYPES = mapOf(
            "html" to "text/html", "js" to "application/javascript", "css" to "text/css",
            "png" to "image/png", "svg" to "image/svg+xml", "ico" to "image/x-icon",
            "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "webp" to "image/webp",
            "woff" to "font/woff", "woff2" to "font/woff2", "json" to "application/json",
        )

        fun assetMime(path: String): String? = if (SAFE_PATH.matches(path) &&
            path.split('/').none { it == "." || it == ".." || it.isEmpty() }
        ) MEDIA_TYPES[path.substringAfterLast('.')] else null

        fun isBundled(context: Context): Boolean = try {
            context.assets.open("companion/index.html").use { true }
        } catch (_: FileNotFoundException) {
            false
        }

        private fun missing() = WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(byteArrayOf()))

        private fun iconResponse(type: String, data: ByteArray) = WebResourceResponse(type, null, 200, "OK",
            mapOf("Content-Security-Policy" to "default-src 'none'; sandbox", "X-Content-Type-Options" to "nosniff",
                "Cache-Control" to "no-store"), ByteArrayInputStream(data))
    }
}
