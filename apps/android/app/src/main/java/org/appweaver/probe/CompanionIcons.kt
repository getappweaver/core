package org.appweaver.probe

import android.content.Context
import android.util.AtomicFile
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

/** Only resolves published image paths, through the paired device's pinned client. */
internal class CompanionIcons(context: Context) {
    private val directory = File(context.cacheDir, "companion-icons-v1")
    private val requests = Semaphore(4)

    fun read(path: String, peer: String, device: CompanionDevice?): ByteArray? {
        val mime = mime(path) ?: return null
        val key = MessageDigest.getInstance("SHA-256").digest("$peer\n$path".toByteArray())
            .joinToString("") { "%02x".format(it) }
        val file = File(directory, key)
        val cached = synchronized(cacheLock) {
            runCatching { AtomicFile(file).readFully().takeIf { it.size in 1..LIMIT } }.getOrNull()
        }
        if (device == null || device.uiPeer != peer || (cached != null && System.currentTimeMillis() - file.lastModified() < TTL_MS)) return cached
        if (!requests.tryAcquire()) return cached
        try {
            val bytes = runCatching {
                val client = device.client.newBuilder().callTimeout(4, TimeUnit.SECONDS).build()
                client.newCall(device.authorizeIcon(path)).execute().use { response ->
                    if (!response.isSuccessful || response.header("Content-Type")?.substringBefore(';') != mime) return@use null
                    val body = response.body ?: return@use null
                    if (body.contentLength() > LIMIT) return@use null
                    val output = ByteArrayOutputStream()
                    val buffer = ByteArray(8192)
                    val input = body.byteStream()
                    while (true) {
                        val count = input.read(buffer)
                        if (count == -1) break
                        if (output.size() + count > LIMIT) return@use null
                        output.write(buffer, 0, count)
                    }
                    output.toByteArray().takeIf { it.isNotEmpty() }
                }
            }.getOrNull() ?: return cached
            runCatching { save(file, bytes) }
            return bytes
        } finally {
            requests.release()
        }
    }

    private fun save(file: File, bytes: ByteArray) = synchronized(cacheLock) {
        val target = AtomicFile(file)
        val stream = target.startWrite()
        try {
            stream.write(bytes)
            target.finishWrite(stream)
        } catch (error: Exception) {
            target.failWrite(stream)
            throw error
        }
        directory.listFiles()?.filter { HASH.matches(it.name) }?.sortedByDescending(File::lastModified)
            ?.drop(128)?.forEach { it.delete() }
    }

    companion object {
        private val cacheLock = Any()
        private const val LIMIT = 256 * 1024
        private const val TTL_MS = 24 * 60 * 60 * 1000L
        private val HASH = Regex("[a-f0-9]{64}")
        private const val NAME = "[A-Za-z0-9_][A-Za-z0-9_.-]*"
        private val PATH = Regex("(?:builtin-icons|plugin-icons/$NAME)/$NAME\\.(svg|png|webp)", RegexOption.IGNORE_CASE)
        fun mime(path: String): String? {
            if (path.length > 511) return null
            return when (PATH.matchEntire(path)?.groupValues?.get(1)?.lowercase()) {
                "svg" -> "image/svg+xml"
                "png" -> "image/png"
                "webp" -> "image/webp"
                else -> null
            }
        }

        val placeholder = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#888" d="M3 3h8v8H3zm10 0h8v8h-8zM3 13h8v8H3zm10 0h8v8h-8z"/></svg>""".toByteArray()
    }
}
