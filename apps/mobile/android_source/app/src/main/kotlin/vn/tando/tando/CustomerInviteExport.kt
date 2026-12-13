package vn.tando.tando

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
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

    fun create(context: Context, link: String, name: String, format: String): File {
        require(validLink(link) && validName(name) && format in setOf("png", "pdf"))
        return OrderExport.retain(context.cacheDir, "fbmn-moi-khach-hang.$format") { file ->
            val image = poster(context, link, name)
            try {
                if (format == "png") {
                    file.outputStream().use { check(image.compress(Bitmap.CompressFormat.PNG, 100, it)) }
                } else {
                    val doc = PdfDocument()
                    try {
                        val page = doc.startPage(PdfDocument.PageInfo.Builder(595, 842, 1).create())
                        page.canvas.drawBitmap(image, null, RectF(0f, 0f, 595f, 842f),
                            Paint(Paint.FILTER_BITMAP_FLAG))
                        doc.finishPage(page)
                        file.outputStream().use { doc.writeTo(it) }
                    } finally { doc.close() }
                }
            } finally { image.recycle() }
        }
    }
}
