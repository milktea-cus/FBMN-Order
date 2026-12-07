package vn.tando.tando

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Per-install, per-package encryption. No backup, no plaintext preferences. */
internal class AuthSession(private val context: Context, private val channel: MethodChannel) {
    private val file = AtomicFile(File(context.noBackupFilesDir, "tando-auth-v1"))
    private val alias = "tando-auth-session-v1"
    private val aad = context.packageName.toByteArray(Charsets.UTF_8)
    private val valid = Regex("^[A-Za-z0-9._~%+=/\\-]{1,2048}$")

    fun bind() {
        channel.setMethodCallHandler { call, result ->
            try {
                check(Build.VERSION.SDK_INT >= 23)
                when (call.method) {
                    "read" -> result.success(read())
                    "write" -> {
                        val token = call.arguments as? String ?: error("Invalid token")
                        require(valid.matches(token))
                        write(token)
                        result.success(null)
                    }
                    "rotate" -> {
                        val expected = call.argument<String>("expected") ?: error("Missing session")
                        val token = call.argument<String>("token") ?: error("Invalid token")
                        require(valid.matches(expected) && valid.matches(token))
                        check(read() == expected)
                        write(token, newLogin = false)
                        result.success(null)
                    }
                    "clear" -> {
                        clear()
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

    private fun key(create: Boolean): SecretKey {
        val existing = keyStore().getKey(alias, null)
        if (existing is SecretKey) return existing
        check(create && existing == null)
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build())
        return generator.generateKey()
    }

    private fun read(): String? {
        val bytes = try {
            file.openRead().use { input ->
                val data = input.readBytes()
                require(data.size in 29..2077)
                data
            }
        } catch (_: java.io.FileNotFoundException) {
            return null
        }
        require(bytes[0] == 1.toByte())
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes.copyOfRange(1, 13)))
        cipher.updateAAD(aad)
        val token = cipher.doFinal(bytes.copyOfRange(13, bytes.size)).toString(Charsets.UTF_8)
        require(valid.matches(token))
        return token
    }

    private fun write(token: String, newLogin: Boolean = true) {
        if (newLogin) PushState.invalidate(context)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        cipher.updateAAD(aad)
        val iv = cipher.iv
        require(iv.size == 12)
        val encrypted = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        val stream = file.startWrite()
        try {
            stream.write(byteArrayOf(1) + iv + encrypted)
            file.finishWrite(stream)
        } catch (error: Exception) {
            file.failWrite(stream)
            throw error
        }
    }

    private fun clear() {
        // Invalidate the encryption key first, even if deleting ciphertext fails.
        try { PushState.invalidate(context) } finally {
            val store = keyStore()
            if (store.containsAlias(alias)) store.deleteEntry(alias)
            file.delete()
            check(!file.baseFile.exists())
        }
    }
}
