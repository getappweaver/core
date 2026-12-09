package org.appweaver.probe

import android.content.Context
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.io.DataInputStream
import java.io.File
import java.io.FileInputStream
import java.io.InterruptedIOException
import java.net.ProtocolException
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream
import javax.net.ssl.SSLException

internal class CompanionUi(context: Context) {
    data class Manifest(val version: String, val bridge: Int, val size: Long, val sha256: String)
    data class Bundle(val peer: String, val sha256: String, val directory: File, val version: String?)
    class DownloadFailure(val diagnostic: String, cause: Exception) : Exception(cause)
    private class DownloadRejected(val reason: String) : Exception(reason)

    private val root = File(context.noBackupFilesDir, "companion-ui-v1")
    private val state = context.getSharedPreferences("companion_ui_v1", Context.MODE_PRIVATE)
    val bundledVersion: String? = runCatching {
        context.assets.open("companion/companion-version.json").use {
            JSONObject(it.readNBytesCompat(256).toString(Charsets.UTF_8)).getString("version")
                .takeIf(VERSION::matches)
        }
    }.getOrNull()

    fun active(peer: String): Bundle? {
        if (state.getString("peer", null) != peer) return null
        val hash = state.getString("hash", null)?.takeIf(HEX::matches) ?: return null
        val directory = directory(peer, hash)
        val version = state.getString("version", null)?.takeIf(VERSION::matches)
        return if (File(directory, "index.html").isFile) Bundle(peer, hash, directory, version) else null
    }

    fun activate(bundle: Bundle): Boolean = state.edit().putString("peer", bundle.peer)
        .putString("hash", bundle.sha256).putString("version", bundle.version).commit()

    fun preferred(peer: String): Bundle? {
        val cached = active(peer) ?: return null
        val bundled = bundledVersion ?: return cached
        val version = cached.version ?: return null
        return cached.takeIf { compareVersions(bundled, version) <= 0 }
    }

    fun compareVersions(left: String, right: String): Int {
        for ((a, b) in left.split('.').zip(right.split('.'))) {
            val order = a.trimStart('0').length.compareTo(b.trimStart('0').length)
                .takeIf { it != 0 } ?: a.trimStart('0').compareTo(b.trimStart('0'))
            if (order != 0) return order
        }
        return 0
    }

    fun forget(bundle: Bundle) {
        if (active(bundle.peer) == bundle) state.edit().clear().commit()
    }

    fun manifest(device: CompanionDevice): Manifest? {
        device.client.newCall(device.authorizeUi(manifest = true)).execute().use { response ->
            if (response.code == 404) return null
            check(response.isSuccessful) { "The paired server refused the UI check." }
            val bytes = checkNotNull(response.body).byteStream().readNBytesCompat(4097)
            check(bytes.size <= 4096) { "Invalid UI manifest." }
            val json = JSONObject(bytes.toString(Charsets.UTF_8))
            val info = Manifest(json.getString("version"), json.getInt("bridge"), json.getLong("size"), json.getString("sha256"))
            check(info.size in 1..LIMIT.toLong() && HEX.matches(info.sha256) && VERSION.matches(info.version)) {
                "Invalid UI manifest."
            }
            return info
        }
    }

    fun download(device: CompanionDevice, manifest: Manifest): Bundle {
        val started = SystemClock.elapsedRealtime()
        var received = 0L
        var stage = "prepare"
        var transferId: String? = null
        var working: File? = null
        try {
            check(manifest.bridge == BRIDGE)
            check(root.isDirectory || root.mkdirs())
            val staging = java.nio.file.Files.createTempDirectory(root.toPath(), "stage-").toFile()
            working = staging
            val archive = File(staging, "bundle.gz")
            val digest = MessageDigest.getInstance("SHA-256")
            val client = device.client.newBuilder().callTimeout(120, TimeUnit.SECONDS).build()
            stage = "request"
            client.newCall(device.authorizeUi(manifest = false)).execute().use { response ->
                transferId = response.header("X-AppWeaver-UI-Transfer")?.takeIf(TRANSFER_ID::matches)
                if (!response.isSuccessful) throw DownloadRejected("HTTP ${response.code}")
                stage = "transfer"
                val body = checkNotNull(response.body)
                val input = body.byteStream()
                archive.outputStream().use { output ->
                    val buffer = ByteArray(32 * 1024)
                    while (true) {
                        if (Thread.currentThread().isInterrupted) throw InterruptedException()
                        val count = input.read(buffer)
                        if (count == -1) break
                        received += count
                        if (received > manifest.size) throw DownloadRejected("unexpected size")
                        digest.update(buffer, 0, count)
                        output.write(buffer, 0, count)
                    }
                    if (received != manifest.size) throw DownloadRejected("incomplete download")
                }
            }
            stage = "verify checksum"
            if (digest.digest().joinToString("") { "%02x".format(it) } != manifest.sha256) {
                throw DownloadRejected("checksum mismatch")
            }
            stage = "unpack"
            val assets = File(staging, "assets").apply { check(mkdir()) }
            unpack(archive, assets)
            stage = "stage bundle"
            val destination = directory(device.uiPeer, manifest.sha256)
            if (destination.exists()) check(destination.deleteRecursively())
            java.nio.file.Files.move(assets.toPath(), destination.toPath(), java.nio.file.StandardCopyOption.ATOMIC_MOVE)
            return Bundle(device.uiPeer, manifest.sha256, destination, manifest.version)
        } catch (error: Exception) {
            val reason = when (error) {
                is DownloadRejected -> error.reason
                is ProtocolException -> when {
                    error.message == "unexpected end of stream" -> "HTTP response ended early"
                    error.message?.startsWith("expected chunk size and optional extensions") == true -> "invalid HTTP chunk framing"
                    else -> "HTTP protocol error"
                }
                is SocketTimeoutException -> "socket timeout"
                is InterruptedIOException -> if (error.message == "timeout") "call timeout" else "I/O interrupted"
                is SSLException -> "TLS error"
                is InterruptedException -> "interrupted"
                else -> error.javaClass.simpleName
            }
            val elapsed = SystemClock.elapsedRealtime() - started
            val transfer = transferId?.let { "; transfer $it" }.orEmpty()
            throw DownloadFailure("UI ${manifest.version} download failed at $stage ($reason; $received/${manifest.size} bytes; $elapsed ms$transfer)", error)
        } finally {
            working?.deleteRecursively()
        }
    }

    fun prune(keep: Bundle?) {
        val activeName = "${state.getString("peer", null)}-${state.getString("hash", null)}"
        root.listFiles()?.forEach { file ->
            if (file != keep?.directory && file.name != activeName && DIRECTORY.matches(file.name)) file.deleteRecursively()
        }
    }

    private fun directory(peer: String, hash: String) = File(root, "$peer-$hash")

    private fun unpack(archive: File, assets: File) {
        DataInputStream(GZIPInputStream(FileInputStream(archive))).use { input ->
            val headerSize = input.readInt()
            check(headerSize in 1..1024 * 1024)
            val header = ByteArray(headerSize).also(input::readFully)
            val entries = JSONArray(header.toString(Charsets.UTF_8))
            check(entries.length() in 1..4096)
            val seen = mutableSetOf<String>()
            val bytes = ByteArray(32 * 1024)
            var total = 0L
            for (i in 0 until entries.length()) {
                check(!Thread.currentThread().isInterrupted)
                val item = entries.getJSONObject(i)
                val path = item.getString("path")
                check(path.length <= 512 && CompanionView.assetMime(path) != null && seen.add(path))
                var remaining = item.getLong("size")
                check(remaining in 0..(LIMIT - total))
                total += remaining
                val destination = File(assets, path)
                destination.parentFile?.mkdirs()
                destination.outputStream().use { output ->
                    while (remaining > 0) {
                        val count = minOf(remaining, bytes.size.toLong()).toInt()
                        input.readFully(bytes, 0, count)
                        output.write(bytes, 0, count)
                        remaining -= count
                    }
                }
            }
            check("index.html" in seen && input.read() == -1)
        }
    }

    private fun java.io.InputStream.readNBytesCompat(limit: Int): ByteArray {
        val bytes = ByteArray(limit)
        var size = 0
        while (size < limit) {
            val count = read(bytes, size, limit - size)
            if (count == -1) break
            size += count
        }
        return bytes.copyOf(size)
    }

    companion object {
        const val BRIDGE = 1
        private const val LIMIT = 32 * 1024 * 1024
        private val HEX = Regex("[a-f0-9]{64}")
        private val DIRECTORY = Regex("[a-f0-9]{64}-[a-f0-9]{64}")
        private val VERSION = Regex("[0-9]+\\.[0-9]+\\.[0-9]+")
        private val TRANSFER_ID = Regex("[a-f0-9]{16}")
    }
}
