package vn.tando.tando

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.os.SystemClock
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import androidx.core.content.FileProvider
import java.io.File
import java.util.UUID

class OrderExportProvider : FileProvider()

/** Native Unicode layout with line wrapping; no data leaves the device until
 * Android's explicit share chooser. The export cache is not the updater cache. */
object OrderExport {
    private const val TTL = 24L * 60 * 60 * 1000
    private const val MAX_FILE = 24L * 1024 * 1024
    private const val MAX_BITMAP_HEIGHT = 16000
    private const val MAX_PAGES = 100

    fun allowedFormat(packageName: String, format: String?): Boolean =
        when (packageName) {
            BuildConfig.FBMN_ADMIN_APPLICATION_ID -> format == "png" || format == "pdf"
            "vn.fbmn.order" -> format == "png"
            else -> false
        }

    data class ReceiptStyle(val start: Int, val end: Int, val role: String)

    // Ranges are ordered, non-overlapping UTF-16 offsets from Dart, not
    // inferred from headings or arbitrary user-provided item/notes text.
    fun parseStyles(raw: Any?, length: Int): List<ReceiptStyle> {
        if (raw == null) return emptyList()
        require(raw is List<*> && raw.size <= length)
        var previousEnd = 0
        return raw.map { entry ->
            require(entry is Map<*, *>)
            val start = entry["start"] as? Int ?: error("invalid style start")
            val end = entry["end"] as? Int ?: error("invalid style end")
            val role = entry["role"] as? String ?: error("invalid style role")
            require(start >= previousEnd && end > start && end <= length &&
                role in setOf("title", "section", "emphasis", "total", "secondary", "divider", "map"))
            previousEnd = end
            ReceiptStyle(start, end, role)
        }
    }

    private fun styledText(text: String, styles: List<ReceiptStyle>): CharSequence {
        val styled = SpannableString(text)
        for ((start, end, role) in styles) {
            fun apply(span: Any) = styled.setSpan(span, start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            when (role) {
                "title", "section", "total", "emphasis" -> {
                    apply(StyleSpan(Typeface.BOLD))
                    val color = if (role == "total") Color.rgb(20, 92, 64) else Color.rgb(24, 54, 84)
                    apply(ForegroundColorSpan(color))
                    if (role == "title") apply(RelativeSizeSpan(1.38f))
                    if (role == "section") apply(RelativeSizeSpan(1.10f))
                    if (role == "total") apply(RelativeSizeSpan(1.28f))
                }
                "map" -> {
                    apply(ForegroundColorSpan(Color.rgb(29, 86, 145)))
                    apply(RelativeSizeSpan(.88f))
                }
                "divider" -> apply(ForegroundColorSpan(Color.rgb(160, 169, 179)))
                "secondary" -> {
                    apply(ForegroundColorSpan(Color.DKGRAY))
                    apply(RelativeSizeSpan(.88f))
                }
            }
        }
        return styled
    }

    private fun layout(text: CharSequence, width: Int, size: Float): StaticLayout {
        val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK
            textSize = size
            typeface = Typeface.create("sans-serif", Typeface.NORMAL)
        }
        return StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setIncludePad(true)
            .setLineSpacing(size * .20f, 1f)
            .build()
    }

    // Persist elapsed realtime (milliseconds since boot, including sleep),
    // not the adjustable wall clock. If the current uptime is smaller, or
    // a legacy/corrupt marker cannot establish age, start a new grace window.
    // Even across an undetected reboot, now - saved >= TTL proves that the
    // current boot alone has lasted at least TTL. Never infer receipt from
    // chooser dismissal. App/OS eviction may still remove cache independently.
    private fun recordAge(dir: File, elapsed: Long) {
        try { File(dir, ".elapsed").writeText(elapsed.toString()) }
        catch (_: Exception) { /* No marker means a new conservative window on prune. */ }
    }

    @Synchronized
    fun pruneExpired(cache: File, now: Long = SystemClock.elapsedRealtime()) {
        val root = File(cache, "tando_exports")
        for (dir in root.listFiles()?.filter { it.isDirectory }.orEmpty()) {
            val saved = try { File(dir, ".elapsed").readText().toLongOrNull() }
                catch (_: Exception) { null }
            if (saved == null || saved < 0L || saved > now) {
                recordAge(dir, now)
            } else if (now - saved >= TTL) {
                dir.deleteRecursively()
            }
        }
    }

    fun create(cache: File, text: String, format: String, styles: List<ReceiptStyle> = emptyList()): File {
        require(text.isNotBlank() && text.length <= 65536 && format in listOf("png", "pdf"))
        return retain(cache, "don-hang.$format") { file ->
            val styled = styledText(text, styles)
            if (format == "png") png(file, styled) else pdf(file, styled)
        }
    }

    // Shared private FileProvider root and TTL, independent quotas. Invitation
    // shares must never consume the capacity reserved for order documents.
    internal fun retainedFor(root: File, invitation: Boolean): List<File> =
        root.listFiles()?.filter { it.isDirectory && it.name.startsWith("invite-") == invitation }.orEmpty()

    internal fun hasCapacity(root: File, invitation: Boolean): Boolean {
        val retained = retainedFor(root, invitation)
        val countLimit = if (invitation) 16 else 32
        val byteLimit = (if (invitation) 32L else 128L) * 1024 * 1024
        return retained.size < countLimit &&
            retained.sumOf { folder -> folder.listFiles()?.sumOf { it.length() } ?: 0L } < byteLimit
    }

    // Filenames are fixed by native callers; retain recipients' access until TTL.
    @Synchronized
    internal fun retain(cache: File, filename: String, render: (File) -> Unit): File {
        require(filename in setOf("don-hang.png", "don-hang.pdf", "fbmn-moi-khach-hang.png", "fbmn-moi-khach-hang.pdf"))
        val root = File(cache, "tando_exports")
        require(root.isDirectory || root.mkdirs())
        pruneExpired(cache)
        val invitation = filename.startsWith("fbmn-moi-khach-hang.")
        require(hasCapacity(root, invitation))
        val dir = File(root, (if (invitation) "invite-" else "") + UUID.randomUUID().toString())
        require(dir.mkdir())
        val file = File(dir, filename)
        try {
            render(file)
            require(file.length() in 1..MAX_FILE)
            // Retention starts after rendering, not before it.
            recordAge(dir, SystemClock.elapsedRealtime())
            return file
        } catch (e: Throwable) {
            dir.deleteRecursively()
            throw e
        }
    }

    private fun png(file: File, text: CharSequence) {
        val width = 720
        val margin = 32
        val body = layout(text, width - 2 * margin, 23f)
        val height = body.height + 2 * margin
        require(height in 1..MAX_BITMAP_HEIGHT)
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(bitmap)
            canvas.drawColor(Color.WHITE)
            canvas.translate(margin.toFloat(), margin.toFloat())
            body.draw(canvas)
            file.outputStream().use { require(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        } finally { bitmap.recycle() }
    }

    // A4 pages at 72 dpi. Break only at actual wrapped line boundaries.
    // Drawing each slice of the same layout preserves Vietnamese diacritics.
    private fun pdf(file: File, text: CharSequence) {
        val width = 595
        val height = 842
        val margin = 30
        val footer = 24
        val available = height - 2 * margin - footer
        val body = layout(text, width - 2 * margin, 12f)
        val document = PdfDocument()
        try {
            var start = 0
            var pageNumber = 0
            val footPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.DKGRAY
                textSize = 10f
            }
            while (start < body.lineCount) {
                val top = body.getLineTop(start)
                var end = start
                while (end < body.lineCount && body.getLineBottom(end) - top <= available) end++
                require(end > start && ++pageNumber <= MAX_PAGES)
                val page = document.startPage(PdfDocument.PageInfo.Builder(width, height, pageNumber).create())
                val canvas = page.canvas
                canvas.drawColor(Color.WHITE)
                canvas.save()
                canvas.clipRect(margin, margin, width - margin, margin + body.getLineBottom(end - 1) - top)
                canvas.translate(margin.toFloat(), (margin - top).toFloat())
                body.draw(canvas)
                canvas.restore()
                canvas.drawText("Tân Đô · Trang $pageNumber", margin.toFloat(), (height - margin).toFloat(), footPaint)
                document.finishPage(page)
                start = end
            }
            file.outputStream().use { document.writeTo(it) }
        } finally { document.close() }
    }
}
