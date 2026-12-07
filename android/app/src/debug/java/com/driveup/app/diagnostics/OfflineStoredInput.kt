package com.driveup.app.diagnostics

import java.io.File
import java.security.MessageDigest

/** Private test cache only. Never packages, displays or logs the saved input. */
object OfflineStoredInput {
    fun read(cacheDir: File,nonce: String,digest: String): String {
        require(nonce.matches(Regex("[a-f0-9]{32}")))
        require(digest.matches(Regex("[a-f0-9]{64}")))
        val file=File(cacheDir,"offline_runtime_$nonce.json")
        require(file.length() in 1..(8L*1024*1024))
        val bytes=file.readBytes()
        require(bytes.size in 1..(8*1024*1024))
        val actual=MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") {"%02x".format(it.toInt() and 255)}
        check(actual==digest) {"stored_input_digest"}
        return bytes.toString(Charsets.UTF_8)
    }
}
