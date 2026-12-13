package vn.tando.tando

import android.app.Activity
import android.content.Intent
import android.content.ClipData
import androidx.core.content.FileProvider
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

/** Bounded, user-selected CSV import and explicit customer contact actions. */
class UtilityBridge(private val activity: Activity, private val channel: MethodChannel) {
    private val executor = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var pending: MethodChannel.Result? = null
    private val invitationExecutor = Executors.newSingleThreadExecutor()
    private var invitationBusy = false
    private var toast: Toast? = null
    private var sharing = false
    private var bound = true
    private val exportCleanup = object : Runnable {
        override fun run() {
            if (!bound) return
            try {
                executor.execute {
                    try { OrderExport.pruneExpired(activity.cacheDir) }
                    catch (_: Exception) { /* Best-effort private-cache cleanup. */ }
                }
            } catch (_: Exception) { /* Executor may be shutting down. */ }
            if (bound) main.postDelayed(this, 60L * 60 * 1000)
        }
    }

    @Suppress("DEPRECATION")
    fun bind() {
        main.post(exportCleanup)
        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "toast" -> {
                    val message = call.argument<String>("message")
                    if (message.isNullOrBlank() || message.length > 500) {
                        result.error("invalid_message", null, null)
                    } else {
                        toast?.cancel()
                        toast = Toast.makeText(activity.applicationContext, message, Toast.LENGTH_SHORT)
                        toast?.show()
                        result.success(null)
                    }
                }
                "contact" -> {
                    val phone = call.argument<String>("phone")
                    val kind = call.argument<String>("kind")
                    if (activity.packageName !in listOf("vn.fbmn.order", BuildConfig.FBMN_ADMIN_APPLICATION_ID) ||
                        phone == null || !Regex("^0[0-9]{9,10}$").matches(phone) ||
                        kind !in listOf("call", "zalo")) {
                        result.error("invalid_phone", null, null)
                    } else {
                        try {
                            val intent = if (kind == "call")
                                Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", phone, null))
                            else Intent(Intent.ACTION_VIEW, Uri.parse("https://zalo.me/" + phone))
                            activity.startActivity(intent)
                            result.success(null)
                        } catch (_: Exception) { result.error("contact_unavailable", null, null) }
                    }
                }
                "directions" -> {
                    val address = call.argument<String>("address")?.trim().orEmpty()
                    val lat = call.argument<Number>("latitude")?.toDouble()
                    val lng = call.argument<Number>("longitude")?.toDouble()
                    val gps = lat != null && lng != null && lat.isFinite() && lng.isFinite() && lat in -90.0..90.0 && lng in -180.0..180.0
                    if (activity.packageName != BuildConfig.FBMN_ADMIN_APPLICATION_ID || address.length > 500 ||
                        (!gps && address.isBlank()) || (!gps && (lat != null || lng != null))) {
                        result.error("invalid_address", null, null)
                    } else {
                        val destination = if (gps) "$lat,$lng" else address
                        val uri = Uri.Builder().scheme("https").authority("www.google.com")
                            .appendPath("maps").appendPath("dir").appendQueryParameter("api", "1")
                            .appendQueryParameter("destination", destination).build()
                        try {
                            activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
                            result.success(null)
                        } catch (_: Exception) { result.error("contact_unavailable", null, null) }
                    }
                }
                "customerInviteQr", "shareCustomerInvite" -> {
                    val link = call.argument<String>("link")
                    if (activity.packageName != BuildConfig.FBMN_ADMIN_APPLICATION_ID ||
                        link == null || !CustomerInviteExport.validLink(link)) {
                        result.error("invalid_invite", null, null)
                    } else {
                        try {
                            if (call.method == "shareCustomerInvite") {
                                val intent = Intent(Intent.ACTION_SEND).apply {
                                    type = "text/plain"
                                    putExtra(Intent.EXTRA_TEXT, link)
                                }
                                activity.startActivity(Intent.createChooser(intent, "Mời khách hàng"))
                                result.success(null)
                            } else {
                                result.success(CustomerInviteExport.preview(link))
                            }
                        } catch (_: Exception) { result.error("invite_unavailable", null, null) }
                    }
                }
                "exportCustomerInvite" -> {
                    val link = call.argument<String>("link")
                    val name = call.argument<String>("nppName")
                    val action = call.argument<String>("action")
                    if (activity.packageName != BuildConfig.FBMN_ADMIN_APPLICATION_ID || invitationBusy ||
                        link == null || !CustomerInviteExport.validLink(link) ||
                        name == null || !CustomerInviteExport.validName(name) ||
                        action !in setOf("saveQr", "shareQr", "printQr")) {
                        result.error("invite_unavailable", null, null)
                        return@setMethodCallHandler
                    }
                    val format = if (action == "printQr") "pdf" else "png"
                    val mime = if (format == "pdf") "application/pdf" else "image/png"
                    val app = activity.applicationContext
                    invitationBusy = true
                    try {
                        invitationExecutor.execute {
                            if (action == "shareQr") {
                                val file = try { CustomerInviteExport.create(app, link, name, format) }
                                catch (_: Exception) { null }
                                catch (_: OutOfMemoryError) { null }
                                main.post {
                                    invitationBusy = false
                                    if (file == null) {
                                        result.error("invite_unavailable", null, null)
                                    } else if (!bound || activity.isFinishing || activity.isDestroyed) {
                                        file.parentFile?.deleteRecursively()
                                        result.error("export_cancelled", null, null)
                                    } else {
                                        try {
                                            val uri = FileProvider.getUriForFile(activity, activity.packageName + ".exports", file)
                                            val intent = Intent(Intent.ACTION_SEND).apply {
                                                type = mime
                                                putExtra(Intent.EXTRA_STREAM, uri)
                                                clipData = ClipData.newRawUri("QR mời khách hàng", uri)
                                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                            }
                                            activity.startActivity(Intent.createChooser(intent, "Chia sẻ ảnh QR"))
                                            result.success(null)
                                        } catch (_: Exception) {
                                            file.parentFile?.deleteRecursively()
                                            result.error("invite_unavailable", null, null)
                                        }
                                    }
                                }
                            } else {
                                // Direct save has no retained-share quota or order-cache lock.
                                var cleanupFailed = false
                                val location = try { CustomerInviteExport.saveNew(app, link, name, format) }
                                catch (_: CustomerInviteExport.SaveCleanupFailure) {
                                    cleanupFailed = true
                                    null
                                }
                                catch (_: Exception) { null }
                                catch (_: OutOfMemoryError) { null }
                                main.post {
                                    invitationBusy = false
                                    if (location != null) {
                                        Toast.makeText(app, "Đã lưu: " + location, Toast.LENGTH_LONG).show()
                                        result.success(null)
                                    } else {
                                        val message = if (cleanupFailed)
                                            "Lưu QR thất bại; hệ thống chưa dọn được tệp tạm. Kiểm tra thư mục tải xuống."
                                        else "Không thể lưu mã QR."
                                        Toast.makeText(app, message, Toast.LENGTH_LONG).show()
                                        result.error(if (cleanupFailed) "invite_cleanup_failed" else "invite_unavailable", null, null)
                                    }
                                }
                            }
                        }
                    } catch (_: Exception) {
                        invitationBusy = false
                        result.error("invite_unavailable", null, null)
                    }
                }
                "shareOrder" -> {
                    val text = call.argument<String>("text")
                    val format = call.argument<String>("format")
                    if (!OrderExport.allowedFormat(activity.packageName, format) || sharing || text.isNullOrBlank() ||
                        text.length > 65536) {
                        result.error("export_unavailable", null, null)
                        return@setMethodCallHandler
                    }
                    val styles = try { OrderExport.parseStyles(call.argument<Any>("styles"), text.length) }
                    catch (_: Exception) {
                        result.error("export_unavailable", null, null)
                        return@setMethodCallHandler
                    }
                    sharing = true
                    try {
                        executor.execute {
                            val file = try { OrderExport.create(activity.cacheDir, text, format!!, styles) }
                            catch (_: Exception) { null }
                            catch (_: OutOfMemoryError) { null }
                            main.post {
                                sharing = false
                                if (!bound || activity.isFinishing || activity.isDestroyed) {
                                    file?.parentFile?.deleteRecursively()
                                    result.error("export_cancelled", null, null)
                                } else if (file == null) {
                                    result.error("export_unavailable", null, null)
                                } else {
                                    try {
                                        val uri = FileProvider.getUriForFile(activity, activity.packageName + ".exports", file)
                                        val intent = Intent(Intent.ACTION_SEND).apply {
                                            type = if (format == "png") "image/png" else "application/pdf"
                                            putExtra(Intent.EXTRA_STREAM, uri)
                                            clipData = ClipData.newRawUri("Đơn hàng Tân Đô", uri)
                                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                        }
                                        activity.startActivity(Intent.createChooser(intent, "Chia sẻ đơn hàng"))
                                        result.success(null)
                                    } catch (_: Exception) {
                                        file.parentFile?.deleteRecursively()
                                        result.error("export_unavailable", null, null)
                                    }
                                }
                            }
                        }
                    } catch (_: Exception) {
                        sharing = false
                        result.error("export_unavailable", null, null)
                    }
                }
                "pickPriceFile" -> {
                    if (activity.packageName != BuildConfig.FBMN_ADMIN_APPLICATION_ID || pending != null) {
                        result.error("file_unavailable", null, null)
                        return@setMethodCallHandler
                    }
                    pending = result
                    try {
                        // CSV MIME types vary between document providers; only
                        // bounded UTF-8 data accepted by the strict Dart parser.
                        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "*/*"
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        activity.startActivityForResult(intent, REQUEST)
                    } catch (_: Exception) { finish(null, "file_unavailable") }
                }
                else -> result.notImplemented()
            }
        }
    }

    fun activityResult(code: Int, resultCode: Int, data: Intent?) {
        if (code != REQUEST || pending == null) return
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) { finish(null, null); return }
        if (uri.scheme != "content") { finish(null, "file_unavailable"); return }
        val current = pending
        try {
            executor.execute {
                val bytes = try {
                    activity.contentResolver.openInputStream(uri)?.use { input ->
                        val out = ByteArrayOutputStream()
                        val buffer = ByteArray(8192)
                        while (true) {
                            val n = input.read(buffer)
                            if (n < 0) break
                            if (n == 0) continue
                            require(out.size() + n <= 262144)
                            out.write(buffer, 0, n)
                        }
                        out.toByteArray()
                    }
                } catch (_: Exception) { null }
                main.post {
                    if (pending === current) finish(bytes, if (bytes == null) "file_unavailable" else null)
                }
            }
        } catch (_: Exception) { finish(null, "file_unavailable") }
    }

    private fun finish(bytes: ByteArray?, error: String?) {
        val result = pending ?: return
        pending = null
        if (error == null) result.success(bytes) else result.error(error, null, null)
    }

    fun unbind() {
        bound = false
        main.removeCallbacks(exportCleanup)
        channel.setMethodCallHandler(null)
        finish(null, "file_cancelled")
        toast?.cancel()
        executor.shutdownNow()
        // Let explicitly requested local saves finish using application context.
        // Sharing still checks the current Activity before opening a chooser.
        invitationExecutor.shutdown()
    }

    companion object {
        private const val REQUEST = 8492
    }
}
