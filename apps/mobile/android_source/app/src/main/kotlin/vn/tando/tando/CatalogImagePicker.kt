package vn.tando.tando

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Matrix
import android.media.ExifInterface
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import io.flutter.plugin.common.MethodChannel

/** Explicit system file picker, no storage permission, bounded decoded JPEG or popup PNG without EXIF. */
class CatalogImagePicker(private val activity: Activity, private val channel: MethodChannel) {
    private val executor = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var pending: MethodChannel.Result? = null
    private var preserveAlpha = false
    private var squareLogo = false

    @Suppress("DEPRECATION")
    fun bind() {
        channel.setMethodCallHandler { call, result ->
            if (call.method != "pick" && call.method != "pickPopup" && call.method != "pickLogo") { result.notImplemented(); return@setMethodCallHandler }
            if (pending != null) { result.error("image_busy", null, null); return@setMethodCallHandler }
            pending = result
            squareLogo = call.method == "pickLogo"
            preserveAlpha = call.method == "pickPopup" || squareLogo
            try {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "image/*"
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                activity.startActivityForResult(intent, REQUEST)
            } catch (_: Exception) { finish(null, "image_unavailable") }
        }
    }

    fun activityResult(code: Int, resultCode: Int, data: Intent?) {
        if (code != REQUEST || pending == null) return
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) { finish(null, null); return }
        if (uri.scheme != "content") { finish(null, "image_unavailable"); return }
        val current = pending
        val keepAlpha = preserveAlpha
        val makeSquare = squareLogo
        try {
            executor.execute {
                val bytes = try {
                    val raw = activity.contentResolver.openInputStream(uri)?.use { input ->
                        val out = ByteArrayOutputStream()
                        val buffer = ByteArray(65536)
                        while (true) {
                            val n = input.read(buffer)
                            if (n < 0) break
                            if (n == 0) continue
                            require(out.size() + n <= 12 * 1024 * 1024)
                            out.write(buffer, 0, n)
                        }
                        out.toByteArray()
                    } ?: error("empty")
                    encode(raw, keepAlpha, makeSquare)
                } catch (_: Exception) { null }
                catch (_: OutOfMemoryError) { null }
                main.post {
                    if (pending === current) finish(bytes, if (bytes == null) "image_unavailable" else null)
                }
            }
        } catch (_: Exception) { finish(null, "image_unavailable") }
    }

    private fun encode(raw: ByteArray, keepAlpha: Boolean, makeSquare: Boolean): ByteArray {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(raw, 0, raw.size, bounds)
        require(bounds.outWidth in 1..20000 && bounds.outHeight in 1..20000)
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 1600) sample *= 2
        var bitmap = BitmapFactory.decodeByteArray(raw, 0, raw.size,
            BitmapFactory.Options().apply { inSampleSize = sample; inPreferredConfig = Bitmap.Config.ARGB_8888 })
            ?: error("decode")
        try {
            if (Build.VERSION.SDK_INT >= 24) {
                val orientation = try {
                    ExifInterface(ByteArrayInputStream(raw)).getAttributeInt(
                        ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
                } catch (_: Exception) { ExifInterface.ORIENTATION_NORMAL }
                val matrix = Matrix()
                when (orientation) {
                    ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.setScale(-1f, 1f)
                    ExifInterface.ORIENTATION_ROTATE_180 -> matrix.setRotate(180f)
                    ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.setScale(1f, -1f)
                    ExifInterface.ORIENTATION_TRANSPOSE -> { matrix.setRotate(90f); matrix.postScale(-1f, 1f) }
                    ExifInterface.ORIENTATION_ROTATE_90 -> matrix.setRotate(90f)
                    ExifInterface.ORIENTATION_TRANSVERSE -> { matrix.setRotate(-90f); matrix.postScale(-1f, 1f) }
                    ExifInterface.ORIENTATION_ROTATE_270 -> matrix.setRotate(270f)
                }
                if (!matrix.isIdentity) {
                    val transformed = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
                    if (transformed !== bitmap) { bitmap.recycle(); bitmap = transformed }
                }
            }
            // Fit the full logo into a transparent 512x512 canvas; no stretching or cropping.
            if (makeSquare) {
                val square = Bitmap.createBitmap(512, 512, Bitmap.Config.ARGB_8888)
                val scale = 512f / maxOf(bitmap.width, bitmap.height)
                val w = bitmap.width * scale
                val h = bitmap.height * scale
                Canvas(square).drawBitmap(bitmap, null, RectF((512f-w)/2, (512f-h)/2, (512f+w)/2, (512f+h)/2), Paint(Paint.FILTER_BITMAP_FLAG))
                bitmap.recycle()
                bitmap = square
            }
            // PNG preserves the alpha channel. Never fall back to JPEG for
            // transparent popup art; reduce dimensions to stay within MAX.
            if (keepAlpha && bitmap.hasAlpha()) {
                while (true) {
                    val out = ByteArrayOutputStream()
                    require(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out))
                    if (out.size() in 8..MAX) return out.toByteArray()
                    val width = maxOf(1, bitmap.width * 3 / 4)
                    val height = maxOf(1, bitmap.height * 3 / 4)
                    require(width < bitmap.width || height < bitmap.height)
                    val smaller = Bitmap.createScaledBitmap(bitmap, width, height, true)
                    if (smaller !== bitmap) { bitmap.recycle(); bitmap = smaller }
                }
            }
            for (quality in listOf(85, 70, 55, 40)) {
                val out = ByteArrayOutputStream()
                require(bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out))
                if (out.size() in 4..MAX) return out.toByteArray()
            }
            error("image too large")
        } finally { bitmap.recycle() }
    }

    private fun finish(bytes: ByteArray?, error: String?) {
        val result = pending ?: return
        pending = null
        if (error == null) result.success(bytes) else result.error(error, null, null)
    }
    fun unbind() {
        channel.setMethodCallHandler(null)
        finish(null, "image_cancelled")
        executor.shutdownNow()
    }
    companion object {
        private const val REQUEST = 7242
        private const val MAX = 2 * 1024 * 1024
    }
}
