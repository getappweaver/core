package org.appweaver.probe

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.net.Proxy
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.Signature
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

internal class CompanionDevice(private val settings: JSONObject) {
    private val pin = settings.getString("pin")
    private val host = settings.getString("mesh")
    private val port = settings.getInt("port")
    private val base = "https://[$host]:$port"
    private val alias = "appweaver-companion-$pin"
    val uiPeer = uiPeer(settings)

    init {
        require(pin.matches(Regex("[0-9a-f]{64}")) && host.matches(Regex("fd[0-9a-fA-F:]+")) && port in 1..65535)
    }

    private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private val publicKey get() = Base64.encodeToString(requireNotNull(store.getCertificate(alias)).publicKey.encoded, Base64.NO_WRAP)

    private val trust = object : X509TrustManager {
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) { throw CertificateException("Unexpected client certificate") }
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
            val cert = chain.firstOrNull() ?: throw CertificateException("Missing server certificate")
            cert.checkValidity()
            val actual = MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString("") { "%02x".format(it) }
            if (actual != pin) throw CertificateException("Server identity does not match the pairing QR")
        }
    }
    val client: OkHttpClient = OkHttpClient.Builder()
        .sslSocketFactory(SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }.socketFactory, trust)
        .proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS).readTimeout(10, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS).build()

    val transferClient: OkHttpClient = client.newBuilder()
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .callTimeout(150, TimeUnit.SECONDS)
        .build()

    // Media buffering over imperfect FIPS links: no overall call deadline,
    // generous per-read stall timeout so slow trickles still complete.
    val mediaClient: OkHttpClient = transferClient.newBuilder()
        .readTimeout(300, TimeUnit.SECONDS)
        .callTimeout(0, TimeUnit.SECONDS)
        .build()

    private fun sign(payload: String): String = Base64.encodeToString(Signature.getInstance("SHA256withECDSA").run {
        initSign((store.getEntry(alias, null) as KeyStore.PrivateKeyEntry).privateKey)
        update(payload.toByteArray(Charsets.UTF_8))
        sign()
    }, Base64.NO_WRAP)

    fun enroll(context: Context, ticket: JSONObject) {
        if (!store.containsAlias(alias)) {
            KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply {
                initialize(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256).build())
                generateKeyPair()
            }
        }
        val secret = ticket.getString("secret")
        val key = publicKey
        val body = JSONObject().put("secret", secret).put("publicKey", key)
            .put("model", listOf(Build.MANUFACTURER, Build.MODEL).joinToString(" ").trim())
            .put("signature", sign("aw-enroll-v1\n$pin\n$secret\n$key"))
        val req = Request.Builder().url("$base/api/companion/enroll")
            .post(body.toString().toRequestBody("application/json".toMediaType())).build()
        val deadline = android.os.SystemClock.elapsedRealtime() + 30_000
        while (true) {
            require(ticket.getLong("expires") > System.currentTimeMillis()) { "Pairing code expired; generate a fresh QR" }
            try {
                client.newCall(req).execute().use { check(it.code == 200) { "Pairing rejected (${it.code}); generate a fresh QR" } }
                break
            } catch (failure: java.net.ConnectException) {
                if (android.os.SystemClock.elapsedRealtime() >= deadline) throw failure
            } catch (failure: java.net.SocketTimeoutException) {
                if (android.os.SystemClock.elapsedRealtime() >= deadline) throw failure
            }
            android.os.SystemClock.sleep(500)
        }
        check(prefs(context).edit().putString("server", JSONObject(settings.toString()).apply {
            remove("secret")
            remove("expires")
        }.toString()).commit()) { "Could not save the linked server" }
    }

    fun authorize(target: String): Request {
        require(target in setOf("/ws", "/api/health", "/api/commands"))
        return signGet(target)
    }

    fun authorizeFragment(id: String, newCall: (Request) -> Call): Request {
        require(id.matches(Regex("[a-f0-9]{32}")))
        return signGet("/api/web-fragments/v1/$id", newCall)
    }

    fun authorizePiper(text: String, newCall: (Request) -> Call): Request {
        val body = JSONObject().put("text", text).toString().toRequestBody("application/json".toMediaType())
        return signRequest("/api/companion/piper/v1", "POST", newCall, body)
    }

    fun authorizeDownloadTransfer(id: String, newCall: (Request) -> Call = transferClient::newCall): Request {
        require(id.matches(Regex("[a-f0-9]{32}")))
        return signRequest("/api/web-transfers/v1/download/$id", "GET", newCall)
    }

    fun authorizeUploadTransfer(
        id: String,
        body: RequestBody,
        newCall: (Request) -> Call = transferClient::newCall,
    ): Request {
        require(id.matches(Regex("[a-f0-9]{32}")))
        return signRequest("/api/web-transfers/v1/upload/$id", "POST", newCall, body)
    }

    fun authorizeUi(manifest: Boolean): Request = signGet(
        if (manifest) "/api/companion/ui/v1/manifest" else "/api/companion/ui/v1/bundle",
    )

    fun authorizeIconArchive(hash: String? = null): Request {
        require(hash == null || Regex("[a-f0-9]{64}").matches(hash))
        return signGet(if (hash == null) "/api/companion/icons/v1/manifest"
            else "/api/companion/icons/v1/archive?sha256=$hash")
    }

    enum class HostUiAction(val method: String, val path: String) {
        STATUS("GET", "/api/companion/host-ui"),
        BUILD("POST", "/api/companion/host-ui/build"),
        RESTART("POST", "/api/companion/host-ui/restart"),
    }

    fun authorizeHostUi(action: HostUiAction): Request = signRequest(action.path, action.method, client::newCall)

    private fun signGet(target: String, newCall: (Request) -> Call = client::newCall): Request =
        signRequest(target, "GET", newCall)

    private fun signRequest(
        target: String,
        method: String,
        newCall: (Request) -> Call,
        body: RequestBody? = null,
    ): Request {
        val req = Request.Builder().url("$base/api/companion/challenge")
            .header("X-AppWeaver-Device", publicKey).post(ByteArray(0).toRequestBody()).build()
        val nonce = newCall(req).execute().use {
            check(it.code == 200) { "Linked device was not accepted (${it.code})" }
            JSONObject(it.peekBody(1024).string()).getString("nonce")
        }
        require(nonce.matches(Regex("[a-f0-9]{64}")))
        val requestBody = body ?: if (method == "POST") ByteArray(0).toRequestBody() else null
        return Request.Builder().url(base + target).header("X-AppWeaver-Nonce", nonce)
            .header("X-AppWeaver-Proof", sign("aw-request-v1\n$pin\n$nonce\n$method\n$target"))
            .method(method, requestBody).build()
    }

    /** Wait for the selected path without submitting the one-use enrollment ticket. */
    fun checkPath(enrolling: Boolean, budgetMs: Long) {
        val deadline = android.os.SystemClock.elapsedRealtime() + budgetMs
        val probe = client.newBuilder().callTimeout(2500, TimeUnit.MILLISECONDS).build()
        val request = Request.Builder().url("$base/api/health").build()
        while (true) {
            try {
                probe.newCall(request).execute().use { response ->
                    // The mesh-only listener requires a device proof for this route.
                    check(response.code == 401) { "Unexpected companion listener response (${response.code})" }
                }
                break
            } catch (failure: java.io.IOException) {
                if (failure is javax.net.ssl.SSLException || android.os.SystemClock.elapsedRealtime() >= deadline) throw failure
                Thread.sleep(400)
            }
        }
        if (!enrolling) {
            val authorized = authorize("/api/health")
            probe.newCall(authorized).execute().use {
                check(it.code == 200) { "Linked device was not accepted (${it.code})" }
            }
        }
    }

    companion object {
        fun uiPeer(settings: JSONObject): String = MessageDigest.getInstance("SHA-256")
            .digest("${settings.getString("pin")}\n${settings.getString("mesh")}\n${settings.getInt("port")}".toByteArray())
            .joinToString("") { "%02x".format(it) }

        private fun prefs(context: Context) = context.getSharedPreferences("companion_device", Context.MODE_PRIVATE)
        fun saved(context: Context): JSONObject? = prefs(context).getString("server", null)?.let(::JSONObject)
    }
}
