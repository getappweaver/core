package org.appweaver.probe

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.DataInputStream
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream

internal class CompanionUi(context: Context) {
    data class Manifest(val version: String, val bridge: Int, val size: Long, val sha256: String)
    data class Bundle(val peer: String, val sha256: String, val directory: File)

    private val root = File(context.noBackupFilesDir, "companion-ui-v1")
    private val state = context.getSharedPreferences("companion_ui_v1", Context.MODE_PRIVATE)

    fun active(peer: String): Bundle? {
        if (state.getString("peer", null) != peer) return null
        val hash = state.getString("hash", null)?.takeIf(HEX::matches) ?: return null
        val directory = directory(peer, hash)
        return if (File(directory, "index.html").isFile) Bundle(peer, hash, directory) else null
    }

    fun activate(bundle: Bundle): Boolean = state.edit().putString("peer", bundle.peer)
        .putString("hash", bundle.sha256).commit()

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
        check(manifest.bridge == BRIDGE)
        check(root.isDirectory || root.mkdirs())
        val working = java.nio.file.Files.createTempDirectory(root.toPath(), "stage-").toFile()
        try {
            val archive = File(working, "bundle.gz")
            val digest = MessageDigest.getInstance("SHA-256")
            val client = device.client.newBuilder().callTimeout(120, TimeUnit.SECONDS).build()
            client.newCall(device.authorizeUi(manifest = false)).execute().use { response ->
                check(response.isSuccessful) { "The paired server refused the UI download." }
                val body = checkNotNull(response.body)
                val input = body.byteStream()
                archive.outputStream().use { output ->
                    val buffer = ByteArray(32 * 1024)
                    var total = 0L
                    while (true) {
                        check(!Thread.currentThread().isInterrupted)
                        val count = input.read(buffer)
                        if (count == -1) break
                        total += count
                        check(total <= manifest.size) { "The UI download has an unexpected size." }
                        digest.update(buffer, 0, count)
                        output.write(buffer, 0, count)
                    }
                    check(total == manifest.size) { "The UI download was incomplete." }
                }
            }
            check(digest.digest().joinToString("") { "%02x".format(it) } == manifest.sha256) {
                "The UI checksum did not match."
            }
            val assets = File(working, "assets").apply { check(mkdir()) }
            unpack(archive, assets)
            val destination = directory(device.uiPeer, manifest.sha256)
            if (destination.exists()) check(destination.deleteRecursively())
            java.nio.file.Files.move(assets.toPath(), destination.toPath(), java.nio.file.StandardCopyOption.ATOMIC_MOVE)
            return Bundle(device.uiPeer, manifest.sha256, destination)
        } finally {
            working.deleteRecursively()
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
    }
}
