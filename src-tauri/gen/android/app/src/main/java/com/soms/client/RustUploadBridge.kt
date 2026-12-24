package com.soms.client

/**
 * Thin JNI boundary into the shell-wide Rust uploader. Kotlin owns Android-only source discovery
 * (`content://`, permissions and metadata); descriptor ownership transfers to Rust at [uploadFd].
 */
object RustUploadBridge {
    private var sourceContext: android.content.Context? = null

    fun initializeSourceAccess(context: android.content.Context) {
        sourceContext = context.applicationContext
        bindSourceAdapter()
    }

    private external fun bindSourceAdapter()

    /** Transfers one OS descriptor to Rust; does not start or manage an upload. */
    fun openSource(path: String): Int {
        val context = sourceContext ?: return -1
        return try {
            val uri = android.net.Uri.parse(path)
            if (uri.scheme != "content" && uri.scheme != "file") return -1
            context.contentResolver.openFileDescriptor(uri, "r")?.use { it.detachFd() } ?: -1
        } catch (_: Exception) { -1 }
    }

    /** Deletes one saved `content://` media or document destination on Rust's command. */
    fun deleteSavedUri(uriString: String): Boolean {
        val context = sourceContext ?: return false
        if (!uriString.startsWith("content://")) return false
        return try {
            val uri = android.net.Uri.parse(uriString)
            context.contentResolver.delete(uri, null, null)
            true
        } catch (_: SecurityException) {
            try {
                android.provider.DocumentsContract.deleteDocument(
                    context.contentResolver,
                    android.net.Uri.parse(uriString),
                )
            } catch (_: Exception) {
                false
            }
        } catch (_: Exception) {
            false
        }
    }

    /** Opens one saved `content://` destination through the OS viewer chooser. Empty return means success. */
    fun openSavedUri(uriString: String, mimeType: String): String {
        val context = sourceContext ?: return "Android media adapter unavailable"
        if (!uriString.startsWith("content://")) return "Invalid content URI"
        val uri = android.net.Uri.parse(uriString)
        val exists = try {
            context.contentResolver.openFileDescriptor(uri, "r")?.use { true } ?: false
        } catch (_: Exception) {
            false
        }
        if (!exists) return "saved file not found"
        return try {
            val resolvedMime = mimeType.ifBlank {
                context.contentResolver.getType(uri) ?: "*/*"
            }
            val viewIntent = android.content.Intent(android.content.Intent.ACTION_VIEW).apply {
                setDataAndType(uri, resolvedMime)
                addFlags(
                    android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION or
                        android.content.Intent.FLAG_ACTIVITY_NEW_TASK,
                )
            }
            context.startActivity(viewIntent)
            ""
        } catch (_: android.content.ActivityNotFoundException) {
            "no application can open this file"
        } catch (error: Exception) {
            error.message ?: "unable to open saved file"
        }
    }

    /** Streams an authenticated media response into a destination descriptor. Empty result means success. */
    external fun streamMediaToFd(path: String, fd: Int, taskId: String): String

    external fun uploadVoicePath(
        path: String,
        contextId: String,
        threadId: Long,
        clientMessageId: String,
        durationMs: Long,
        size: Long,
    )
}
