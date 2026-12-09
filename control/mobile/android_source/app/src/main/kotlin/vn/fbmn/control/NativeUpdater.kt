package vn.fbmn.control

import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import android.os.SystemClock

// Native code owns the URL, package identity, manifest validation, files and installer.
// No Flutter-supplied file path or download origin is ever trusted.
internal class NativeUpdater(
    private val activity: MainActivity,
    private val channel: MethodChannel
) {
    companion object {
        // Serial across Activity recreation, so two downloads cannot write the same partial file.
        private val executor = Executors.newSingleThreadExecutor()
        private val deadlineExecutor = Executors.newSingleThreadScheduledExecutor()
    }

    private data class Offer(
        val channel: String, val code: Long, val name: String, val minimum: Long,
        val size: Long, val sha: String, val signer: String, val notes: String,
        val installed: Long
    ) {
        val key: String get() = "$code-$sha"
        val required: Boolean get() = installed < minimum
    }

    fun bind() {
        channel.setMethodCallHandler { call, result ->
            if (call.method !in setOf("check", "download", "install")) {
                result.notImplemented()
                return@setMethodCallHandler
            }
            executor.execute {
                try {
                    when (call.method) {
                        "check" -> reply(result, check())
                        "download" -> {
                            val offer = currentOffer(call)
                            download(offer)
                            reply(result, mapOf("status" to "ready"))
                        }
                        "install" -> {
                            val offer = currentOffer(call)
                            val apk = file(offer, ".apk")
                            verify(apk, offer)
                            activity.runOnUiThread {
                                if (!activity.isFinishing && !activity.isDestroyed) {
                                    try {
                                        // A separate explicit tap is required after returning from Settings.
                                        if (Build.VERSION.SDK_INT >= 26 &&
                                            !activity.packageManager.canRequestPackageInstalls()) {
                                            activity.startActivity(Intent(
                                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                                Uri.parse("package:" + activity.packageName)))
                                            result.success(mapOf("status" to "permission"))
                                        } else {
                                            val uri = FileProvider.getUriForFile(activity,
                                                activity.packageName + ".updates", apk)
                                            val intent = Intent(Intent.ACTION_VIEW)
                                                .setDataAndType(uri, "application/vnd.android.package-archive")
                                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                            activity.startActivity(intent)
                                            result.success(mapOf("status" to "installer"))
                                        }
                                    } catch (_: Exception) {
                                        result.error("installer_failed", "Không mở được trình cài đặt.", null)
                                    }
                                }
                            }
                        }
                    }
                } catch (e: Exception) {
                    val reason = (e as? UpdateFailure)?.reason ?: "network_or_io"
                    activity.runOnUiThread {
                        if (!activity.isDestroyed) result.error(reason, "Không thể cập nhật.", null)
                    }
                }
            }
        }
    }

    fun unbind() = channel.setMethodCallHandler(null)

    private fun reply(result: MethodChannel.Result, value: Map<String, Any>) {
        activity.runOnUiThread {
            if (!activity.isDestroyed) result.success(value)
        }
    }

    private fun fail(reason: String): Nothing = throw UpdateFailure(reason)
    private fun need(condition: Boolean, reason: String) {
        if (!condition) fail(reason)
    }

    private fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
    private fun sha(bytes: ByteArray): String = hex(MessageDigest.getInstance("SHA-256").digest(bytes))

    @Suppress("DEPRECATION")
    private fun flags(): Int = if (Build.VERSION.SDK_INT >= 28)
        PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

    @Suppress("DEPRECATION")
    private fun version(info: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

    @Suppress("DEPRECATION")
    private fun signer(info: PackageInfo): String {
        val signatures = if (Build.VERSION.SDK_INT >= 28) {
            val signing = info.signingInfo ?: fail("signer_missing")
            need(!signing.hasMultipleSigners(), "multiple_signers")
            signing.apkContentsSigners
        } else info.signatures
        if (signatures == null || signatures.size != 1) fail("signer_missing")
        return sha(signatures[0].toByteArray())
    }

    @Suppress("DEPRECATION")
    private fun installed(): PackageInfo =
        activity.packageManager.getPackageInfo(activity.packageName, flags())

    private fun connection(path: String): HttpURLConnection =
        (URL(UpdateContract.origin() + path).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = false
            connectTimeout = 12000
            readTimeout = 20000
            useCaches = false
            setRequestProperty("Accept-Encoding", "identity")
            setRequestProperty("Cache-Control", "no-cache")
        }

    private fun bounded(input: InputStream, limit: Int, deadline: Long): String = input.use { source ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        while (true) {
            need(SystemClock.elapsedRealtime() < deadline, "request_timeout")
            val count = source.read(buffer)
            if (count < 0) break
            need(out.size() + count <= limit, "manifest_too_large")
            out.write(buffer, 0, count)
        }
        out.toString("UTF-8")
    }

    private fun string(json: JSONObject, key: String): String =
        json.opt(key) as? String ?: fail("invalid_manifest")

    private fun number(json: JSONObject, key: String): Long = when (val n = json.opt(key)) {
        is Int -> n.toLong()
        is Long -> n
        else -> fail("invalid_manifest")
    }

    private fun latest(): Offer? {
        val packageName = activity.packageName
        val app = UpdateContract.channel(packageName)
        val installed = installed()
        val conn = connection("/v1/apps/$app/latest")
        val deadline = SystemClock.elapsedRealtime() + 45000L
        val timer = deadlineExecutor.schedule({ conn.disconnect() },45,TimeUnit.SECONDS)
        try {
            val status = conn.responseCode
            if (status == 404) {
                val body = conn.errorStream ?: fail("manifest_unavailable")
                need(JSONObject(bounded(body, 4096, deadline)).optString("error") == "no_release", "manifest_unavailable")
                return null
            }
            need(status == 200, "manifest_unavailable")
            val json = JSONObject(bounded(conn.inputStream, 16384, deadline))
            val code = number(json, "versionCode")
            val minimum = number(json, "minSupportedVersionCode")
            val size = number(json, "size")
            val sha = string(json, "sha256")
            val cert = string(json, "signerSha256")
            val name = string(json, "versionName")
            val notes = string(json, "notes")
            need(number(json, "schema") == 1L && name.length in 1..64 &&
                notes.length in 1..2000, "invalid_manifest")
            need(UpdateContract.validManifest(app, packageName, string(json, "app"),
                string(json, "channel"), string(json, "packageName"), code, minimum, size,
                sha, cert, signer(installed), string(json, "objectKey"),
                string(json, "downloadUrl")), "invalid_manifest")
            val localCode = version(installed)
            if (code <= localCode) return null
            return Offer(app, code, name, minimum, size, sha, cert, notes, localCode)
        } finally {
            timer.cancel(false)
            conn.disconnect()
        }
    }

    private fun directory(): File = File(activity.cacheDir, "fbmn_control_updates").apply {
        if (!isDirectory && !mkdirs()) fail("storage_unavailable")
    }

    private fun file(offer: Offer, suffix: String): File = File(directory(), offer.key + suffix)

    private fun check(): Map<String, Any> {
        val offer = latest() ?: return mapOf("status" to "none")
        return mapOf(
            "status" to "available", "versionCode" to offer.code, "versionName" to offer.name,
            "sha256" to offer.sha, "size" to offer.size, "required" to offer.required,
            "notes" to offer.notes, "ready" to (file(offer, ".apk").length() == offer.size)
        )
    }

    private fun currentOffer(call: MethodCall): Offer {
        val code = call.argument<Number>("versionCode")?.toLong() ?: fail("invalid_request")
        val sha = call.argument<String>("sha256") ?: fail("invalid_request")
        val offer = latest() ?: fail("release_changed")
        need(offer.code == code && offer.sha == sha, "release_changed")
        return offer
    }

    private fun progress(offer: Offer, received: Long) {
        activity.runOnUiThread {
            if (!activity.isDestroyed) channel.invokeMethod("progress",
                mapOf("versionCode" to offer.code, "sha256" to offer.sha,
                    "received" to received, "total" to offer.size))
        }
    }

    private fun discard(part: File, meta: File) {
        if (part.exists() && !part.delete()) fail("storage_unavailable")
        if (meta.exists() && !meta.delete()) fail("storage_unavailable")
    }

    private fun download(offer: Offer) {
        val part = file(offer, ".part.apk")
        val meta = file(offer, ".etag")
        val apk = file(offer, ".apk")
        // Prune only this app's updater-owned cache files when starting a new download.
        directory().listFiles()?.filter {
            it.isFile && it.name.matches(Regex("[0-9]+-[a-f0-9]{64}\\.(part\\.apk|etag|apk)")) &&
                !it.name.startsWith(offer.key + ".")
        }?.forEach { it.delete() }

        if (apk.exists()) {
            try {
                verify(apk, offer)
                progress(offer, offer.size)
                return
            } catch (_: Exception) {
                if (!apk.delete()) fail("storage_unavailable")
            }
        }
        if (part.length() == offer.size) {
            try {
                finish(part, meta, apk, offer)
                progress(offer, offer.size)
                return
            } catch (_: Exception) {
                discard(part, meta)
            }
        }
        var offset = part.length()
        var previousTag = if (meta.isFile && meta.length() <= 256) meta.readText() else null
        if (offset <= 0 || offset >= offer.size || !UpdateContract.isStrongEtag(previousTag)) {
            discard(part, meta)
            offset = 0
            previousTag = null
        }

        val conn = connection(UpdateContract.path(offer.channel, offer.code))
        val deadline = SystemClock.elapsedRealtime() + 300000L
        val timer = deadlineExecutor.schedule({ conn.disconnect() },300,TimeUnit.SECONDS)
        try {
            if (offset > 0) {
                conn.setRequestProperty("Range", "bytes=$offset-")
                conn.setRequestProperty("If-Range", previousTag)
            }
            val status = conn.responseCode
            if (status == 404 || status == 416) {
                discard(part, meta)
                fail("release_changed")
            }
            // Transient errors must not invalidate a previously validated partial.
            if (status == 429 || status in 500..599) fail("download_unavailable")
            val tag = conn.getHeaderField("ETag")
            val length = conn.getHeaderField("Content-Length")?.toLongOrNull()
            val encoding = conn.getHeaderField("Content-Encoding")
            if ((encoding != null && encoding != "identity") ||
                !UpdateContract.isStrongEtag(tag)) {
                discard(part, meta)
                fail("invalid_download")
            }
            if (status == 200) {
                // A Range request may return a whole new representation; never append it.
                if (length != offer.size) {
                    discard(part, meta)
                    fail("invalid_download")
                }
                discard(part, meta)
                offset = 0
            } else if (status == 206) {
                if (tag != previousTag || !UpdateContract.validRange(
                        conn.getHeaderField("Content-Range"), length, offset, offer.size)) {
                    discard(part, meta)
                    fail("invalid_range")
                }
            } else fail("download_unavailable")
            meta.writeText(tag ?: fail("invalid_download"))
            progress(offer, offset)
            var received = offset
            var last = offset
            if (offset > 0 && (!part.isFile || part.length() != offset)) {
                discard(part, meta)
                fail("invalid_range")
            }
            FileOutputStream(part, offset > 0).use { sink ->
                conn.inputStream.use { source ->
                    val buffer = ByteArray(65536)
                    while (true) {
                        need(SystemClock.elapsedRealtime() < deadline, "request_timeout")
                        val count = source.read(buffer)
                        if (count < 0) break
                        if (received + count > offer.size) fail("oversized_download")
                        sink.write(buffer, 0, count)
                        received += count
                        if (received - last >= 512 * 1024 || received == offer.size) {
                            progress(offer, received)
                            last = received
                        }
                    }
                }
                sink.fd.sync()
            }
            need(received == offer.size, "incomplete_download")
        } catch (e: UpdateFailure) {
            if (e.reason == "oversized_download") discard(part, meta)
            throw e
        } finally {
            timer.cancel(false)
            conn.disconnect()
        }
        try {
            finish(part, meta, apk, offer)
        } catch (e: Exception) {
            discard(part, meta)
            throw e
        }
        progress(offer, offer.size)
    }

    private fun finish(part: File, meta: File, apk: File, offer: Offer) {
        verify(part, offer)
        need(part.renameTo(apk), "storage_unavailable")
        meta.delete()
    }

    @Suppress("DEPRECATION")
    private fun verify(apk: File, offer: Offer) {
        need(apk.isFile && apk.length() == offer.size, "size_mismatch")
        val digest = MessageDigest.getInstance("SHA-256")
        apk.inputStream().use { source ->
            val buffer = ByteArray(65536)
            while (true) {
                val count = source.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        need(hex(digest.digest()) == offer.sha, "hash_mismatch")
        val current = installed()
        need(offer.code > version(current) && signer(current) == offer.signer, "installed_changed")
        val archive = activity.packageManager.getPackageArchiveInfo(apk.absolutePath, flags())
            ?: fail("invalid_apk")
        need(archive.packageName == activity.packageName && version(archive) == offer.code &&
            signer(archive) == offer.signer, "apk_identity_mismatch")
    }
}
