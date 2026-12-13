package vn.tando.tando

import android.content.Context
import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.common.BitMatrix
import com.google.zxing.qrcode.QRCodeWriter
import io.flutter.FlutterInjector
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.util.UUID

/** Local public invitation artwork, not a new invitation or a credential.
 * Keep the QR quiet zone white, do not overlay a logo on the modules. */
object CustomerInviteExport {
    private val linkPattern = Regex("^https://[a-z0-9.-]+/npp/[A-Z0-9][A-Z0-9_-]{2,47}$")
    fun validLink(link: String?): Boolean = link != null && link.length <= 320 && linkPattern.matches(link)
    fun validName(name: String?): Boolean = name != null && name.isNotEmpty() &&
        name.length <= 100 && name.trim() == name && name.none { it.code < 32 || it.code == 127 }

    internal fun matrix(link: String, size: Int): BitMatrix {
        require(validLink(link) && size in 512..1200)
        return QRCodeWriter().encode(link, BarcodeFormat.QR_CODE, size, size,
            mapOf(EncodeHintType.MARGIN to 4))
    }

    private fun bitmap(link: String, size: Int): Bitmap {
        val qr = matrix(link, size)
        val pixels = IntArray(qr.width * qr.height) { i ->
            if (qr[i % qr.width, i / qr.width]) Color.BLACK else Color.WHITE
        }
        return Bitmap.createBitmap(pixels, qr.width, qr.height, Bitmap.Config.ARGB_8888)
    }

    fun preview(link: String): ByteArray {
        val image = bitmap(link, 768)
        try {
            val out = ByteArrayOutputStream()
            check(image.compress(Bitmap.CompressFormat.PNG, 100, out))
            return out.toByteArray()
        } finally { image.recycle() }
    }

    private fun text(canvas: Canvas, value: String, top: Float, size: Float, bold: Boolean = false): Int {
        val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            textSize = size
            color = Color.rgb(53, 39, 78)
            typeface = Typeface.create("sans-serif", if (bold) Typeface.BOLD else Typeface.NORMAL)
        }
        val layout = StaticLayout.Builder.obtain(value, 0, value.length, paint, 1080)
            .setAlignment(Layout.Alignment.ALIGN_CENTER).setIncludePad(true).build()
        canvas.save()
        canvas.translate(80f, top)
        layout.draw(canvas)
        canvas.restore()
        return layout.height
    }

    private fun poster(context: Context, link: String, name: String): Bitmap {
        require(validLink(link) && validName(name))
        val image = Bitmap.createBitmap(1240, 1754, Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(image)
            canvas.drawColor(Color.WHITE)
            val key = FlutterInjector.instance().flutterLoader().getLookupKeyForAsset("assets/branding/admin.webp")
            val logo = context.assets.open(key).use { BitmapFactory.decodeStream(it) } ?: error("Brand image missing")
            try {
                val scale = minOf(540f / logo.width, 150f / logo.height)
                val w = logo.width * scale
                val h = logo.height * scale
                canvas.drawBitmap(logo, null, RectF((1240f-w)/2, 70f, (1240f+w)/2, 70f+h),
                    Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG))
            } finally { logo.recycle() }
            val nameSize = if (name.length > 60) 30f else 42f
            val nameHeight = text(canvas, name, 248f, nameSize, true)
            val headingTop = 248f + nameHeight + 20f
            val headingHeight = text(canvas, "QUÉT MÃ ĐẶT HÀNG", headingTop, 40f, true)
            val qrTop = headingTop + headingHeight + 24f
            val qr = bitmap(link, 900)
            try {
                // Integer offsets and a 1:1 bitmap draw preserve crisp QR modules.
                require(qrTop + qr.height < 1480f)
                canvas.drawBitmap(qr, ((1240 - qr.width) / 2).toFloat(), qrTop.toInt().toFloat(), null)
            } finally { qr.recycle() }
            val codeTop = qrTop + 920f
            val codeHeight = text(canvas, "Mã NPP: " + link.substringAfterLast('/'), codeTop, 30f, true)
            val instructionsTop = codeTop + codeHeight + 18f
            val instructionsHeight = text(canvas, "Mở FBMN Order → Quét QR → Chọn nhà phân phối", instructionsTop, 32f)
            require(instructionsTop + instructionsHeight <= 1710f)
            return image
        } catch (e: Throwable) {
            image.recycle()
            throw e
        }
    }

    internal fun newFilename(format: String): String {
        require(format in setOf("png", "pdf"))
        return "fbmn-moi-khach-hang-" + UUID.randomUUID().toString() + "." + format
    }

    class SaveCleanupFailure(cause: Throwable) : Exception("Invitation save cleanup failed", cause)

    /** Only create fresh app-owned output. Never open or remove an existing
     * user document. Save directly; the share retention quota is irrelevant. */
    fun saveNew(context: Context, link: String, name: String, format: String): String {
        require(validLink(link) && validName(name))
        val filename = newFilename(format)
        if (Build.VERSION.SDK_INT >= 29) {
            val resolver = context.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
                put(MediaStore.MediaColumns.MIME_TYPE, if (format == "pdf") "application/pdf" else "image/png")
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/FBMN Sales")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            // Only this insert's newly allocated row can be removed on failure.
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: error("Unable to create download")
            try {
                val output = resolver.openOutputStream(uri, "w") ?: error("Unable to open download")
                output.use { render(context, link, name, format, it) }
                val complete = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
                check(resolver.update(uri, complete, null, null) == 1)
                return "Download/FBMN Sales/" + filename
            } catch (failure: Throwable) {
                val cleaned = try { resolver.delete(uri, null, null) == 1 } catch (_: Exception) { false }
                if (!cleaned) throw SaveCleanupFailure(failure)
                throw failure
            }
        }
        val folder = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
            ?: error("Downloads unavailable")
        return saveLegacy(folder, filename) { render(context, link, name, format, it) }.absolutePath
    }

    // Reserve a fresh directory rather than a zero-byte final document.
    // The completed temp file is renamed only inside that new directory.
    internal fun saveLegacy(folder: File, filename: String, write: (OutputStream) -> Unit): File {
        require(Regex("^fbmn-moi-khach-hang-[a-f0-9-]{36}\\.(png|pdf)$").matches(filename))
        require(folder.isDirectory || folder.mkdirs())
        val destinationFolder = File(folder, filename.substringBeforeLast('.'))
        require(destinationFolder.mkdir())
        val temporary = File(destinationFolder, ".pending")
        val destination = File(destinationFolder, filename)
        try {
            check(temporary.createNewFile())
            temporary.outputStream().use(write)
            check(temporary.length() in 1..(24L * 1024 * 1024))
            check(!destination.exists() && temporary.renameTo(destination))
            return destination
        } catch (failure: Throwable) {
            // Only our temporary file and the fresh empty directory.
            val cleaned = try {
                (!temporary.exists() || temporary.delete()) &&
                    (!destinationFolder.exists() || destinationFolder.delete())
            } catch (_: Exception) { false }
            if (!cleaned) throw SaveCleanupFailure(failure)
            throw failure
        }
    }

    private fun render(context: Context, link: String, name: String, format: String, output: OutputStream) {
        require(validLink(link) && validName(name) && format in setOf("png", "pdf"))
        val image = poster(context, link, name)
        try {
            if (format == "png") {
                check(image.compress(Bitmap.CompressFormat.PNG, 100, output))
            } else {
                val doc = PdfDocument()
                try {
                    val page = doc.startPage(PdfDocument.PageInfo.Builder(595, 842, 1).create())
                    page.canvas.drawBitmap(image, null, RectF(0f, 0f, 595f, 842f),
                        Paint(Paint.FILTER_BITMAP_FLAG))
                    doc.finishPage(page)
                    doc.writeTo(output)
                } finally { doc.close() }
            }
        } finally { image.recycle() }
    }

    fun create(context: Context, link: String, name: String, format: String): File {
        require(validLink(link) && validName(name) && format in setOf("png", "pdf"))
        return OrderExport.retain(context.cacheDir, "fbmn-moi-khach-hang.$format") { file ->
            file.outputStream().use { render(context, link, name, format, it) }
        }
    }
}
