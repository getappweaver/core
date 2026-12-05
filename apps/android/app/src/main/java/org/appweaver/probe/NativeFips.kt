package org.appweaver.probe

import org.json.JSONObject

internal object NativeFips {
    init { System.loadLibrary("appweaver_fips") }

    @JvmStatic external fun identity(secret: String, desktop: String): String
    @JvmStatic external fun start(fd: Int, settings: String): String
    @JvmStatic external fun stop()
    @JvmStatic external fun status(): String

    fun checked(response: String): JSONObject = JSONObject(response).apply {
        if (has("error")) error(getString("error"))
    }
}
