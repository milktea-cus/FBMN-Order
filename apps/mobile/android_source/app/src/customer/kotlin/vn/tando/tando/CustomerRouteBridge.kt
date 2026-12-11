package vn.tando.tando

import android.content.Intent
import android.util.AtomicFile
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.FileNotFoundException
import org.json.JSONArray

/** Saves only public confirmed-route comparison metadata; never tokens or user data. */
internal class CustomerRouteBridge(private val activity: MainActivity, private val channel: MethodChannel) {
    private val file = AtomicFile(File(activity.noBackupFilesDir, "fbmn-npp-code-v1"))
    private val valid = Regex("^[A-Z0-9][A-Z0-9_-]{2,47}$")
    private fun readSelection(): String? {
        val bytes = try { file.readFully() } catch (_: FileNotFoundException) { return null }
        if (bytes.isEmpty()) return null
        require(bytes.size <= 4096)
        val value = bytes.toString(Charsets.UTF_8)
        // Invalid nonempty persisted records fail closed, rather than allowing
        // a new selection to overwrite a possibly outstanding cleanup intent.
        require(valid.matches(value) || validSelection(value) || validCleanup(value))
        return value
    }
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
        val bytes = value.toByteArray(Charsets.UTF_8)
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
                        require(validSelection(selection) || validCleanup(selection))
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
