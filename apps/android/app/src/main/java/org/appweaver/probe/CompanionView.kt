package org.appweaver.probe

import android.app.Activity
import android.content.Context
import android.os.Build
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebView
import android.webkit.WebViewClient
import android.view.WindowInsets
import android.widget.LinearLayout
import java.io.ByteArrayInputStream
import java.io.FileNotFoundException
import android.net.Uri
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.Executors

/** Hosts the bundled client and its private message port. */
internal class CompanionView(
    private val activity: Activity,
    private val action: (String) -> Unit,
) {
    private lateinit var web: WebView
    private val io = Executors.newSingleThreadExecutor()
    private var port: WebMessagePort? = null
    private var socket: WebSocket? = null
    private var generation = 0L
    private var device: CompanionDevice? = null
    private var snapshot = "{}"

    fun show() {
        val view = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        if (Build.VERSION.SDK_INT >= 30) {
            activity.window.setDecorFitsSystemWindows(false)
            view.setOnApplyWindowInsetsListener { layout, insets ->
                val area = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                layout.setPadding(area.left, area.top, area.right, area.bottom)
                insets
            }
        }
        web = WebView(activity).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

                override fun onPageFinished(view: WebView, url: String) {
                    if (url == "https://$HOST/" && port == null) attach()
                }

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                    val uri = request.url
                    if (request.method != "GET" || uri.scheme != "https" || uri.encodedAuthority != HOST) {
                        return missing()
                    }
                    val path = if (uri.encodedPath == "/") "index.html" else uri.encodedPath.orEmpty().removePrefix("/")
                    if (!SAFE_PATH.matches(path) || path.split('/').any { it == "." || it == ".." || it.isEmpty() }) return missing()
                    val type = MEDIA_TYPES[path.substringAfterLast('.')] ?: return missing()
                    val stream = try { activity.assets.open("companion/$path") } catch (_: FileNotFoundException) { return missing() }
                    return WebResourceResponse(type, if (type.startsWith("text/") || type == "application/javascript") "UTF-8" else null,
                        200, "OK", mapOf("Content-Security-Policy" to CSP, "X-Content-Type-Options" to "nosniff"), stream)
                }
            }
        }
        view.addView(web, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        activity.setContentView(view)
        web.loadUrl("https://$HOST/")
    }

    fun updateConnection(data: JSONObject) {
        snapshot = data.toString()
        emit("connection", 0, snapshot)
    }

    fun copied() = emit("connection_copied", 0, "")

    fun useDevice(next: CompanionDevice?) {
        device = next
        val old = generation
        generation = 0
        socket?.cancel()
        socket = null
        emit("ready", 0, (next != null).toString())
        if (old != 0L) emit("close", old, "")
    }

    private fun attach() {
        val channel = web.createWebMessageChannel()
        port = channel[0]
        channel[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
                val text = message.data ?: return
                if (text.length > 2_000_000) return
                val body = runCatching { JSONObject(text) }.getOrNull() ?: return
                val id = body.optLong("id")
                val current = device
                when (body.optString("type")) {
                    "connection_state" -> {
                        emit("connection", 0, snapshot)
                        emit("ready", 0, (current != null).toString())
                    }
                    "connection_connect", "connection_scan", "connection_copy" -> action(body.getString("type"))
                    "open" -> {
                        if (current == null) {
                            emit("close", id, "")
                            return
                        }
                        generation = id
                        socket?.cancel()
                        socket = null
                        openSocket(current, id)
                    }
                    "close" -> if (id == generation) {
                        generation = 0
                        socket?.cancel()
                        socket = null
                    }
                    "send" -> if (id == generation) socket?.send(body.optString("data"))
                    "get" -> io.execute {
                        val result = runCatching {
                            val request = checkNotNull(current).authorize(body.optString("path"))
                            current.client.newCall(request).execute().use {
                                JSONObject().put("status", it.code).put("body", it.peekBody(2_000_000).string())
                            }
                        }.getOrElse { JSONObject().put("error", "HTTP request failed") }
                        activity.runOnUiThread { emit("response", id, result.toString()) }
                    }
                }
            }
        })
        web.postWebMessage(WebMessage("appweaver-companion-v1", arrayOf(channel[1])), Uri.parse("https://$HOST"))
    }

    private fun openSocket(device: CompanionDevice, id: Long) {
        io.execute {
            runCatching {
                val request = device.authorize("/ws")
                activity.runOnUiThread {
                    if (id != generation || activity.isDestroyed || activity.isFinishing) return@runOnUiThread
                    socket = device.client.newWebSocket(request, object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) = socketEvent(id, "open")
                        override fun onMessage(webSocket: WebSocket, text: String) = socketEvent(id, "message", text)
                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(code, null) }
                        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = socketEvent(id, "close", reason)
                        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = socketEvent(id, "close", "Connection failed")
                    })
                }
            }.onFailure { socketEvent(id, "close", "WebSocket authorization failed") }
        }
    }

    private fun socketEvent(id: Long, type: String, data: String = "") {
        activity.runOnUiThread {
            if (id != generation || activity.isDestroyed || activity.isFinishing) return@runOnUiThread
            if (type == "open") action("socket_open")
            if (type == "close") action("socket_close")
            emit(type, id, data)
        }
    }

    private fun emit(type: String, id: Long, data: String) {
        if (activity.isDestroyed || activity.isFinishing) return
        port?.postMessage(WebMessage(JSONObject().put("type", type).put("id", id).put("data", data).toString()))
    }

    fun destroy() {
        generation = 0
        socket?.cancel()
        port?.close()
        io.shutdownNow()
        if (::web.isInitialized) {
            (web.parent as? LinearLayout)?.removeView(web)
            web.destroy()
        }
    }

    companion object {
        private const val HOST = "appweaver.invalid"
        private const val CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'"
        private val SAFE_PATH = Regex("[A-Za-z0-9_./-]+")
        private val MEDIA_TYPES = mapOf(
            "html" to "text/html", "js" to "application/javascript", "css" to "text/css",
            "png" to "image/png", "svg" to "image/svg+xml", "ico" to "image/x-icon",
            "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "webp" to "image/webp",
            "woff" to "font/woff", "woff2" to "font/woff2", "json" to "application/json",
        )

        fun isBundled(context: Context): Boolean = try {
            context.assets.open("companion/index.html").use { true }
        } catch (_: FileNotFoundException) {
            false
        }

        private fun missing() = WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(byteArrayOf()))
    }
}
