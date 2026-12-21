package org.appweaver.probe

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.UUID

internal object CompanionTransfers {
    private const val MAX_STAGED_PASTE_BYTES = 50L * 1024L * 1024L

    private val MIME_EXTENSIONS = mapOf(
        "image/png" to ".png",
        "image/jpeg" to ".jpg",
        "image/webp" to ".webp",
        "image/gif" to ".gif",
        "image/bmp" to ".bmp",
        "image/avif" to ".avif",
    )

    data class PickedFile(
        val uri: Uri,
        val name: String,
        val size: Long,
        val mimeType: String,
        val cleanupFile: File? = null,
    )

    fun sanitizeFilename(rawName: String): String {
        val segment = rawName.substringAfterLast('/').substringAfterLast('\\')
        val cleaned = buildString {
            for (ch in segment) {
                val code = ch.code
                if (code >= 32 && code != 127) append(ch)
            }
        }.trim()
        return if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") "download.bin" else cleaned.take(200)
    }

    fun sanitizeMimeType(rawMime: String): String =
        rawMime.substringBefore(';').trim().takeIf { it.contains('/') } ?: "application/octet-stream"

    fun cleanupPickedFiles(files: List<PickedFile>?) {
        files?.forEach { item ->
            item.cleanupFile?.let { file -> runCatching { file.delete() } }
        }
    }

    fun inspectPickedUris(context: Context, uris: List<Uri>): List<PickedFile> {
        val resolver = context.contentResolver
        return uris.map { uri ->
            var name = ""
            var size = -1L
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) name = cursor.getString(nameIdx)
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = cursor.getLong(sizeIdx)
                }
            }
            val safeName = sanitizeFilename(name.ifBlank { uri.lastPathSegment ?: "upload.bin" })
            val mimeType = resolver.getType(uri)?.takeIf { it.isNotBlank() } ?: "application/octet-stream"
            PickedFile(uri = uri, name = safeName, size = size, mimeType = mimeType)
        }
    }

    fun stagePastedStream(
        context: Context,
        input: InputStream,
        suggestedName: String,
        rawMimeType: String,
    ): PickedFile {
        val mimeType = sanitizeMimeType(rawMimeType)
        val dir = File(context.cacheDir, "pasted-uploads").apply { mkdirs() }
        val ext = MIME_EXTENSIONS[mimeType.lowercase()] ?: ".bin"
        val defaultName = if (mimeType.startsWith("image/")) "pasted-image$ext" else "pasted-file$ext"
        val cleanSuggested = suggestedName.trim().takeIf { it.isNotEmpty() }?.let(::sanitizeFilename)
        val displayName = when {
            cleanSuggested == null || cleanSuggested == "download.bin" -> defaultName
            cleanSuggested.contains('.') -> cleanSuggested
            else -> "$cleanSuggested$ext"
        }
        val tempFile = File(dir, "paste-${UUID.randomUUID()}$ext")
        try {
            var written = 0L
            input.use { src ->
                tempFile.outputStream().use { out ->
                    val buffer = ByteArray(32 * 1024)
                    while (true) {
                        val read = src.read(buffer)
                        if (read <= 0) break
                        written += read
                        if (written > MAX_STAGED_PASTE_BYTES) {
                            throw IOException("Pasted file exceeds maximum size of 50 MB")
                        }
                        out.write(buffer, 0, read)
                    }
                }
            }
            return PickedFile(
                uri = Uri.fromFile(tempFile),
                name = displayName,
                size = written,
                mimeType = mimeType,
                cleanupFile = tempFile,
            )
        } catch (failure: Throwable) {
            runCatching { tempFile.delete() }
            throw failure
        }
    }

    fun writeToDocumentUri(
        context: Context,
        destinationUri: Uri,
        fallbackFilename: String,
        stream: InputStream,
    ): String {
        val resolver = context.contentResolver
        try {
            resolver.openOutputStream(destinationUri, "wt")?.use { out ->
                stream.copyTo(out, bufferSize = 32 * 1024)
            } ?: throw IOException("Could not open selected destination for writing")

            var displayName = sanitizeFilename(fallbackFilename)
            resolver.query(destinationUri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0 && !cursor.isNull(idx)) {
                        cursor.getString(idx)?.takeIf { it.isNotBlank() }?.let { displayName = it }
                    }
                }
            }
            return displayName
        } catch (failure: Throwable) {
            runCatching { DocumentsContract.deleteDocument(resolver, destinationUri) }
            throw failure
        }
    }

    fun buildMultipartBody(context: Context, files: List<PickedFile>): MultipartBody {
        val builder = MultipartBody.Builder().setType(MultipartBody.FORM)
        for (item in files) {
            builder.addFormDataPart("file", item.name, ContentUriRequestBody(context, item))
        }
        return builder.build()
    }

    private class ContentUriRequestBody(
        private val context: Context,
        private val file: PickedFile,
    ) : RequestBody() {
        override fun contentType(): MediaType? = file.mimeType.toMediaTypeOrNull()

        override fun contentLength(): Long = if (file.size > 0L) file.size else -1L

        override fun writeTo(sink: BufferedSink) {
            val input = file.cleanupFile?.inputStream()
                ?: context.contentResolver.openInputStream(file.uri)
                ?: throw IOException("Could not read selected file: ${file.name}")
            input.source().use { source ->
                sink.writeAll(source)
            }
        }
    }
}
