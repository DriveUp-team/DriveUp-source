package com.driveup.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class PersistedMemberSession(val refreshToken: String, val scope: String) {
    override fun toString() = "PersistedMemberSession(redacted)"
}

/** Keeps refresh credentials outside WebView storage and Android backup. */
internal interface MemberSessionStore {
    fun read(namespace: String): PersistedMemberSession?
    fun write(namespace: String, session: PersistedMemberSession)
    fun clear()
}

internal class NativeSessionVault(context: Context) : MemberSessionStore {
    private val file = AtomicFile(File(context.noBackupFilesDir, "member-session-v1"))
    private val alias = "driveup.member-session.v1"

    private fun key(create: Boolean): SecretKey? {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        if (!create) return null
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }

    override fun read(namespace: String): PersistedMemberSession? {
        if (!file.baseFile.isFile) return null
        return runCatching {
            val bytes = file.readFully()
            if (bytes.size !in 29..16_384) return null
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(false) ?: return null, GCMParameterSpec(128, bytes, 0, 12))
            cipher.updateAAD(namespace.toByteArray(Charsets.UTF_8))
            val payload = JSONObject(cipher.doFinal(bytes, 12, bytes.size - 12).toString(Charsets.UTF_8))
            PersistedMemberSession(payload.getString("refresh"), payload.getString("scope"))
        }.getOrNull()
    }

    override fun write(namespace: String, session: PersistedMemberSession) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, requireNotNull(key(true)))
        check(cipher.iv.size == 12)
        cipher.updateAAD(namespace.toByteArray(Charsets.UTF_8))
        val payload = JSONObject().put("refresh", session.refreshToken).put("scope", session.scope)
        val bytes = cipher.iv + cipher.doFinal(payload.toString().toByteArray(Charsets.UTF_8))
        val output = file.startWrite()
        try {
            output.write(bytes)
            file.finishWrite(output)
        } catch (failure: Exception) {
            file.failWrite(output)
            throw failure
        }
    }

    override fun clear() {
        file.delete()
        check(!file.baseFile.exists()) { "저장된 로그인 정보를 지우지 못했어요." }
    }
}
