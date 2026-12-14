package vn.tando.tando

import android.content.Intent
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.FileNotFoundException
import org.json.JSONArray
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Authenticated, per-install confirmed binding. Legacy plaintext is comparison-only.
 * A v2 binding is never accepted from plaintext storage, a QR or an incoming intent. */
internal class CustomerRouteBridge(private val activity: MainActivity, private val channel: MethodChannel) {
    private val file = AtomicFile(File(activity.noBackupFilesDir, "fbmn-npp-code-v1"))
    private val valid = Regex("^[A-Z0-9][A-Z0-9_-]{2,47}$")
    private val prefix = "binding:v2:"
    private val alias = "fbmn-confirmed-route-v2"
    private val aad get() = ("${activity.packageName}|confirmed-npp|v2").toByteArray(Charsets.UTF_8)
    private fun key(create: Boolean): SecretKey {
        require(activity.packageName == "vn.fbmn.order")
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = keys.getKey(alias, null)
        if (existing is SecretKey) return existing
        check(create && existing == null)
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true).build())
        return generator.generateKey()
    }
    private fun readSelection(): String? {
        val bytes = try { file.readFully() } catch (_: FileNotFoundException) { return null }
        if (bytes.isEmpty()) return null
        require(bytes.size <= 4125)
        if (bytes[0] == 2.toByte()) {
            require(bytes.size >= 29)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes.copyOfRange(1,13)))
            cipher.updateAAD(aad)
            val value = cipher.doFinal(bytes.copyOfRange(13,bytes.size)).toString(Charsets.UTF_8)
            if (value.isEmpty()) return null
            require(validBinding(value) || validCleanup(value))
            return value
        }
        require(bytes.size <= 4096)
        val value = bytes.toString(Charsets.UTF_8)
        // Old code/JSON/cleanup records are never returned with the trusted
        // prefix. Dart must re-resolve an old selection before migrating it.
        require(valid.matches(value) || validSelection(value) || validCleanup(value))
        return value
    }
    private fun validBinding(value: String): Boolean =
        value.startsWith(prefix) && validSelection(value.removePrefix(prefix))
    private fun validCleanup(value: String): Boolean {
        if (!value.startsWith("cleanup:")) return false
        val scope = value.removePrefix("cleanup:")
        val parts = scope.split('|')
        return scope.length <= 640 && parts.size == 3 &&
            Regex("^[a-z][a-z0-9-]{1,62}$").matches(parts[0]) &&
            parts.drop(1).all { Regex("^https://[a-z0-9.-]+(/[A-Za-z0-9_-]+)*$").matches(it) }
    }
    private fun validSelection(value: String): Boolean {
        if (value.toByteArray(Charsets.UTF_8).size !in 1..4096) return false
        return try {
            val row = JSONArray(value)
            row.length() == 9 && (0..6).all { row.opt(it) is String && row.getString(it).isNotEmpty() } &&
                valid.matches(row.getString(0)) && (row.isNull(7) || row.opt(7) is String) &&
                (row.opt(8) is Int || row.opt(8) is Long) && row.getLong(8) > 0
        } catch (_: Exception) { false }
    }
    private fun persist(value: String) {
        val plain = value.toByteArray(Charsets.UTF_8)
        require(plain.size <= 4096)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        cipher.updateAAD(aad)
        val iv = cipher.iv
        require(iv.size == 12)
        val bytes = byteArrayOf(2) + iv + cipher.doFinal(plain)
        val out = file.startWrite()
        try {
            out.write(bytes)
            // AtomicFile.finishWrite may log sync/rename errors without throwing.
            // Require an explicit successful sync and check committed bytes below.
            out.fd.sync()
        } catch (e: Exception) {
            file.failWrite(out)
            throw e
        }
        file.finishWrite(out)
        check(file.readFully().contentEquals(bytes)) { "Selection commit failed" }
    }
    private var pending = link(activity.intent)
    private var scanResult: MethodChannel.Result? = null
    private var ready = false
    private fun link(intent: Intent?): String? =
        intent?.takeIf { it.action == Intent.ACTION_VIEW }?.dataString?.takeIf { it.length <= 350 }
    fun receive(intent: Intent) {
        val value = link(intent) ?: return
        if (ready) channel.invokeMethod("link", value) else pending = value
    }
    fun bind() {
        channel.setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "takeLink" -> {
                        ready = true
                        val value = pending
                        pending = null
                        result.success(value)
                    }
                    "readSelection" -> result.success(readSelection())
                    "writeSelection" -> {
                        val selection = call.arguments as? String ?: error("Invalid selection")
                        require(validBinding(selection) || validCleanup(selection))
                        persist(selection)
                        result.success(null)
                    }
                    "clearCode" -> {
                        // Only after the scoped credential wipe succeeds.
                        // Keep the same sync/readback guarantee for this sentinel.
                        persist("")
                        result.success(null)
                    }
                    "scan" -> {
                        check(scanResult == null)
                        val scanner = GmsBarcodeScanning.getClient(activity,
                            GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build())
                        scanResult = result
                        try {
                            scanner.startScan()
                                .addOnSuccessListener { finishScan(it.rawValue?.takeIf { value -> value.length <= 350 }) }
                                .addOnCanceledListener { finishScan(null) }
                                .addOnFailureListener { failScan() }
                        } catch (e: Exception) { failScan() }
                    }
                    else -> result.notImplemented()
                }
            } catch (_: Exception) { result.error("npp_unavailable", "NPP action unavailable", null) }
        }
    }
    private fun finishScan(value: String?) {
        val result = scanResult ?: return
        scanResult = null
        result.success(value)
    }
    private fun failScan() {
        val result = scanResult ?: return
        scanResult = null
        result.error("scan_unavailable", "QR scanner unavailable", null)
    }
    fun unbind() {
        ready = false
        finishScan(null)
        channel.setMethodCallHandler(null)
    }
}
