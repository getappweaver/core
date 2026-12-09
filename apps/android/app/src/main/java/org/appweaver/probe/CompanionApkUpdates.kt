package org.appweaver.probe

import android.content.Context
import android.os.Build
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** Public release discovery, independent of the paired host and its TLS client. */
internal class CompanionApkUpdates(context: Context) {
    data class Offer(val tag: String, val version: String, val code: Long) {
        val downloadUrl: String get() = "$RELEASES/download/$tag/$APK"
    }

    private val installed = context.packageManager.getPackageInfo(context.packageName, 0)
    private val installedCode = if (Build.VERSION.SDK_INT >= 28) installed.longVersionCode else {
        @Suppress("DEPRECATION")
        installed.versionCode.toLong()
    }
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

    fun cancel() = client.dispatcher.cancelAll()

    companion object {
        private const val PACKAGE = "org.appweaver.android"
        private const val API = "https://api.github.com/repos/getappweaver/core/releases"
        private const val RELEASES = "https://github.com/getappweaver/core/releases"
        private const val APK = "appweaver-android-arm64.apk"
        private const val METADATA = "appweaver-android-arm64.json"
        private val VERSION = Regex("[0-9]{1,9}\\.[0-9]{1,9}\\.[0-9]{1,9}")
        private val TAG = Regex("v${VERSION.pattern}")
    }
}
