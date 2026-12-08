package vn.tando.tando

import android.content.Intent
import android.util.AtomicFile
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.FileNotFoundException

/** Only a public route code is saved; never a token, API address or user data. */
internal class CustomerRouteBridge(private val activity: MainActivity, private val channel: MethodChannel) {
    private val file = AtomicFile(File(activity.noBackupFilesDir, "fbmn-npp-code-v1"))
    private val valid = Regex("^[A-Z0-9][A-Z0-9_-]{2,47}$")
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
                    "readCode" -> {
                        val code = try { file.readFully().toString(Charsets.UTF_8) } catch (_: FileNotFoundException) { null }
                        result.success(code?.takeIf { valid.matches(it) })
                    }
                    "writeCode" -> {
                        val code = call.arguments as? String ?: error("Invalid code")
                        require(valid.matches(code))
                        val out = file.startWrite()
                        try { out.write(code.toByteArray(Charsets.UTF_8)); file.finishWrite(out) }
                        catch (e: Exception) { file.failWrite(out); throw e }
                        result.success(null)
                    }
                    "clearCode" -> { file.delete(); check(!file.baseFile.exists()); result.success(null) }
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
