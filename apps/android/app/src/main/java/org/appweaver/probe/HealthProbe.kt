package org.appweaver.probe

import android.os.SystemClock
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL

internal object HealthProbe {
    data class Result(val status: Int?, val body: String?, val error: String?, val elapsedMs: Long) {
        fun describe() = error?.let { "Probe failed: $it" } ?: "HTTP $status\n${body.orEmpty()}"
    }

    fun url(remote: String, port: Int): String {
        require(port in 1..65535)
        return "http://[$remote]:$port/api/health"
    }

    fun run(url: String): Result {
        val start = SystemClock.elapsedRealtime()
        return try {
            val connection = URL(url).openConnection(Proxy.NO_PROXY) as HttpURLConnection
            try {
                connection.connectTimeout = 10_000
                connection.readTimeout = 10_000
                connection.instanceFollowRedirects = false
                val code = connection.responseCode
                val body = if (code == 200) connection.inputStream.use { input ->
                    val buffer = ByteArray(512)
                    var offset = 0
                    while (offset < buffer.size) {
                        val count = input.read(buffer, offset, buffer.size - offset)
                        if (count <= 0) break
                        offset += count
                    }
                    buffer.decodeToString(0, offset)
                } else null
                Result(code, body, null, SystemClock.elapsedRealtime() - start)
            } finally {
                connection.disconnect()
            }
        } catch (failure: Exception) {
            Result(null, null, "${failure.javaClass.simpleName}: ${failure.message.orEmpty()}", SystemClock.elapsedRealtime() - start)
        }
    }
}
