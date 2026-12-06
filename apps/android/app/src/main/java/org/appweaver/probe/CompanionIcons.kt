package org.appweaver.probe

import android.content.Context
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.TimeUnit
import java.util.zip.ZipFile

/** Only resolves published image paths, through the paired device's pinned client. */
internal class CompanionIcons(context: Context) {
    private val legacy = File(context.cacheDir, "companion-icons-v1")
    private val directory = File(context.cacheDir, "companion-icon-archives-v1")

    fun read(path: String, peer: String): ByteArray? {
        if (mime(path) == null) return null
        val archive = File(directory, "$peer.zip")
        if (archive.isFile) return runCatching {
            ZipFile(archive).use { zip ->
                val entry = zip.getEntry(path) ?: return@use null
                zip.getInputStream(entry).use { it.readBounded(LIMIT) }
            }
        }.getOrNull()
        val file = File(legacy, digest("$peer\n$path".toByteArray()))
        return runCatching { file.inputStream().use { it.readBounded(LIMIT) } }.getOrNull()
    }

    fun sync(device: CompanionDevice): String? {
        val client = device.client.newBuilder().callTimeout(15, TimeUnit.SECONDS).build()
        val info = client.newCall(device.authorizeIconArchive()).execute().use { response ->
            if (!response.isSuccessful) return null
            JSONObject(checkNotNull(response.body).byteStream().readBounded(4096).toString(Charsets.UTF_8))
        }
        val hash = info.getString("sha256")
        val size = info.getInt("size")
        check(HASH.matches(hash) && size in 1..MAX_ARCHIVE)
        val destination = File(directory, "${device.uiPeer}.zip")
        if (destination.length() == size.toLong() && digest(destination.readBytes()) == hash) return hash

        val bytes = client.newCall(device.authorizeIconArchive(hash)).execute().use { response ->
            check(response.isSuccessful && response.header("Content-Type") == "application/zip")
            checkNotNull(response.body).byteStream().readBounded(size)
        }
        check(bytes.size == size && digest(bytes) == hash)
        check(directory.isDirectory || directory.mkdirs())
        val staged = Files.createTempFile(directory.toPath(), "icons-", ".tmp").toFile()
        try {
            staged.writeBytes(bytes)
            ZipFile(staged).use { zip ->
                check(zip.size() <= 512)
                val names = mutableSetOf<String>()
                var total = 0
                for (entry in zip.entries()) {
                    check(!entry.isDirectory && mime(entry.name) != null && names.add(entry.name))
                    check(entry.size in 1L..LIMIT.toLong())
                    val data = zip.getInputStream(entry).use { it.readBounded(LIMIT) }
                    check(data.size.toLong() == entry.size)
                    total += data.size
                    check(total <= MAX_TOTAL)
                }
            }
            Files.move(staged.toPath(), destination.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            directory.listFiles()?.filter { it != destination && HASH.matches(it.nameWithoutExtension) && it.extension == "zip" }
                ?.sortedByDescending(File::lastModified)?.drop(3)?.forEach { it.delete() }
            return hash
        } finally {
            staged.delete()
        }
    }

    private fun InputStream.readBounded(limit: Int): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
            val count = read(buffer)
            if (count == -1) return output.toByteArray()
            check(output.size() + count <= limit)
            output.write(buffer, 0, count)
        }
    }

    companion object {
        private const val LIMIT = 256 * 1024
        private const val MAX_TOTAL = 8 * 1024 * 1024
        private const val MAX_ARCHIVE = 9 * 1024 * 1024
        private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it) }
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
