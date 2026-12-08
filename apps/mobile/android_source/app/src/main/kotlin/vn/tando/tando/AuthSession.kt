package vn.tando.tando

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Per-install, per-package encryption. No backup, no plaintext preferences. */
internal class AuthSession(private val context: Context, private val channel: MethodChannel) {
    private data class Slot(val file: AtomicFile, val alias: String, val aad: ByteArray)
    private fun slot(scope: String?): Slot {
        if (context.packageName != "vn.fbmn.order") {
            require(scope == null)
            return Slot(AtomicFile(File(context.noBackupFilesDir, "tando-auth-v1")),
                "tando-auth-session-v1", context.packageName.toByteArray(Charsets.UTF_8))
        }
        require(scope != null && scope.length <= 640)
        val parts = scope.split('|')
        require(parts.size == 3 && Regex("^[a-z][a-z0-9-]{1,62}$").matches(parts[0]))
        require(parts.drop(1).all { Regex("^https://[a-z0-9.-]+(/[A-Za-z0-9_-]+)*$").matches(it) })
        val digest = MessageDigest.getInstance("SHA-256").digest(scope.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        return Slot(AtomicFile(File(context.noBackupFilesDir, "fbmn-auth-$digest")),
            "fbmn-auth-$digest", ("${context.packageName}|$scope").toByteArray(Charsets.UTF_8))
    }
    private val valid = Regex("^[A-Za-z0-9._~%+=/\\-]{1,2048}$")

    fun bind() {
        channel.setMethodCallHandler { call, result ->
            try {
                check(Build.VERSION.SDK_INT >= 23)
                val scope = (call.arguments as? Map<*, *>)?.get("scope") as? String
                val slot = slot(scope)
                when (call.method) {
                    "read" -> result.success(read(slot))
                    "write" -> {
                        val token = (call.arguments as? String) ?: call.argument<String>("token") ?: error("Invalid token")
                        require(valid.matches(token))
                        write(slot, token)
                        result.success(null)
                    }
                    "rotate" -> {
                        val expected = call.argument<String>("expected") ?: error("Missing session")
                        val token = call.argument<String>("token") ?: error("Invalid token")
                        require(valid.matches(expected) && valid.matches(token))
                        check(read(slot) == expected)
                        write(slot, token, newLogin = false)
                        result.success(null)
                    }
                    "clear" -> {
                        clear(slot)
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            } catch (_: Exception) {
                result.error("secure_storage", "Secure session storage unavailable", null)
            }
        }
    }

    fun unbind() = channel.setMethodCallHandler(null)

    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun key(slot: Slot, create: Boolean): SecretKey {
        val existing = keyStore().getKey(slot.alias, null)
        if (existing is SecretKey) return existing
        check(create && existing == null)
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(slot.alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build())
        return generator.generateKey()
    }

    private fun read(slot: Slot): String? {
        val bytes = try {
            slot.file.openRead().use { input ->
                val data = input.readBytes()
                require(data.size in 29..2077)
                data
            }
        } catch (_: java.io.FileNotFoundException) {
            return null
        }
        require(bytes[0] == 1.toByte())
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(slot, false), GCMParameterSpec(128, bytes.copyOfRange(1, 13)))
        cipher.updateAAD(slot.aad)
        val token = cipher.doFinal(bytes.copyOfRange(13, bytes.size)).toString(Charsets.UTF_8)
        require(valid.matches(token))
        return token
    }

    private fun write(slot: Slot, token: String, newLogin: Boolean = true) {
        if (newLogin) PushState.invalidate(context)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(slot, true))
        cipher.updateAAD(slot.aad)
        val iv = cipher.iv
        require(iv.size == 12)
        val encrypted = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        val stream = slot.file.startWrite()
        try {
            stream.write(byteArrayOf(1) + iv + encrypted)
            slot.file.finishWrite(stream)
        } catch (error: Exception) {
            slot.file.failWrite(stream)
            throw error
        }
    }

    private fun clear(slot: Slot) {
        // Invalidate the encryption key first, even if deleting ciphertext fails.
        try { PushState.invalidate(context) } finally {
            val store = keyStore()
            if (store.containsAlias(slot.alias)) store.deleteEntry(slot.alias)
            slot.file.delete()
            check(!slot.file.baseFile.exists())
        }
    }
}
