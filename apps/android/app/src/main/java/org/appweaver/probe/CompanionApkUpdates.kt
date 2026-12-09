package org.appweaver.probe

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.FileProvider
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

internal class CompanionApkFileProvider : FileProvider()

/** Public release discovery, independent of the paired host and its TLS client. */
internal class CompanionApkUpdates(private val context: Context) {
    data class Offer(val tag: String, val version: String, val code: Long) {
        val downloadUrl: String get() = "$RELEASES/download/$tag/$APK"
    }

    private val installed = context.packageManager.getPackageInfo(context.packageName, 0)
    private val installedCode = versionCode(installed)
    private val client = OkHttpClient.Builder().callTimeout(8, TimeUnit.SECONDS)
        .followSslRedirects(false).build()

    fun check(): Offer? {
        if (installed.packageName != PACKAGE) return null
        val releases = JSONArray(read("$API?per_page=20", 1_048_576))
        val candidates = mutableListOf<String>()
        for (i in 0 until releases.length()) {
            val release = releases.getJSONObject(i)
            val tag = release.optString("tag_name")
            if (!TAG.matches(tag) || release.optBoolean("draft", true) || release.optBoolean("prerelease", true)) continue
            val assets = release.getJSONArray("assets")
            val uploaded = (0 until assets.length()).map { assets.getJSONObject(it) }
                .filter { it.optString("state") == "uploaded" && it.optLong("size") > 0 }
                .map { it.optString("name") }.toSet()
            if (APK in uploaded && "$APK.sha256" in uploaded && METADATA in uploaded) candidates.add(tag)
        }
        val tag = candidates.maxWithOrNull(compareBy<String>(
            { it.drop(1).split('.')[0].toLong() },
            { it.split('.')[1].toLong() },
            { it.split('.')[2].toLong() },
        )) ?: return null
        val metadata = JSONObject(read("$RELEASES/download/$tag/$METADATA", 4096))
        check(metadata.getInt("schema") == 1 && metadata.getString("packageName") == installed.packageName)
        val version = metadata.getString("versionName")
        val code = metadata.getLong("versionCode")
        check(VERSION.matches(version) && code > 0)
        return if (code > installedCode) Offer(tag, version, code) else null
    }

    private fun read(url: String, limit: Long): String {
        val request = Request.Builder().url(url).header("User-Agent", "AppWeaver-Android").build()
        return client.newCall(request).execute().use {
            check(it.isSuccessful)
            val bytes = it.peekBody(limit + 1).bytes()
            check(bytes.size.toLong() <= limit)
            bytes.toString(Charsets.UTF_8)
        }
    }

    fun download(offer: Offer, progress: (Int) -> Unit): File {
        check(installed.packageName == PACKAGE && TAG.matches(offer.tag) && offer.code > installedCode)
        val checksum = read("${offer.downloadUrl}.sha256", 512).trim()
        val expected = CHECKSUM.matchEntire(checksum)?.groupValues?.get(1)
            ?: error("Invalid APK checksum")
        val verifiedDir = File(context.cacheDir, "companion-apk").apply { check(isDirectory || mkdir()) }
        verifiedDir.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86_400_000L }
            ?.forEach { it.delete() }
        val staging = File.createTempFile("companion-update-", ".apk", context.cacheDir)
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            val request = Request.Builder().url(offer.downloadUrl)
                .header("User-Agent", "AppWeaver-Android").build()
            client.newBuilder().callTimeout(300, TimeUnit.SECONDS).build().newCall(request).execute().use { response ->
                check(response.isSuccessful)
                val body = checkNotNull(response.body)
                val length = body.contentLength()
                check(length == -1L || length in 1L..MAX_APK_BYTES)
                var received = 0L
                var percent = 0
                body.byteStream().use { input ->
                    staging.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            if (Thread.currentThread().isInterrupted) throw InterruptedException()
                            val count = input.read(buffer)
                            if (count == -1) break
                            received += count
                            check(received <= MAX_APK_BYTES && (length < 0 || received <= length))
                            digest.update(buffer, 0, count)
                            output.write(buffer, 0, count)
                            if (length > 0) {
                                val next = (received * 100 / length).toInt()
                                if (next >= percent + 5 || next == 100) {
                                    percent = next
                                    progress(next)
                                }
                            }
                        }
                    }
                }
                check(received > 0 && (length < 0 || received == length))
            }
            check(digest.digest().joinToString("") { "%02x".format(it) } == expected)
            verifyApk(staging, offer)
            val verified = File(verifiedDir, staging.name)
            check(staging.renameTo(verified))
            return verified
        } finally {
            staging.delete()
        }
    }

    @Suppress("DEPRECATION")
    private fun verifyApk(file: File, offer: Offer) {
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES
            else PackageManager.GET_SIGNATURES
        val manager = context.packageManager
        val current = manager.getPackageInfo(installed.packageName, flags)
        val candidate = checkNotNull(manager.getPackageArchiveInfo(file.absolutePath, flags))
        check(candidate.packageName == current.packageName && candidate.versionName == offer.version &&
            versionCode(candidate) == offer.code && versionCode(candidate) > versionCode(current))
        val signers = signers(current)
        check(signers.isNotEmpty() && signers == signers(candidate))
    }

    @Suppress("DEPRECATION")
    private fun signers(info: PackageInfo) = if (Build.VERSION.SDK_INT >= 28) {
        info.signingInfo?.apkContentsSigners.orEmpty().toSet()
    } else info.signatures.orEmpty().toSet()

    @Suppress("DEPRECATION")
    private fun versionCode(info: PackageInfo) = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode
        else info.versionCode.toLong()

    fun cancel() = client.dispatcher.cancelAll()

    companion object {
        private const val PACKAGE = "org.appweaver.android"
        private const val API = "https://api.github.com/repos/getappweaver/core/releases"
        private const val RELEASES = "https://github.com/getappweaver/core/releases"
        private const val APK = "appweaver-android-arm64.apk"
        private const val METADATA = "appweaver-android-arm64.json"
        private const val MAX_APK_BYTES = 256L * 1024 * 1024
        private val CHECKSUM = Regex("([a-f0-9]{64}) [ *]${Regex.escape(APK)}")
        private val VERSION = Regex("[0-9]{1,9}\\.[0-9]{1,9}\\.[0-9]{1,9}")
        private val TAG = Regex("v${VERSION.pattern}")
    }
}
